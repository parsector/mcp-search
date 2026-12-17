import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { z } from 'zod';
import { getEnvironment } from '../config/environment';
import { ExtractionError, NetworkError, TimeoutError } from '../mcp/errors';
import {
  BrowserFailureError,
  ControlError,
  HttpStatusError,
  UrlInputError,
  WorkerInputError,
} from './errors';
import { checkDeadline, currentSignal, scope } from './security/budget';
import { assertPublicHttpUrl, BlockedAddressError } from './security/publicHttpUrl';

const apiVersion = '1';
const maxLength = z.int().min(1000).max(200000).optional();
const options = {
  readiness: z.strictObject({}),
  readPage: z.strictObject({ maxLength, format: z.enum(['text', 'html']).optional() }),
  extract: z.strictObject({ maxLength, selector: z.string().optional() }),
  screenshot: z
    .strictObject({
      viewport: z
        .strictObject({
          width: z.int().min(320).max(1920),
          height: z.int().min(240).max(1200),
        })
        .optional(),
      capture: z.enum(['viewport', 'content', 'fullPage']).optional(),
      format: z.enum(['png', 'jpeg']).optional(),
      quality: z.int().min(40).max(90).optional(),
    })
    .refine(value => value.quality === undefined || value.format === 'jpeg'),
  screen: z.strictObject({
    maxLength,
    includeSignals: z.boolean().optional(),
    includeContent: z.boolean().optional(),
  }),
};
const rendered = {
  finalUrl: z.string(),
  truncated: z.boolean(),
  untrusted: z.literal(true),
};
const responses = {
  readiness: z.object({
    apiVersion: z.literal(apiVersion),
    ready: z.boolean(),
    sandboxVerified: z.boolean(),
    supportedOperations: z.array(z.string()),
    instanceId: z.string(),
    versions: z.object({ imageDigest: z.string(), chromium: z.string(), playwright: z.string() }),
  }),
  readPage: z.object({
    ...rendered,
    contentType: z.enum(['text/plain', 'text/html']),
    data: z.string(),
  }),
  extract: z.object({ ...rendered, contentType: z.literal('text/markdown'), data: z.string() }),
  screenshot: z.object({
    ...rendered,
    contentType: z.enum(['image/jpeg', 'image/png']),
    data: z
      .base64()
      .min(1)
      .refine(data => Buffer.byteLength(data, 'base64') <= 1.5 * 1024 * 1024),
  }),
  screen: z.object({
    ...rendered,
    verdict: z.enum(['clean', 'notable', 'suspicious']),
    signals: z
      .array(
        z.object({
          code: z.string(),
          severity: z.enum(['info', 'warn', 'high']),
          detail: z.string(),
        })
      )
      .optional(),
    redirects: z.array(z.object({ from: z.string(), to: z.string(), status: z.int() })),
    destinations: z
      .array(
        z.object({
          host: z.string(),
          kind: z.enum(['script', 'image', 'xhr', 'frame', 'document']),
          blocked: z.boolean(),
        })
      )
      .max(200),
    destinationsTruncated: z.boolean(),
    content: z.string().optional(),
  }),
};
type Operation = keyof typeof options;
type Request = {
  [K in Operation]: {
    operation: K;
    options?: z.input<(typeof options)[K]>;
  } & (K extends 'readiness' ? { url?: never } : { url: string });
}[Operation];

const unavailable = () => new ControlError('capability_unavailable');

// A v1 instance can support screenshots but predate HTML snapshots.
export class UnsupportedPageFormat extends ControlError {
  constructor() {
    super('capability_unavailable');
  }
}

// Do not expose worker messages, which can include arbitrary remote text.
function workerError(code: string, retryAfterMs?: number): Error {
  switch (code) {
    case 'unauthenticated':
    case 'version_mismatch':
    case 'sandbox_probe_failed':
      return unavailable();
    case 'unsupported_scheme':
      return new UrlInputError('unsupported_scheme');
    case 'url_credentials':
      return new UrlInputError('invalid_url');
    case 'unresolvable_host':
      return new NetworkError('unresolvable_host');
    case 'blocked_address':
      return new BlockedAddressError();
    case 'invalid_timeout':
    case 'unknown_option':
      return new WorkerInputError();
    case 'request_too_large':
    case 'too_large':
      return new ControlError('limit_exceeded');
    case 'duplicate_request':
    case 'busy':
      return new HttpStatusError(429, false, retryAfterMs);
    case 'timeout':
      return new TimeoutError('timeout', 0);
    case 'navigation_failed':
      return new BrowserFailureError();
    case 'extraction_empty':
      return new ExtractionError('extraction_empty');
    case 'internal_error':
      return new Error('internal_error');
    default:
      return unavailable();
  }
}

function exchange(path: string, frame: string, timeoutMs: number): Promise<unknown> {
  const signal = currentSignal();
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path });
    const chunks: Buffer[] = [];
    let length = 0;
    const abort = () => finish(new TimeoutError('timeout', timeoutMs));
    // Absolute deadline, including connect and a peer trickling partial frames.
    const timer = setTimeout(abort, timeoutMs + 500);
    function finish(error?: Error, value?: unknown) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    }
    signal?.addEventListener('abort', abort, { once: true });
    socket.once('connect', () => socket.write(frame));
    socket.once('error', () => finish(unavailable()));
    socket.once('end', () => finish(unavailable()));
    socket.on('data', (chunk: Buffer) => {
      length += chunk.length;
      if (length > 8 * 1024 * 1024) return finish(new ControlError('limit_exceeded'));
      chunks.push(chunk);
      const newline = chunk.indexOf(10);
      if (newline < 0) return;
      if (newline !== chunk.length - 1) return finish(unavailable());
      try {
        const json = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        finish(undefined, JSON.parse(json));
      } catch {
        finish(unavailable());
      }
    });
  });
}

const envelope = z.object({
  requestId: z.string(),
  apiVersion: z.literal(apiVersion).optional(),
  error: z.object({ code: z.string(), retryAfterMs: z.int().nonnegative().optional() }).optional(),
});

export async function renderRequest<R extends Request>(
  request: R,
  timeoutMs = 15000
): Promise<z.output<(typeof responses)[R['operation']]>> {
  const { RENDER_WORKER_SOCKET: path, RENDER_WORKER_TOKEN: auth } = getEnvironment();
  if (!path || !auth) throw unavailable();
  checkDeadline();
  if (currentSignal()) {
    timeoutMs = Math.min(timeoutMs, Math.floor(scope().end - performance.now()) - 500);
    if (timeoutMs < 1000) throw new TimeoutError('timeout', 0);
  }
  const { operation, url } = request;
  const parsed = options[operation].safeParse(request.options ?? {});
  if (
    !parsed.success ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > 30000 ||
    (operation === 'readiness' ? url !== undefined : !url)
  )
    throw new WorkerInputError();
  const requestId = randomUUID();
  const frame =
    JSON.stringify({
      apiVersion,
      auth,
      requestId,
      operation,
      url,
      timeoutMs,
      options: parsed.data,
    }) + '\n';
  if (Buffer.byteLength(frame) > 65536) throw new ControlError('limit_exceeded');
  const raw = await exchange(path, frame, timeoutMs);
  checkDeadline();
  const header = envelope.safeParse(raw);
  if (!header.success || header.data.requestId !== requestId) throw unavailable();
  const { error } = header.data;
  if (error?.code === 'unknown_option' && operation === 'readPage' && request.options?.format)
    throw new UnsupportedPageFormat();
  if (error) throw workerError(error.code, error.retryAfterMs);
  const response = responses[operation].safeParse(raw);
  if (!response.success) throw unavailable();
  const result = response.data;
  if (operation === 'readPage' && 'contentType' in result) {
    const html = request.options?.format === 'html';
    if (result.contentType !== (html ? 'text/html' : 'text/plain')) throw unavailable();
    if (html && (result.truncated || Buffer.byteLength(result.data) > 4 * 1024 * 1024))
      throw new ControlError('limit_exceeded');
  }
  if ('finalUrl' in result) {
    assertPublicHttpUrl(result.finalUrl);
    const final = new URL(result.finalUrl);
    if (final.username || final.password) throw new UrlInputError('invalid_url');
  }
  if (
    'contentType' in result &&
    operation === 'screenshot' &&
    request.options?.format &&
    result.contentType !== 'image/' + request.options.format
  )
    throw unavailable();
  return result as z.output<(typeof responses)[R['operation']]>;
}

// A process answering the socket alone cannot establish browser capability.
export async function workerReadiness() {
  const state = await renderRequest({ operation: 'readiness' }, 2000);
  if (!state.ready || !state.sandboxVerified) throw unavailable();
  return state;
}

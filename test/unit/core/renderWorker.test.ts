import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearEnvironmentCache, getEnvironment } from '../../../src/config/environment';
import { renderRequest, workerReadiness } from '../../../src/core/renderWorker';
import { runTool } from '../../../src/mcp/results/publish';
import { Result } from '../../../src/mcp/results/contract';

const dir = mkdtempSync(join(tmpdir(), 'rpc-'));
const path = join(dir, 'worker.sock');
const token = 'sample-private-token';
const url = 'https://example.org/';
const request = { operation: 'readPage', url } as const;
const success = {
  contentType: 'text/plain',
  data: 'café',
  untrusted: true,
  truncated: false,
  finalUrl: url,
};
const ready = {
  apiVersion: '1',
  ready: true,
  sandboxVerified: true,
  instanceId: 'instance',
  supportedOperations: ['readPage', 'extract', 'screenshot', 'screen'],
  versions: { imageDigest: 'digest', chromium: '160', playwright: '1.66' },
};
let reply: (socket: Socket, requestId: string) => void;
const requests: { requestId: string; auth: string; apiVersion: string }[] = [];
const server = createServer(socket => {
  socket.on('error', () => {}); // The client closes as soon as the cap is crossed.
  let buffer = '';
  socket.on('data', chunk => {
    buffer += chunk;
    if (!buffer.endsWith('\n')) return;
    const message = JSON.parse(buffer);
    requests.push(message);
    reply(socket, message.requestId);
  });
});
function respond(body: object) {
  reply = (socket, requestId) => socket.write(JSON.stringify({ requestId, ...body }) + '\n');
}
beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(path, resolve));
});
beforeEach(() => {
  process.env.RENDER_WORKER_SOCKET = path;
  process.env.RENDER_WORKER_TOKEN = token;
  clearEnvironmentCache();
  requests.length = 0;
  respond(success);
});
afterEach(() => {
  delete process.env.RENDER_WORKER_SOCKET;
  delete process.env.RENDER_WORKER_TOKEN;
  clearEnvironmentCache();
});
afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

test.each(['RENDER_WORKER_SOCKET', 'RENDER_WORKER_TOKEN'])('rejects missing or blank %s', key => {
  delete process.env[key];
  expect(getEnvironment).toThrow(/must be set together/);
  process.env[key] = ' ';
  expect(getEnvironment).toThrow(/Environment validation failed/);
});
test('one frame per connection, independent IDs and split UTF-8', async () => {
  reply = (socket, requestId) => {
    const bytes = Buffer.from(JSON.stringify({ requestId, ...success }) + '\n');
    const split = bytes.indexOf('é') + 1;
    socket.write(bytes.subarray(0, split));
    setImmediate(() => socket.write(bytes.subarray(split)));
  };
  await expect(renderRequest(request)).resolves.toEqual(success);
  respond(ready);
  await expect(renderRequest({ operation: 'readiness' })).resolves.toEqual(ready);
  expect(requests[0]).toEqual({
    ...request,
    apiVersion: '1',
    requestId: expect.any(String),
    auth: token,
    timeoutMs: 15000,
    options: {},
  });
  expect(requests[1]).not.toHaveProperty('url');
  expect(requests[1].requestId).not.toBe(requests[0].requestId);
});
test('rejects a mismatched requestId even on valid content', async () => {
  respond({ ...success, requestId: 'different' });
  await expect(renderRequest(request)).rejects.toMatchObject({ reason: 'capability_unavailable' });
});
test('requires complete HTML in response to an explicit HTML request', async () => {
  const html = { ...request, options: { format: 'html' as const } };
  const response = { ...success, contentType: 'text/html', data: '<p>café</p>' };
  respond(response);
  await expect(renderRequest(html)).resolves.toEqual(response);
  expect(requests[0]).toMatchObject({ options: { format: 'html' } });
  await expect(renderRequest(request)).rejects.toMatchObject({ reason: 'capability_unavailable' });
  respond(success);
  await expect(renderRequest(html)).rejects.toMatchObject({ reason: 'capability_unavailable' });
  for (const invalid of [{ truncated: true }, { data: 'é'.repeat(2 * 1024 * 1024) + '!' }]) {
    respond({ ...response, ...invalid });
    await expect(renderRequest(html)).rejects.toMatchObject({ reason: 'limit_exceeded' });
  }
});

test.each([
  ['unknown_option', 'capability_unavailable'],
  ['too_large', 'limit_exceeded'],
])('maps HTML refusal %s without disclosing worker details', async (code, expected) => {
  respond({ error: { code, message: [token, path, url, 'private-query'].join(' ') } });
  const result = await runTool(async () => {
    await renderRequest({ ...request, options: { format: 'html' as const } });
    throw new Error('unexpected success');
  });
  const body = Result.parse(result.structuredContent);
  expect(body.error?.code).toBe(expected);
  expect(body.payload).toBeNull();
  for (const value of [token, path, url, 'private-query'])
    expect(JSON.stringify(result)).not.toContain(value);
});
test.each([undefined, 1, '1.0', '2'])(
  'requires exact readiness major, received %s',
  async apiVersion => {
    respond({ ...ready, apiVersion });
    await expect(renderRequest({ operation: 'readiness' })).rejects.toMatchObject({
      reason: 'capability_unavailable',
    });
  }
);
test('rejects oversized requests before opening a socket and oversized unterminated responses', async () => {
  await expect(renderRequest({ ...request, url: url + 'é'.repeat(32768) })).rejects.toMatchObject({
    reason: 'limit_exceeded',
  });
  expect(requests).toHaveLength(0);
  reply = socket => socket.write(Buffer.alloc(8 * 1024 * 1024 + 1, 32));
  await expect(renderRequest(request)).rejects.toMatchObject({ reason: 'limit_exceeded' });
});
test('fails closed on EOF, malformed JSON, untrusted flag missing, and private final URLs', async () => {
  for (const bytes of ['{', 'bad\n', '{}\n{}\n']) {
    reply = socket => socket.end(bytes);
    await expect(renderRequest(request)).rejects.toMatchObject({
      reason: 'capability_unavailable',
    });
  }
  respond({ ...success, untrusted: undefined });
  await expect(renderRequest(request)).rejects.toMatchObject({ reason: 'capability_unavailable' });
  respond({ ...success, finalUrl: 'http://127.0.0.1/' });
  await expect(renderRequest(request)).rejects.toMatchObject({ name: 'BlockedAddressError' });
});
test('absolute timeout survives partial responses', async () => {
  reply = socket => {
    const timer = setInterval(() => socket.write(' '), 100);
    socket.once('close', () => clearInterval(timer));
  };
  await expect(renderRequest(request, 1000)).rejects.toMatchObject({
    message: expect.stringContaining('timeout'),
  });
}, 4000);
test.each([
  ['unauthenticated', 'capability_unavailable'],
  ['version_mismatch', 'capability_unavailable'],
  ['unsupported_scheme', 'unsupported_scheme'],
  ['url_credentials', 'invalid_url'],
  ['unresolvable_host', 'network_error'],
  ['blocked_address', 'blocked_address'],
  ['invalid_timeout', 'invalid_input'],
  ['unknown_option', 'invalid_input'],
  ['request_too_large', 'limit_exceeded'],
  ['duplicate_request', 'rate_limited'],
  ['busy', 'rate_limited'],
  ['timeout', 'timeout'],
  ['navigation_failed', 'browser_failed'],
  ['extraction_empty', 'extraction_failed'],
  ['too_large', 'limit_exceeded'],
  ['sandbox_probe_failed', 'capability_unavailable'],
  ['internal_error', 'internal_error'],
  ['unknown', 'capability_unavailable'],
])('publishes %s as %s without leaking wire data', async (code, expected) => {
  respond({ error: { code, message: token, ...(code === 'busy' && { retryAfterMs: 2100 }) } });
  const result = await runTool(async () => {
    await renderRequest(request);
    throw new Error('unexpected success');
  });
  const body = Result.parse(result.structuredContent);
  expect(body.error?.code).toBe(expected);
  expect(body.error?.retryAfterMs).toBe(code === 'busy' ? 2100 : undefined);
  expect(result.isError).toBe(true);
  expect(body.payload).toBeNull();
  expect(JSON.stringify(result)).not.toContain(token);
});

test.each(['ready', 'sandboxVerified'])('readiness requires %s on every probe', async field => {
  respond(ready);
  await expect(workerReadiness()).resolves.toEqual(ready);
  respond({ ...ready, [field]: false });
  await expect(workerReadiness()).rejects.toMatchObject({ reason: 'capability_unavailable' });
});

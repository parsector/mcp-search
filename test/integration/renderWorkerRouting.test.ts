import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { clearEnvironmentCache } from '../../src/config/environment';
import { withBrowser } from '../../src/core/security/capabilities';
import { launchSandboxed } from '../../src/core/security/chromiumSandbox';
import { mcpServer } from '../../src/mcp/mcpServer';
import { Result } from '../../src/mcp/results/contract';

jest.mock('../../src/core/security/chromiumSandbox', () => ({ launchSandboxed: jest.fn() }));
jest.mock('../../src/core/content/httpContentFetcher', () => ({
  fetchUrl: async () => ({ statusCode: 200, bodyText: '<main>Loading</main>' }),
}));

const dir = mkdtempSync(join(tmpdir(), 'routes-'));
const path = join(dir, 'worker.sock');
const token = 'private-test-token';
const url = 'https://reddit.com/post';
const finalUrl = 'https://example.org/article';
const ready = {
  apiVersion: '1',
  ready: true,
  sandboxVerified: true,
  instanceId: 'v1',
  supportedOperations: ['readPage', 'screenshot'],
  versions: { imageDigest: 'digest', chromium: '160', playwright: '1.66' },
};
const success = { finalUrl, untrusted: true, truncated: false };
const requests: { operation: string; options: unknown }[] = [];
let state: typeof ready;
let response: object;
const refusal = (code: string) => ({ error: { code, message: [url, token, path].join(' ') } });
const server = createServer(socket => {
  let frame = '';
  socket.on('data', chunk => {
    frame += chunk;
    if (!frame.endsWith('\n')) return;
    const { requestId, operation, options } = JSON.parse(frame);
    requests.push({ operation, options });
    const body = operation === 'readiness' ? state : response;
    socket.end(JSON.stringify({ requestId, ...body }) + '\n');
  });
});
const client = new Client({ name: 'routing', version: '1' });
const list = async () => (await client.listTools()).tools.map(t => t.name);
const call = async (name = 'web.screenshot', args = {}) => {
  const result = await client.callTool({ name, arguments: { url, ...args } });
  const body = Result.parse(result.structuredContent);
  expect(!!result.isError).toBe(!!body.error);
  if (body.error) {
    expect(body.payload).toBeNull();
    for (const secret of [path, token, url]) expect(JSON.stringify(result)).not.toContain(secret);
  }
  return body;
};

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(path, resolve));
  const [left, right] = InMemoryTransport.createLinkedPair();
  await mcpServer.connect(right);
  await client.connect(left);
});
beforeEach(() => {
  process.env.RENDER_WORKER_SOCKET = path;
  process.env.RENDER_WORKER_TOKEN = token;
  clearEnvironmentCache();
  state = ready;
  requests.length = 0;
  response = refusal('internal_error');
});
afterEach(() => {
  delete process.env.RENDER_WORKER_SOCKET;
  delete process.env.RENDER_WORKER_TOKEN;
  clearEnvironmentCache();
  expect(launchSandboxed).not.toHaveBeenCalled();
});
afterAll(async () => {
  await client.close();
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

test.each(['ready', 'sandboxVerified'])(
  'stale calls recheck %s and registration recovers',
  async field => {
    expect(await list()).toContain('web.screenshot');
    await expect(withBrowser(async () => {})).rejects.toMatchObject({
      reason: 'capability_unavailable',
    });
    state = { ...ready, [field]: false };
    expect((await call()).error?.code).toBe('capability_unavailable');
    expect(await list()).toEqual(['web.readFromPage']);
    expect(requests.map(r => r.operation)).toEqual(['readiness', 'readiness', 'readiness']);
    state = ready;
    expect(await list()).toContain('web.screenshot');
  }
);

test('a missing socket withdraws the tool and returns a typed stale-call failure', async () => {
  expect(await list()).toContain('web.screenshot');
  await new Promise<void>(resolve => server.close(() => resolve()));
  try {
    expect(await list()).not.toContain('web.screenshot');
    expect((await call()).error?.code).toBe('capability_unavailable');
  } finally {
    await new Promise<void>(resolve => server.listen(path, resolve));
  }
});

test('honors advertised operations independently', async () => {
  state = { ...ready, supportedOperations: ['readPage'] };
  expect(await list()).not.toContain('web.screenshot');
  expect((await call()).error?.code).toBe('capability_unavailable');
  expect(requests.every(r => r.operation === 'readiness')).toBe(true);
});

test('a failed live check also withdraws rendering on a non-browser call', async () => {
  expect(await list()).toContain('web.screenshot');
  state = { ...ready, ready: false };
  const result = await client.callTool({ name: 'web.search', arguments: { query: 'example' } });
  expect(result._meta?.capabilities).toMatchObject({
    httpExtraction: true,
    browserExtraction: false,
    screenshots: false,
  });
});

test('unavailable browser extraction does not launch Chromium or publish a raw shell', async () => {
  state = { ...ready, sandboxVerified: false };
  expect((await call('web.readFromPage')).error?.code).toBe('capability_unavailable');
  expect(requests.map(r => r.operation)).toEqual(['readiness']);
});

test('publishes the JPEG frame size, truncation and redirect, without unsupported options', async () => {
  // SOI, APP0, baseline frame (400 x 300), EOI.
  const frame = Buffer.from('ffd8ffe000040101ffc0000b08012c019001011100ffd9', 'hex');
  response = {
    ...success,
    contentType: 'image/jpeg',
    data: frame.toString('base64'),
    truncated: true,
  };
  const body = await call('web.screenshot', { capture: 'content', quality: 63 });
  expect(body.payload).toMatchObject({
    url: finalUrl,
    requestedUrl: url,
    width: 400,
    height: 300,
    bytes: frame.length,
    truncated: true,
  });
  expect(requests.at(-1)).toEqual({
    operation: 'screenshot',
    options: {
      viewport: { width: 1280, height: 800 },
      capture: 'content',
      format: 'jpeg',
      quality: 63,
    },
  });
});

test.each([
  ['ffd8ffda0002ffd9', 'browser_failed'],
  ['ffd8ffc0000b080500050001011100ffd9', 'limit_exceeded'],
  ['ffd8ffc0000b080010080001011100ffd9', 'limit_exceeded'],
])('rejects invalid or oversized JPEG frame %s', async (hex, expected) => {
  response = {
    ...success,
    contentType: 'image/jpeg',
    data: Buffer.from(hex, 'hex').toString('base64'),
  };
  expect((await call()).error?.code).toBe(expected);
});

test.each([
  ['busy', 'rate_limited'],
  ['blocked_address', 'blocked_address'],
  ['too_large', 'limit_exceeded'],
  ['unauthenticated', 'capability_unavailable'],
  ['unresolvable_host', 'network_error'],
  ['internal_error', 'internal_error'],
])('screenshot preserves the client mapping for %s', async (code, expected) => {
  response = refusal(code);
  expect((await call()).error?.code).toBe(expected);
});

test('browser reads use HTML and the fork extractor, including literal search', async () => {
  const data =
    '<nav>excluded</nav><main><h1>Heading</h1>' + 'Article words. '.repeat(60) + '</main>';
  response = { ...success, data, contentType: 'text/html' };
  const body = await call('web.readFromPage', { find: { pattern: 'Article' } });
  expect(body.payload).toMatchObject({ url: finalUrl, matches: expect.any(Array) });
  expect(JSON.stringify(body.payload)).toContain('Article');
  expect(JSON.stringify(body.payload)).not.toContain('excluded');
  expect(requests.at(-1)).toEqual({ operation: 'readPage', options: { format: 'html' } });
  const document = await call('web.readFromPage');
  expect(document.retrieval?.method).toBe('document');
  expect(document.payload).toMatchObject({ url: finalUrl });
  expect(JSON.stringify(document.payload)).toContain('Article');
  expect(JSON.stringify(document.payload)).not.toContain('excluded');
});

test.each([
  ['too_large', 'limit_exceeded'],
  ['blocked_address', 'blocked_address'],
  ['unknown_option', 'capability_unavailable'],
])('HTML refusal %s cannot be masked by raw shell text', async (code, expected) => {
  response = refusal(code);
  expect((await call('web.readFromPage')).error?.code).toBe(expected);
  expect(requests.filter(r => r.operation === 'readPage')).toHaveLength(1);
  if (code === 'unknown_option') {
    const listed = await client.listTools();
    expect(listed._meta?.capabilities).toMatchObject({
      browserExtraction: false,
      screenshots: true,
    });
    state = { ...ready, instanceId: 'replacement' };
    expect((await client.listTools())._meta?.capabilities).toMatchObject({
      browserExtraction: true,
    });
  }
});

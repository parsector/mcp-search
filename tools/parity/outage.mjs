// Keep one MCP session open across Compose teardown. Feed a newline on stdin
// after stopping the disposable worker. Only print public capability names.
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Result } from '../../dist/mcp/results/contract.js';

assert.ok(process.env.RENDER_WORKER_SOCKET && process.env.RENDER_WORKER_TOKEN);
let launches = 0;
channel('child_process').subscribe(() => launches++);
const { mcpServer } = await import('../../dist/mcp/mcpServer.js');
const client = new Client({ name: 'outage', version: '1' });
const [left, right] = InMemoryTransport.createLinkedPair();
try {
  await mcpServer.connect(right);
  await client.connect(left);
  const check = async expected => {
    const { tools, _meta } = await client.listTools();
    const names = tools.map(tool => tool.name);
    assert.equal(names.includes('web.screenshot'), expected);
    assert.equal(_meta.capabilities.browserExtraction, expected);
    assert.equal(_meta.capabilities.screenshots, expected);
    console.log({ names, browserExtraction: expected });
  };
  await check(true);
  console.log('Waiting for teardown');
  await once(process.stdin, 'data');
  await check(false);
  const result = await client.callTool({
    name: 'web.screenshot',
    arguments: { url: 'https://example.com/' },
  });
  const body = Result.parse(result.structuredContent);
  assert.equal(result.isError, true);
  assert.equal(body.error.code, 'capability_unavailable');
  assert.equal(body.payload, null);
  assert.equal(launches, 0);
  console.log({ staleCall: body.error.code, payload: body.payload, childProcesses: launches });
} finally {
  process.stdin.pause();
  await client.close();
}

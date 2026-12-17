// Run "worker" on the socket client and "compare" on a sandbox-capable host.
// Keep credentials and the local Playwright process in separate environments.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { boundaryOffsets, compareStrings, normalize } from './boundaries.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { renderRequest, workerReadiness } from '../../dist/core/renderWorker.js';
import {
  probeBrowser,
  capabilityState,
  withBrowser,
} from '../../dist/core/security/capabilities.js';
import { withPage, scope } from '../../dist/core/security/budget.js';
import {
  extractWithSpa,
  inspectSnapshot,
  convertRendered,
} from '../../dist/core/content/extractors/spaExtractor.js';
import { handleScreenshot } from '../../dist/handlers/screenshot.js';
import { processScreenshot } from '../../dist/handlers/screenshotImage.js';
import { record } from '../../dist/mcp/results/envelope.js';
import { publish, runTool } from '../../dist/mcp/results/publish.js';
import { readPage } from '../../dist/mcp/results/pages.js';
import { Result } from '../../dist/mcp/results/contract.js';
import { logger } from '../../dist/utils/logger.js';

const urls = [
  'https://www.iana.org/help/example-domains',
  'https://quotes.toscrape.com/js/',
  'http://127.0.0.1:8080/',
  'https://example.com/',
];
const viewport = { width: 1280, height: 800 };
const capture = 'viewport';
const quality = 80;

// Compare the browser stage directly. Normal readFromPage calls may never
// reach Playwright (cache, readability, cheerio, raw fallback).
async function textSample(url, worker) {
  let text;
  let boundaries;
  const result = await runTool(async () => {
    let html;
    if (worker) {
      const response = await renderRequest({
        operation: 'readPage',
        url,
        options: { format: 'html' },
      });
      assert.equal(response.truncated, false);
      url = response.finalUrl;
      assert.equal(response.contentType, 'text/html');
      html = response.data;
    }
    const extraction = await extractWithSpa('', { url }, html);
    text = extraction.textContent;
    const marker = randomUUID();
    const snapshot = inspectSnapshot(
      extraction.renderedHtml,
      scope().budget.limits.decodedBytes,
      marker
    );
    boundaries = boundaryOffsets(text, convertRendered(snapshot, true).textContent, marker);
    const sourceId = 's1';
    return readPage(
      {
        payload: {
          sourceId,
          url,
          title: null,
          lastCrawled: new Date().toISOString(),
          queries: [{ query: '', results: [{ id: '1', sourceId, text }] }],
        },
        retrieval: { method: 'document', semanticCoverage: 'not_run', lexicalCoverage: 'not_run' },
      },
      'parity'
    );
  });
  return { text, boundaries, result };
}

async function workerShot(url) {
  return runTool(async () => {
    const shot = await renderRequest({
      operation: 'screenshot',
      url,
      options: { viewport, capture, quality, format: 'jpeg' },
    });
    const bytes = Buffer.byteLength(shot.data, 'base64');
    scope().budget.image(viewport.width * viewport.height, bytes);
    return publish(
      {
        sources: [record('s1')],
        truncated: shot.truncated,
        payload: {
          sourceId: 's1',
          url: shot.finalUrl,
          ...(shot.finalUrl !== url && { requestedUrl: url }),
          capture,
          ...viewport,
          bytes,
          truncated: shot.truncated,
          warnings: [],
        },
      },
      shot.data
    );
  });
}

function body(result) {
  const value = Result.parse(result.structuredContent);
  assert.deepEqual(JSON.parse(result.content[0].text), value);
  assert.equal(!!result.isError, !!value.error);
  return value;
}

function envelope(local, remote) {
  for (const field of ['security', 'delivery', 'notice', 'error', 'retrieval']) {
    assert.deepEqual(remote[field], local[field], field);
  }
  assert.equal(remote.payload?.url, local.payload?.url, 'final URL');
}

function compareText(url, local, remote) {
  const a = body(local.result);
  const b = body(remote.result);
  envelope(a, b);
  if (url === urls[2]) assert.equal(a.error?.code, 'blocked_address');
  else {
    assert.ok(a.retrieval && b.retrieval, 'missing retrieval');
    compareStrings(local, remote);
    const delivered = (page, sample) => ({
      boundaries: sample.boundaries,
      text: page.payload.queries[0].results.map(c => c.text).join(''),
    });
    compareStrings(delivered(a, local), delivered(b, remote));
  }
}

// Decode in a clean sandboxed context. Neither browser receives credentials.
async function imageStats(page, result) {
  const image = result.content[1];
  assert.equal(image?.mimeType, 'image/jpeg');
  const bytes = Buffer.from(image.data, 'base64');
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  const { width, height, luminanceStddev } = await processScreenshot(
    page,
    bytes,
    viewport.width,
    viewport.height,
    quality
  );
  assert.ok(luminanceStddev >= 3, 'possibly blank');
  assert.equal(bytes.length, result.structuredContent.payload.bytes);
  return { width, height, luminanceStddev };
}

async function compareShots(url, local, remote) {
  const a = body(local);
  const b = body(remote);
  envelope(a, b);
  if (url === urls[2]) {
    assert.equal(a.error?.code, 'blocked_address');
    return;
  }
  assert.ok(a.payload && b.payload);
  for (const key of ['capture', 'requestedUrl', 'truncated', 'warnings', 'downscaled']) {
    assert.deepEqual(a.payload[key], b.payload[key], key);
  }
  return withPage(() =>
    withBrowser(async browser => {
      const page = await browser.newPage();
      const left = await imageStats(page, local);
      const right = await imageStats(page, remote);
      for (const key of ['width', 'height'])
        assert.ok(Math.abs(left[key] - right[key]) <= viewport[key]);
      return [left, right];
    })
  );
}

const [mode, file, differences] = process.argv.slice(2);
if (mode === 'worker') {
  const readiness = await workerReadiness();
  console.log(readiness);
  const samples = [];
  for (const url of urls) {
    const text = await textSample(url, true);
    const shot = await workerShot(url);
    samples.push({ url, text, shot });
  }
  await writeFile(file, JSON.stringify({ readiness, samples }), { mode: 0o600, flag: 'wx' });
} else if (mode === 'compare') {
  assert.equal(process.env.RENDER_WORKER_SOCKET, undefined);
  assert.equal(process.env.RENDER_WORKER_TOKEN, undefined);
  const { samples } = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(
    samples.map(s => s.url),
    urls
  );
  await probeBrowser();
  assert.ok(capabilityState().capabilities.browserExtraction, 'local sandbox unavailable');
  for (const { url, text, shot } of samples) {
    const local = await textSample(url, false);
    const image = await handleScreenshot(
      { url, capture, ...viewport, quality, dismissOverlays: false },
      logger
    );
    const summary = sample =>
      body(sample.result).error?.code ?? sample.text.replace(/\s+/gu, ' ').trim().length;
    const report = {
      url,
      text: [summary(local), summary(text)],
      normalized: [local, text].map(s => (s.text && s.boundaries ? normalize(s).length : null)),
      screenshot: [body(image).error?.code ?? 'jpeg', body(shot).error?.code ?? 'jpeg'],
    };
    for (const [label, check] of [
      ['extraction', () => compareText(url, local, text)],
      ['image', () => compareShots(url, image, shot)],
    ]) {
      try {
        report[label] = (await check()) ?? 'pass';
      } catch (error) {
        report[label] = error.message.slice(0, 300);
        if (differences && label === 'extraction' && local.text && text.text) {
          await writeFile(
            differences + '-' + urls.indexOf(url) + '.json',
            JSON.stringify({ url, local: normalize(local), worker: normalize(text) }),
            { mode: 0o600, flag: 'wx' }
          );
        }
        process.exitCode = 1;
      }
    }
    console.log(JSON.stringify(report));
  }
} else {
  throw new Error('Expected worker or compare and a sample filename');
}

import { assertSandbox, launchSandboxed } from './chromiumSandbox';
import { capabilityChanged } from './capabilityEvents';
import type { Browser } from 'playwright';
import { getEnvironment, type Environment } from '../../config/environment';
import { BrowserFailureError, ControlError } from '../errors';
import { UnsupportedPageFormat, workerReadiness } from '../renderWorker';
import { flows, pinned } from './policy';
import {
  checkDeadline,
  scope,
  onCancel,
  track,
  boundedCleanup,
  CleanupError,
  type Budget,
} from './budget';

type BrowserStatus = 'sandbox_unverified' | 'browser_missing' | 'verified' | 'probe_pending';
const status = new WeakMap<Environment, BrowserStatus>();
type WorkerState = Awaited<ReturnType<typeof workerReadiness>>;
const workers = new WeakMap<Environment, WorkerState>();
const legacyHtml = new WeakMap<Environment, string>();

function buildState(
  env: Environment,
  reason: BrowserStatus,
  embeddingPinned: boolean,
  searchPinned: boolean
) {
  const worker = workers.get(env);
  const browser = env.RENDER_WORKER_SOCKET
    ? !!worker?.supportedOperations.includes('readPage') &&
      legacyHtml.get(env) !== worker.instanceId
    : reason === 'verified';
  const screenshots = env.RENDER_WORKER_SOCKET
    ? !!worker?.supportedOperations.includes('screenshot')
    : browser;
  const unavailable = reason === 'verified' ? 'browser_missing' : reason;
  const { embed, search } = flows(env);
  return Object.freeze({
    capabilities: Object.freeze({
      httpExtraction: true,
      browserExtraction: browser,
      screenshots,
      semanticSearch: embed && embeddingPinned,
    }),
    reasons: Object.freeze({
      ...(!browser && { browserExtraction: unavailable }),
      ...(!screenshots && { screenshots: unavailable }),
      ...(embed && !embeddingPinned && { semanticSearch: 'endpoint_denied' }),
      ...(search && !searchPinned && { search: 'endpoint_denied' }),
      ...(!embed && { semanticSearch: 'disclosure_denied' }),
      ...(!search && { search: 'disclosure_denied' }),
    }),
  });
}

const published = new WeakMap<
  Environment,
  {
    reason: BrowserStatus;
    embeddingPinned: boolean;
    searchPinned: boolean;
    state: ReturnType<typeof buildState>;
  }
>();
export function capabilityState() {
  const env = getEnvironment();
  const reason = status.get(env) ?? 'sandbox_unverified';
  const embeddingPinned = pinned('embedding');
  const searchPinned = pinned(env.SEARCH_PROVIDER);
  const previous = published.get(env);
  if (
    previous?.reason === reason &&
    previous.embeddingPinned === embeddingPinned &&
    previous.searchPinned === searchPinned
  )
    return previous.state;
  const state = buildState(env, reason, embeddingPinned, searchPinned);
  published.set(env, { reason, embeddingPinned, searchPinned, state });
  return state;
}

async function launch(timeout = 10000): Promise<Browser> {
  return launchSandboxed({
    // Full Chromium supports chrome://sandbox, unlike the default headless shell.
    channel: 'chromium',
    headless: true,
    timeout,
    // Only fulfilled routes may communicate with the network.
    args: [
      '--disable-background-networking',
      '--disable-quic',
      '--disable-extensions',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--proxy-server=http://127.0.0.1:0',
      '--proxy-bypass-list=<-loopback>',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ],
  });
}

function permanentFailure(error: unknown): BrowserStatus | undefined {
  if (error instanceof ControlError && error.reason === 'capability_unavailable')
    return 'sandbox_unverified';
  if (!(error instanceof Error)) return;
  if (
    /executable (doesn't exist|not found)|ENOENT|Cannot find (module|package)/i.test(error.message)
  )
    return 'browser_missing';
  if (
    /sandboxing failed|no usable sandbox|without --no-sandbox|ERR_INVALID_URL/i.test(error.message)
  )
    return 'sandbox_unverified';
}

const probing = new WeakMap<Environment, Promise<void>>();
async function updateWorker(env: Environment, state?: WorkerState) {
  if (env !== getEnvironment()) return;
  const previous = capabilityState().capabilities;
  if (state) workers.set(env, state);
  else workers.delete(env);
  status.set(env, state ? 'verified' : 'sandbox_unverified');
  published.delete(env);
  const current = capabilityState().capabilities;
  if (
    previous.screenshots !== current.screenshots ||
    previous.browserExtraction !== current.browserExtraction
  )
    await capabilityChanged();
}

// MCP dispatch and a subsequent browser stage share the call's budget.
// A direct handler call owns its own budget and needs the same live check.
const checked = new WeakSet<Budget>();
export async function checkWorkerForCall() {
  const { budget } = scope();
  if (!checked.has(budget)) {
    await probeBrowser();
    checkDeadline();
    checked.add(budget);
  }
}

export async function withRenderWorker<T>(
  capability: 'browserExtraction' | 'screenshots',
  work: () => Promise<T>
) {
  const env = getEnvironment();
  if (!env.RENDER_WORKER_SOCKET) throw new ControlError('capability_unavailable');
  await checkWorkerForCall();
  const state = workers.get(env);
  if (!state || !capabilityState().capabilities[capability])
    throw new ControlError('capability_unavailable');
  try {
    return await work();
  } catch (error) {
    if (workers.get(env)?.instanceId === state.instanceId) {
      if (error instanceof UnsupportedPageFormat) {
        legacyHtml.set(env, state.instanceId);
        await updateWorker(env, workers.get(env));
      } else if (error instanceof ControlError && error.reason === 'capability_unavailable')
        await updateWorker(env);
    }
    throw error;
  }
}

export async function probeBrowser() {
  const env = getEnvironment();
  const previous = status.get(env);
  if (!env.RENDER_WORKER_SOCKET && previous && previous !== 'probe_pending') return;
  if (probing.has(env)) return probing.get(env);
  const probe = (async () => {
    try {
      if (env.RENDER_WORKER_SOCKET) {
        const state = await workerReadiness().catch(() => undefined);
        await updateWorker(env, state);
        return;
      }
      const browser = await launch();
      try {
        await assertSandbox(browser);
      } finally {
        await boundedCleanup(() => browser.close());
      }
      status.set(env, 'verified');
      if (env === getEnvironment()) await capabilityChanged();
    } catch (error) {
      status.set(
        env,
        error instanceof CleanupError
          ? 'sandbox_unverified'
          : permanentFailure(error) ?? 'probe_pending'
      );
    } finally {
      probing.delete(env);
    }
  })();
  probing.set(env, probe);
  return probe;
}

export async function retryBrowserProbe() {
  const env = getEnvironment();
  if (env.RENDER_WORKER_SOCKET || status.get(env) === 'probe_pending') {
    await probeBrowser();
  }
}

export async function withBrowser<T>(work: (browser: Browser) => Promise<T>) {
  if (getEnvironment().RENDER_WORKER_SOCKET || !capabilityState().capabilities.browserExtraction)
    throw new ControlError('capability_unavailable');
  checkDeadline();

  const env = getEnvironment();
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= track(
      boundedCleanup(() =>
        launching.then(
          browser => browser.close(),
          () => undefined
        )
      ).catch(error => {
        status.set(env, 'sandbox_unverified');
        if (getEnvironment() === env) void capabilityChanged();
        throw error;
      })
    ));
  const launching = launch(Math.max(1, Math.min(10000, scope().end - performance.now())));
  const detach = onCancel(close);
  try {
    let browser: Browser;
    try {
      browser = await launching;
      checkDeadline();
      await assertSandbox(browser);
      checkDeadline();
    } catch (error) {
      checkDeadline();
      const reason = permanentFailure(error);
      if (!reason) throw new BrowserFailureError();
      if (status.get(env) === 'verified') {
        status.set(env, reason);
        await capabilityChanged();
      }
      throw new ControlError('capability_unavailable');
    }
    return await work(browser);
  } finally {
    try {
      await close();
    } finally {
      detach();
    }
  }
}

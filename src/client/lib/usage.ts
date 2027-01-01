import {
  FEEDBACK_MAX,
  NETWORK_MESSAGE,
  USAGE_BATCH_MAX,
  USAGE_DURATION_MAX_MS,
  detailLimit,
  isActionSlug,
  routePattern,
  type ClientUsageKind,
  type UsageEventInput,
} from '../../shared/usage.ts';

const ENDPOINT = '/api/usage-events';
const FLUSH_INTERVAL_MS = 10_000;
const QUEUE_MAX = 100;

let started = false;
let sessionActive = false;
let queue: UsageEventInput[] = [];
let offline = false;

/** Never through `fetchJson`: the log must not log its own requests. */
function post(events: UsageEventInput[]): Promise<Response> {
  return fetch(ENDPOINT, {
    method: 'POST',
    credentials: 'same-origin',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ events }),
  });
}

function flush(): void {
  // Sending now would only lose them.
  if (offline) {
    return;
  }
  const events = queue;
  queue = [];
  for (let index = 0; index < events.length; index += USAGE_BATCH_MAX) {
    try {
      post(events.slice(index, index + USAGE_BATCH_MAX)).catch(() => undefined);
    } catch {
      return;
    }
  }
}

export function logUsage(
  kind: Exclude<ClientUsageKind, 'feedback'>,
  detail: string,
  durationMs?: number,
): void {
  const { pathname } = window.location;
  if (!started || !sessionActive || pathname === '/login' || detail === '') {
    return;
  }
  if (kind === 'client_error' && detail.includes(NETWORK_MESSAGE)) {
    return;
  }
  if (queue.length >= QUEUE_MAX) {
    return;
  }
  queue.push({
    kind,
    page: routePattern(pathname),
    detail: detail.slice(0, detailLimit(kind)),
    ...(durationMs === undefined
      ? {}
      : { durationMs: Math.min(Math.round(durationMs), USAGE_DURATION_MAX_MS) }),
  });
}

/** One note for each period without network, not one for each failed request. */
export function logNetworkFailure(call: string): void {
  if (!offline) {
    offline = true;
    logUsage('api_error', call);
  }
}

export function noteServerReached(): void {
  offline = false;
}

/** Set while the logged-in shell is on screen; what is still queued at logout is dropped. */
export function setUsageSession(active: boolean): void {
  sessionActive = active;
  if (!active) {
    queue = [];
  }
}

/** Sent at once rather than queued, so that a failure can be shown. */
export async function sendFeedback(text: string, pathname: string): Promise<void> {
  const response = await post([
    { kind: 'feedback', page: routePattern(pathname), detail: text.slice(0, FEEDBACK_MAX) },
  ]);
  if (!response.ok) {
    throw new Error(`Feedback was rejected with ${response.status}`);
  }
}

function onClick(event: MouseEvent): void {
  if (!(event.target instanceof Element)) {
    return;
  }
  const slug = event.target.closest('[data-usage]')?.getAttribute('data-usage');
  if (slug && isActionSlug(slug)) {
    logUsage('action', slug);
  }
}

/** An object without a prototype has no string form, and throwing here would raise a new error. */
function describe(reason: unknown): string {
  try {
    return String(reason);
  } catch {
    return 'Ukjent feil';
  }
}

function onError(event: ErrorEvent): void {
  logUsage('client_error', event.message);
}

function onRejection(event: PromiseRejectionEvent): void {
  logUsage('client_error', describe(event.reason));
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') {
    flush();
  }
}

/** Called from `main.tsx` only, so that nothing else, tests included, sends anything. */
export function startUsageLog(): () => void {
  started = true;
  const interval = setInterval(flush, FLUSH_INTERVAL_MS);
  document.addEventListener('click', onClick, true);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', flush);
  window.addEventListener('online', noteServerReached);
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  return () => {
    started = false;
    queue = [];
    offline = false;
    clearInterval(interval);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', flush);
    window.removeEventListener('online', noteServerReached);
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}

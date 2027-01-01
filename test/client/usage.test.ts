/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchJson } from '../../src/client/api/client.ts';
import { apiErrorMessage } from '../../src/client/lib/errorMessage.ts';
import { logUsage, setUsageSession, startUsageLog } from '../../src/client/lib/usage.ts';

type Sent = { kind: string; page: string; detail: string; durationMs?: number };

const ok = () => Promise.resolve(new Response(null, { status: 204 }));

function batches(): Sent[][] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => url === '/api/usage-events')
    .map(([, init]) => (JSON.parse(String(init?.body)) as { events: Sent[] }).events);
}

async function flushed(): Promise<Sent[]> {
  await vi.advanceTimersByTimeAsync(10_000);
  return batches().flat();
}

describe('usage log', () => {
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(ok));
    window.history.pushState({}, '', '/receipts/42');
    stop = startUsageLog();
    setUsageSession(true);
  });

  afterEach(() => {
    stop();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('sends the queue after 10 s with the route pattern, and nothing when empty', async () => {
    logUsage('client_error', 'boom');
    expect(batches()).toEqual([]);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(batches()).toEqual([[{ kind: 'client_error', page: '/receipts/:id', detail: 'boom' }]]);
  });

  it('flushes with keepalive when the page is hidden', () => {
    logUsage('client_error', 'one');
    window.dispatchEvent(new Event('pagehide'));
    logUsage('client_error', 'two');
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    visibility.mockRestore();

    expect(batches()).toHaveLength(2);
    expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ keepalive: true });
  });

  it('sends batches of at most 50 and keeps at most 100', async () => {
    for (let i = 0; i < 130; i += 1) {
      logUsage('client_error', `e${i}`);
    }

    await flushed();

    expect(batches().map((batch) => batch.length)).toEqual([50, 50]);
  });

  it('cuts a long detail', async () => {
    logUsage('client_error', 'x'.repeat(2000));

    expect((await flushed())[0]?.detail).toHaveLength(500);
  });

  it('clamps a duration the server would reject', async () => {
    logUsage('slow', 'GET /api/products', 9_000_000);

    expect((await flushed())[0]?.durationMs).toBe(3_600_000);
  });

  it('records a rejection whose reason cannot be turned into text', async () => {
    const rejection = new Event('unhandledrejection');
    Object.assign(rejection, { reason: Object.create(null) });
    const thrown: unknown[] = [];
    const onError = (event: ErrorEvent) => thrown.push(event.error);
    window.addEventListener('error', onError);

    window.dispatchEvent(rejection);
    window.removeEventListener('error', onError);

    expect(thrown).toEqual([]);
    expect((await flushed()).map((event) => event.detail)).toEqual(['Ukjent feil']);
  });

  it('sends nothing from /login', async () => {
    window.history.pushState({}, '', '/login');
    logUsage('client_error', 'boom');

    expect(await flushed()).toEqual([]);
  });

  it('drops the queue when the session ends and records nothing while logged out', async () => {
    logUsage('client_error', 'before');
    setUsageSession(false);
    logUsage('client_error', 'after');
    setUsageSession(true);

    expect(await flushed()).toEqual([]);
  });

  it('does not throw or retry when sending fails', async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError('offline'));
    logUsage('client_error', 'boom');

    await vi.advanceTimersByTimeAsync(60_000);

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('records window errors, unhandled rejections and shown error messages', async () => {
    window.dispatchEvent(new ErrorEvent('error', { message: 'broke' }));
    const rejection = new Event('unhandledrejection');
    Object.assign(rejection, { reason: new Error('nope') });
    window.dispatchEvent(rejection);
    apiErrorMessage(new Error('internal'));

    expect((await flushed()).map((event) => [event.kind, event.detail])).toEqual([
      ['client_error', 'broke'],
      ['client_error', 'Error: nope'],
      ['client_error', 'Noe gikk galt'],
    ]);
  });

  it('records a known data-usage slug on click and never the button text', async () => {
    document.body.innerHTML = `
      <button data-usage="scan"><span>Lettmelk</span></button>
      <button data-usage="something-else">x</button>
      <button>Brød</button>`;

    document.querySelector('span')?.click();
    document.querySelectorAll('button').forEach((button, index) => index > 0 && button.click());

    expect(await flushed()).toEqual([{ kind: 'action', page: '/receipts/:id', detail: 'scan' }]);
  });

  describe('fetchJson', () => {
    function answer(status: number, afterMs = 0) {
      vi.mocked(fetch).mockImplementation((url) =>
        url === '/api/usage-events'
          ? ok()
          : new Promise((resolve) =>
              setTimeout(() => resolve(new Response('{}', { status })), afterMs),
            ),
      );
    }

    async function call(url: string, init?: RequestInit, afterMs = 0) {
      const request = fetchJson(url, init).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(afterMs);
      await request;
    }

    it('records a 5xx with ids replaced and no query string', async () => {
      answer(500);

      await call('/api/receipts/42/scan?q=melk', { method: 'POST' });

      expect(await flushed()).toMatchObject([
        { kind: 'api_error', detail: 'POST /api/receipts/:id/scan 500' },
      ]);
    });

    it('records a network failure', async () => {
      vi.mocked(fetch).mockImplementationOnce(() => Promise.reject(new TypeError('offline')));

      await call('/api/products');
      answer(200);
      await call('/api/products');

      expect(await flushed()).toMatchObject([
        { kind: 'api_error', detail: 'GET /api/products network' },
      ]);
    });

    it('records nothing for a 4xx', async () => {
      answer(409);

      await call('/api/products');

      expect(await flushed()).toEqual([]);
    });

    it('records a call over 1000 ms as slow', async () => {
      answer(200, 1500);

      await call('/api/products?q=a', undefined, 1500);

      expect(await flushed()).toMatchObject([
        { kind: 'slow', detail: 'GET /api/products', durationMs: 1500 },
      ]);
    });

    it.each([
      '/api/shopping-lists/3/proposals',
      '/api/shopping-lists/3/prices',
      '/api/receipts/3/rematch',
    ])('does not call %s slow', async (url) => {
      answer(200, 5000);

      await call(url, undefined, 5000);

      expect(await flushed()).toEqual([]);
    });
  });
});

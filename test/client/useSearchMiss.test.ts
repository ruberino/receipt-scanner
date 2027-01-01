/** @vitest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setUsageSession, startUsageLog } from '../../src/client/lib/usage.ts';
import { useSearchMiss } from '../../src/client/lib/useSearchMiss.ts';

describe('useSearchMiss', () => {
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))),
    );
    stop = startUsageLog();
    setUsageSession(true);
  });

  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('records the text that stood still, not the ones typed on the way to it', () => {
    const { rerender } = renderHook(({ query }) => useSearchMiss(query, query, []), {
      initialProps: { query: 'to' },
    });
    vi.advanceTimersByTime(700);
    rerender({ query: 'tof' });
    vi.advanceTimersByTime(700);
    rerender({ query: 'tofu' });
    vi.advanceTimersByTime(10_000);

    const sent = vi.mocked(fetch).mock.calls.flatMap(([, init]) => {
      const body = JSON.parse(String(init?.body)) as { events: { detail: string }[] };
      return body.events.map((event) => event.detail);
    });
    expect(sent).toEqual(['tofu']);
  });
});

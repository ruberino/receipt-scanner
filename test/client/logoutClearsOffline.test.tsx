/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useLogout } from '../../src/client/api/queries.ts';
import {
  hasSession,
  loadStoredList,
  pendingChecks,
  queueCheck,
  saveList,
  setSession,
} from '../../src/client/lib/offlineStore.ts';

describe('logging out on a shared phone (T64)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('clears the stored list and the queue, also without network', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('offline'))),
    );
    saveList(null, 1);
    setSession(true);
    queueCheck(1, true);
    const client = new QueryClient();
    const { result } = renderHook(() => useLogout(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, children),
    });

    await act(() => result.current.mutateAsync().catch(() => undefined));

    expect(loadStoredList()).toBeNull();
    expect(pendingChecks()).toEqual({});
    expect(hasSession()).toBe(false);
  });
});

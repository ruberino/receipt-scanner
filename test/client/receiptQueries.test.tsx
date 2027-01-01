/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStatsSummary, useUpdateReceipt } from '../../src/client/api/queries.ts';

function setup() {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe('receipt queries (T53)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for the last 12 months of statistics', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const { wrapper } = setup();

    renderHook(() => useStatsSummary(true), { wrapper });

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/stats/summary?months=12');
  });

  it('puts the saved receipt in the cache without waiting for a refetch', async () => {
    const saved = { id: 1, storeName: 'Testbutikken' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(saved))));
    const { queryClient, wrapper } = setup();
    const { result } = renderHook(() => useUpdateReceipt(1), { wrapper });

    await act(() => result.current.mutateAsync({ storeName: 'Testbutikken' }));

    expect(queryClient.getQueryData(['receipt', 1])).toEqual(saved);
  });
});

/** @vitest-environment jsdom */
import { act } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShoppingList, ShoppingListItem } from '../../src/shared/schemas.ts';
import ShoppingListPage from '../../src/client/pages/ShoppingListPage.tsx';
import { ToastProvider } from '../../src/client/components/Toast.tsx';

// Real hooks and a real query cache against a fake server: these are about the interplay between
// the optimistic check-off, the mutation and the refetches (T52).

function item(id: number, name: string): ShoppingListItem {
  return {
    id,
    productId: null,
    name,
    quantityText: null,
    source: 'manual',
    reason: null,
    checked: false,
    position: id,
    category: null,
  };
}

let serverItems: ShoppingListItem[];
let listRequests: number;
let listFails: boolean;
let patchResponses: ((ok: boolean) => void)[];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const serverError = () =>
  json({ error: { code: 'INTERNAL', message: 'Serverfeil', requestId: 'x' } }, 500);

function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  if (init?.method === 'PATCH') {
    const id = Number(url.split('/').pop());
    const { checked } = JSON.parse(String(init.body)) as { checked: boolean };
    return new Promise((resolve) => {
      patchResponses.push((ok) => {
        if (!ok) {
          resolve(serverError());
          return;
        }
        serverItems = serverItems.map((row) => (row.id === id ? { ...row, checked } : row));
        resolve(json(serverItems.find((row) => row.id === id)));
      });
    });
  }
  if (url === '/api/health') {
    return Promise.resolve(json({ priceCheck: 'off' }));
  }
  listRequests += 1;
  if (listFails) {
    return Promise.resolve(serverError());
  }
  const list: ShoppingList = {
    id: 1,
    weekStart: '2026-09-07',
    status: 'open',
    createdAt: '2026-09-06T00:00:00.000Z',
    completedAt: null,
    items: serverItems,
    receipts: [],
    trip: null,
  };
  return Promise.resolve(json(list));
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    // React Query notifies on a zero timeout, which an interval's answer schedules at the very end.
    await vi.advanceTimersByTimeAsync(10);
  });
}

async function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter>
          <ShoppingListPage />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  await advance(0);
}

const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(name) });

async function tap(name: string) {
  fireEvent.click(box(name));
  await advance(0);
}

async function answerPatch(index: number, ok = true) {
  patchResponses[index]?.(ok);
  await advance(0);
}

describe('ShoppingListPage against a server (T52)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    serverItems = [item(1, 'Kaffe'), item(2, 'Melk')];
    listRequests = 0;
    listFails = false;
    patchResponses = [];
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows a check-off that another phone undid after it was saved', async () => {
    await renderPage();
    await tap('Kaffe');
    await answerPatch(0);
    expect(box('Kaffe')).toBeChecked();

    serverItems = [item(1, 'Kaffe'), item(2, 'Melk')];
    await advance(15_000);

    expect(box('Kaffe')).not.toBeChecked();
  });

  it('stays checked while saving, even if a poll answers with the old state', async () => {
    await renderPage();
    await tap('Kaffe');
    await advance(15_000);
    expect(box('Kaffe')).toBeChecked();

    await answerPatch(0);
    expect(box('Kaffe')).toBeChecked();
  });

  it('stays checked when the save succeeds but the refetch fails', async () => {
    await renderPage();
    await tap('Kaffe');
    listFails = true;
    await answerPatch(0);

    expect(box('Kaffe')).toBeChecked();
  });

  it('reverts a failed save even when another item was tapped after it', async () => {
    await renderPage();
    await tap('Kaffe');
    await tap('Melk');
    await answerPatch(0, false);
    await answerPatch(1);

    expect(box('Kaffe')).not.toBeChecked();
    expect(box('Melk')).toBeChecked();
  });

  it('keeps the latest tap while an earlier save of the same item finishes', async () => {
    await renderPage();
    await tap('Kaffe');
    await tap('Kaffe');
    await answerPatch(0);
    expect(box('Kaffe')).not.toBeChecked();

    await answerPatch(1);
    expect(box('Kaffe')).not.toBeChecked();
  });

  it('polls the open list only while the page is visible', async () => {
    await renderPage();
    await advance(15_000);
    expect(listRequests).toBe(2);

    focusManager.setFocused(false);
    await advance(60_000);
    expect(listRequests).toBe(2);
  });

  it('keeps showing the list when a poll fails', async () => {
    await renderPage();
    listFails = true;
    await advance(15_000);

    expect(box('Kaffe')).toBeInTheDocument();
    expect(screen.queryByText('Noe gikk galt')).not.toBeInTheDocument();
  });
});

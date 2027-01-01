/** @vitest-environment jsdom */
import { act } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShoppingList, ShoppingListItem } from '../../src/shared/schemas.ts';
import App from '../../src/client/App.tsx';
import { createQueryClient } from '../../src/client/lib/queryClient.ts';
import { startUsageLog } from '../../src/client/lib/usage.ts';

// The whole app against a fake server whose network can be cut or left hanging (T64). Closing the
// app is unmounting it: only what the app stored itself survives.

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

let network: 'up' | 'down' | 'hang' | 'gateway';
let loggedIn: boolean;
let serverItems: ShoppingListItem[];
let serverList: 'open' | 'gone' | 'done';
let patches: { id: number; checked: boolean }[];
let usage: { kind: string; detail: string }[];
let heldPatches: (() => void)[] | null;
let completions: number;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

const apiError = (status: number) =>
  json({ error: { code: 'X', message: `Feil ${status}`, requestId: 'r' } }, status);

function answer(url: string, init?: RequestInit): Response {
  if (url === '/api/usage-events') {
    const body = JSON.parse(String(init?.body)) as { events: typeof usage };
    usage.push(...body.events);
    return new Response(null, { status: 204 });
  }
  if (url === '/api/health') {
    return json({ priceCheck: 'off' });
  }
  if (url === '/api/auth/login') {
    loggedIn = true;
    return new Response(null, { status: 204 });
  }
  if (!loggedIn) {
    return apiError(401);
  }
  if (url === '/api/auth/me') {
    return json({ authenticated: true });
  }
  if (init?.method === 'PATCH') {
    const id = Number(url.split('/').pop());
    const { checked } = JSON.parse(String(init.body)) as { checked: boolean };
    patches.push({ id, checked });
    if (!serverItems.some((row) => row.id === id) || serverList === 'gone') {
      return apiError(404);
    }
    if (serverList === 'done') {
      return apiError(409);
    }
    serverItems = serverItems.map((row) => (row.id === id ? { ...row, checked } : row));
    return json(serverItems.find((row) => row.id === id));
  }
  if (url === '/api/shopping-lists/1/complete') {
    completions += 1;
    serverList = 'done';
    return json({});
  }
  if (url === '/api/shopping-lists/current') {
    if (serverList !== 'open') {
      return apiError(404);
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
    return json(list);
  }
  return json([]);
}

function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  if (network === 'down') {
    return Promise.reject(new TypeError('Failed to fetch'));
  }
  if (network === 'hang') {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('Aborted', 'AbortError')),
      );
    });
  }
  if (network === 'gateway') {
    return Promise.resolve(new Response('<html></html>', { status: 503 }));
  }
  if (heldPatches !== null && init?.method === 'PATCH') {
    const held = heldPatches;
    return new Promise((resolve, reject) => {
      held.push(() => resolve(answer(url, init)));
      init.signal?.addEventListener('abort', () =>
        reject(new DOMException('Aborted', 'AbortError')),
      );
    });
  }
  return Promise.resolve(answer(url, init));
}

async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await vi.advanceTimersByTimeAsync(10);
  });
}

async function openApp(path = '/') {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await advance();
}

const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(name) });
const queryBox = (name: string) => screen.queryByRole('checkbox', { name: new RegExp(name) });

async function tap(name: string) {
  fireEvent.click(box(name));
  await advance();
}

async function reconnect() {
  network = 'up';
  act(() => void window.dispatchEvent(new Event('online')));
  await advance();
}

/** Opens the app with coverage, then leaves it. */
async function visitWithCoverage() {
  await openApp();
  cleanup();
}

describe('the shopping list without coverage (T64)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-07T12:32:00.000Z'));
    network = 'up';
    loggedIn = true;
    serverList = 'open';
    serverItems = [item(1, 'Kaffe'), item(2, 'Melk')];
    patches = [];
    usage = [];
    heldPatches = null;
    completions = 0;
    window.history.pushState({}, '', '/');
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
  });

  afterEach(async () => {
    cleanup();
    await advance(20_000); // lets a hanging request time out
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('opens cold without network on the last seen list and says from when', async () => {
    await visitWithCoverage();
    network = 'down';
    vi.setSystemTime(new Date('2026-09-07T13:10:00.000Z'));

    await openApp();

    expect(box('Kaffe')).not.toBeChecked();
    expect(screen.getByText('Uten nett. Viser lista fra kl. 14:32.')).toBeInTheDocument();
    expect(screen.queryByText('Noe gikk galt')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Passord')).not.toBeInTheDocument();
  });

  it('drops the line about no network once the list is fetched again', async () => {
    await visitWithCoverage();
    network = 'down';
    await openApp();

    await reconnect();

    expect(screen.queryByText(/Uten nett/)).not.toBeInTheDocument();
  });

  it('checks off at once, keeps it across a reopen and sends it when the network is back', async () => {
    await visitWithCoverage();
    network = 'down';
    await openApp();

    await tap('Kaffe');
    expect(box('Kaffe')).toBeChecked();
    cleanup();

    await openApp();
    expect(box('Kaffe')).toBeChecked();

    await reconnect();
    expect(patches).toEqual([{ id: 1, checked: true }]);
    expect(serverItems[0]?.checked).toBe(true);
    expect(box('Kaffe')).toBeChecked();

    await advance(60_000);
    expect(patches).toHaveLength(1);
  });

  it('sends the queued check-off on the next open when the app was closed offline', async () => {
    await visitWithCoverage();
    network = 'down';
    await openApp();
    await tap('Kaffe');
    cleanup();

    network = 'up';
    await openApp();

    expect(patches).toEqual([{ id: 1, checked: true }]);
  });

  it('updates the stored list when the check-off is sent from another page', async () => {
    await visitWithCoverage();
    network = 'down';
    await openApp();
    await tap('Kaffe');
    fireEvent.click(screen.getByRole('link', { name: 'Varer' }));
    await reconnect();
    expect(serverItems[0]?.checked).toBe(true);
    cleanup();
    network = 'down';

    await openApp();

    expect(box('Kaffe')).toBeChecked();
  });

  it('updates the stored list when the list was never loaded in this visit', async () => {
    await visitWithCoverage();
    network = 'down';
    await openApp();
    await tap('Kaffe');
    cleanup();
    network = 'up';
    await openApp('/products');
    expect(serverItems[0]?.checked).toBe(true);
    cleanup();
    network = 'down';

    await openApp();

    expect(box('Kaffe')).toBeChecked();
  });

  it('completes the list once when the button is tapped twice during the send', async () => {
    await openApp();
    heldPatches = [];
    await tap('Kaffe');
    const button = screen.getByRole('button', { name: 'Ferdig handlet' });

    fireEvent.click(button);
    await advance();
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Fullfører …');
    fireEvent.click(button);
    await advance();
    heldPatches.forEach((release) => release());
    heldPatches = null;
    await advance();

    expect(completions).toBe(1);
  });

  it('frees the button when finishing fails for lack of network', async () => {
    await openApp();
    network = 'down';
    await tap('Kaffe');

    fireEvent.click(screen.getByRole('button', { name: 'Ferdig handlet' }));
    await advance();

    expect(screen.getByRole('button', { name: 'Ferdig handlet' })).toBeEnabled();
  });

  it('sends only the last choice for an item', async () => {
    await visitWithCoverage();
    network = 'down';
    await openApp();
    await tap('Kaffe');
    await tap('Kaffe');
    await tap('Kaffe');

    patches = [];
    await reconnect();

    expect(patches).toEqual([{ id: 1, checked: true }]);
  });

  it('keeps a check-off through a gateway error and sends it later', async () => {
    await openApp();
    network = 'gateway';

    await tap('Kaffe');
    await advance(20_000);
    expect(box('Kaffe')).toBeChecked();

    network = 'up';
    await advance(20_000);
    expect(serverItems[0]?.checked).toBe(true);
  });

  it('says that there is no open list when none was open last time', async () => {
    serverList = 'gone';
    await visitWithCoverage();
    network = 'down';

    await openApp();

    expect(screen.getByText('Uten nett. Det var ingen åpen handleliste sist.')).toBeInTheDocument();
    expect(screen.queryByText('Noe gikk galt')).not.toBeInTheDocument();
  });

  it('shows the server state plus the check-offs not yet sent', async () => {
    await visitWithCoverage();
    network = 'down';
    await openApp();
    await tap('Kaffe');
    serverItems = [item(1, 'Kaffe'), { ...item(2, 'Melk'), checked: true }, item(3, 'Egg')];

    await reconnect();

    expect(box('Kaffe')).toBeChecked();
    expect(box('Melk')).toBeChecked();
    expect(box('Egg')).not.toBeChecked();
  });

  it.each(['item', 'list', 'completed list'])(
    'drops a check-off silently when the %s is gone meanwhile',
    async (gone) => {
      await visitWithCoverage();
      network = 'down';
      await openApp();
      await tap('Kaffe');
      if (gone === 'item') {
        serverItems = [item(2, 'Melk')];
      } else {
        serverList = gone === 'list' ? 'gone' : 'done';
      }

      await reconnect();
      await advance(60_000);

      expect(patches).toHaveLength(1);
      expect(queryBox('Kaffe')).not.toBeInTheDocument();
      expect(screen.queryByText(/Feil/)).not.toBeInTheDocument();
    },
  );

  it('shows a check-off at once when the request hangs, and sends it again later', async () => {
    await openApp();
    network = 'hang';

    await tap('Kaffe');
    expect(box('Kaffe')).toBeChecked();

    await advance(30_000);
    expect(box('Kaffe')).toBeChecked();
    expect(screen.getByText(/Uten nett\. Viser lista fra/)).toBeInTheDocument();

    network = 'up';
    await advance(30_000);
    expect(serverItems[0]?.checked).toBe(true);
  });

  it('shows the stored list while a cold start hangs', async () => {
    await visitWithCoverage();
    network = 'hang';

    await openApp();

    expect(box('Kaffe')).toBeInTheDocument();
  });

  it('keeps check-offs through an expired session and sends them after login', async () => {
    await visitWithCoverage();
    network = 'down';
    await openApp();
    await tap('Kaffe');
    loggedIn = false;

    await reconnect();
    expect(screen.getByLabelText('Passord')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Passord'), { target: { value: 'hemmelig123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Logg inn' }));
    await advance();
    await advance();

    expect(serverItems[0]?.checked).toBe(true);
    expect(box('Kaffe')).toBeChecked();
  });

  it('does not open the stored list after the session expired', async () => {
    await visitWithCoverage();
    loggedIn = false;
    await visitWithCoverage();
    network = 'down';

    await openApp();

    expect(screen.getByLabelText('Passord')).toBeInTheDocument();
  });

  it('says that adding needs network', async () => {
    await visitWithCoverage();
    network = 'down';
    await openApp();

    expect(screen.getByRole('combobox', { name: 'Legg til vare' })).toBeDisabled();
    expect(screen.getByPlaceholderText('Å legge til varer krever nett')).toBeInTheDocument();
  });

  it('says in plain words that finishing the trip needs network, and does not finish it', async () => {
    await visitWithCoverage();
    network = 'down';
    await openApp();
    await tap('Kaffe');

    fireEvent.click(screen.getByRole('button', { name: 'Ferdig handlet' }));
    await advance();

    expect(screen.getByText('Uten nett. Dette krever dekning.')).toBeInTheDocument();
    expect(box('Kaffe')).toBeChecked();
  });

  it('notes a period without network once in the usage log, and sends the note afterwards', async () => {
    const stop = startUsageLog();
    await openApp();
    network = 'down';
    await tap('Kaffe');
    await advance(60_000);

    await reconnect();
    await advance(10_000);
    stop();

    expect(usage.filter((event) => event.kind !== 'action')).toMatchObject([
      { kind: 'api_error', detail: expect.stringContaining('network') },
    ]);
  });
});

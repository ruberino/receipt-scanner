/** @vitest-environment jsdom */
import { act } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClientProvider, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App.tsx';
import { createQueryClient } from '../../src/client/lib/queryClient.ts';
import { saveList, setSession } from '../../src/client/lib/offlineStore.ts';

// A page that has loaded keeps what it shows when a later refetch fails (T64).

const receiptSummary = {
  id: 1,
  status: 'done',
  storeName: 'Testbutikken',
  purchasedAt: '2026-09-01',
  totalOre: 10000,
  lineCount: 0,
  warnings: [],
  errorMessage: null,
  possibleDuplicateOf: null,
  reviewedAt: null,
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
  shoppingListId: null,
};

const receiptDetail = {
  ...receiptSummary,
  shoppingList: null,
  imageUrl: '/api/receipts/1/image',
  hasImage: false,
  imported: false,
  lines: [],
};

const productDetail = {
  id: 1,
  name: 'Testmelk',
  category: 'Meieri',
  suppressed: false,
  timesBought: 1,
  lastBought: '2026-09-01',
  medianIntervalDays: null,
  aliases: [],
  purchases: [],
  parentId: null,
  variantCount: 0,
  parent: null,
  variants: [],
  groupStats: null,
};

const doneList = {
  id: 1,
  weekStart: '2026-09-07',
  status: 'done',
  createdAt: '2026-09-06T00:00:00.000Z',
  completedAt: '2026-09-07T00:00:00.000Z',
  items: [],
  receipts: [],
  trip: null,
};

async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await vi.advanceTimersByTimeAsync(10);
  });
}

async function open(path: string, cached: [QueryKey, unknown][]): Promise<QueryClient> {
  const client = createQueryClient();
  for (const [key, data] of cached) {
    client.setQueryData(key, data);
  }
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await advance(30_000); // past every retry
  return client;
}

const errorText = /Noe gikk galt|Fant ikke|Denne siden krever dekning/;

describe('a loaded page when a refetch fails (T64)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setSession(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('offline'))),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each<[string, string, QueryKey, unknown, string]>([
    ['the receipt page', '/receipts/1', ['receipt', 1], receiptDetail, 'Testbutikken'],
    ['the product page', '/products/1', ['products', 'detail', 1], productDetail, 'Testmelk'],
    ['the product list', '/products', ['products', 'list', '', false], [productDetail], 'Testmelk'],
    [
      'the receipt list',
      '/receipts',
      ['receipts', 'list'],
      { pages: [[receiptSummary]], pageParams: [0] },
      'Testbutikken',
    ],
    [
      'a completed list',
      '/shopping-lists/1',
      ['shopping-lists', 'detail', 1],
      doneList,
      'Handleliste uke 37',
    ],
  ])('keeps %s', async (_name, path, key, data, shown) => {
    await open(path, [[key, data]]);

    expect(screen.getAllByText(new RegExp(shown)).length).toBeGreaterThan(0);
    expect(screen.queryByText(errorText)).not.toBeInTheDocument();
  });

  it('keeps the suggestions', async () => {
    saveList(null, Date.now());

    await open('/', [
      [
        ['suggestions'],
        [
          {
            productId: 1,
            name: 'Testmelk',
            category: 'Meieri',
            reason: 'Testgrunn',
            quantityText: null,
            score: 1,
          },
        ],
      ],
    ]);

    expect(screen.getByText('Testmelk')).toBeInTheDocument();
    expect(screen.queryByText(errorText)).not.toBeInTheDocument();
  });

  async function openStatistics() {
    const details = screen.getByText('Statistikk og historikk').closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await advance(30_000);
  }

  const receiptPages: [QueryKey, unknown] = [
    ['receipts', 'list'],
    { pages: [[receiptSummary]], pageParams: [0] },
  ];

  it('keeps the statistics', async () => {
    await open('/receipts', [
      receiptPages,
      [['stats', 'price-changes'], []],
      [
        ['stats', 'summary'],
        {
          months: [],
          topProducts: [],
          aiProposals: { proposals: 0, proposed: 0, accepted: 0, byKind: [] },
          trips: { trips: 0, planned: 0, bought: 0, unplanned: 0, aiAccepted: 0, aiBought: 0 },
        },
      ],
      [['shopping-lists', 'history'], []],
    ]);

    await openStatistics();

    expect(screen.getByText('Ingen faste varer har blitt tydelig dyrere.')).toBeInTheDocument();
    expect(screen.queryByText(errorText)).not.toBeInTheDocument();
  });

  it('says that the statistics need network, the dearer products included', async () => {
    await open('/receipts', [receiptPages]);

    await openStatistics();

    expect(screen.getAllByText('Uten nett. Denne siden krever dekning.')).toHaveLength(3);
    expect(screen.queryByText('Noe gikk galt')).not.toBeInTheDocument();
  });

  it('says so when more receipts cannot be fetched, and keeps the ones shown', async () => {
    const full = Array.from({ length: 50 }, (_, index) => ({
      ...receiptSummary,
      id: index + 1,
    }));
    await open('/receipts', [[['receipts', 'list'], { pages: [full], pageParams: [0] }]]);

    fireEvent.click(screen.getByRole('button', { name: /flere/i }));
    await advance(30_000);

    expect(screen.getAllByText('Testbutikken')).toHaveLength(50);
    expect(screen.getByText('Uten nett. Denne siden krever dekning.')).toBeInTheDocument();
  });

  it('does not send a logged-in household to the login page on a server error', async () => {
    const client = await open('/products', [
      [['me'], { authenticated: true }],
      [['products', 'list', '', false], [productDetail]],
    ]);
    vi.mocked(fetch).mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: 'INTERNAL', message: 'Feil', requestId: 'r' } }),
          { status: 500 },
        ),
      ),
    );

    await act(() => client.invalidateQueries({ queryKey: ['me'] }));
    await advance(30_000);

    expect(screen.queryByLabelText('Passord')).not.toBeInTheDocument();
    expect(screen.getByText('Testmelk')).toBeInTheDocument();
  });
});

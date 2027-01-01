/** @vitest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PriceCheck from '../../src/client/components/PriceCheck.tsx';
import { ToastProvider } from '../../src/client/components/Toast.tsx';
import type { PriceCheck as PriceCheckResult } from '../../src/shared/priceCheck.ts';
import type { ShoppingListItem } from '../../src/shared/schemas.ts';

const prices = (Meny: number | null, Spar: number | null) => ({
  Oda: null,
  Meny,
  Spar,
  Joker: null,
});

const RESULT: PriceCheckResult = {
  itemCount: 3,
  comparableCount: 1,
  incomplete: false,
  stores: [
    { store: 'Spar', comparableOre: 4400, totalOre: 4400, itemCount: 1 },
    { store: 'Meny', comparableOre: 4590, totalOre: 7580, itemCount: 2 },
  ],
  items: [
    {
      itemId: 1,
      name: 'Egg',
      quantity: 1,
      match: { name: 'Egg 12pk', approximate: true, byWeight: false, prices: prices(4590, 4400) },
    },
    {
      itemId: 2,
      name: 'Bananer',
      quantity: 1,
      match: {
        name: 'Bananer løsvekt',
        approximate: false,
        byWeight: true,
        prices: prices(2990, null),
      },
    },
    { itemId: 3, name: 'Bursdagskake', quantity: 1, match: null },
  ],
};

function stubFetch(health: 'on' | 'off', prices: () => Response) {
  const fetchMock = vi.fn(async (path: string) =>
    path === '/api/health' ? Response.json({ priceCheck: health }) : prices(),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const EGGS = { id: 1, name: 'Egg', quantityText: '1 stk', checked: false } as ShoppingListItem;

function renderCheck() {
  const ui = (items: ShoppingListItem[]) => (
    <ToastProvider>
      <PriceCheck listId={7} items={items} />
    </ToastProvider>
  );
  const { rerender } = render(ui([EGGS]));
  return { showItems: (items: ShoppingListItem[]) => rerender(ui(items)) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PriceCheck', () => {
  it('shows no button when the feature is off', async () => {
    const fetchMock = stubFetch('off', () => Response.json(RESULT));
    renderCheck();

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Sjekk pris' })).toBeNull();
  });

  it('lists the stores with the cheapest named in text, the matches and what was not found', async () => {
    const fetchMock = stubFetch('on', () => Response.json(RESULT));
    renderCheck();

    await userEvent.click(await screen.findByRole('button', { name: 'Sjekk pris' }));

    expect(await screen.findByText('Billigst')).toBeDefined();
    expect(fetchMock).toHaveBeenCalledWith('/api/shopping-lists/7/prices', expect.anything());
    expect(screen.getByText('Gjelder 1 av 3 varer')).toBeDefined();
    expect(screen.getByText(/omtrent: Egg 12pk/)).toBeDefined();
    expect(screen.getByText(/vektvare: Bananer løsvekt/)).toBeDefined();
    expect(screen.getByText('Fant ingen pris: Bursdagskake')).toBeDefined();
  });

  it('shows no comparable sum when the stores share no item', async () => {
    const stores = RESULT.stores.map((store) => ({ ...store, comparableOre: 0 }));
    stubFetch('on', () => Response.json({ ...RESULT, comparableCount: 0, stores }));
    renderCheck();

    await userEvent.click(await screen.findByRole('button', { name: 'Sjekk pris' }));

    expect(
      await screen.findByText('Butikkene har ingen felles varer å sammenligne.'),
    ).toBeDefined();
    expect(screen.queryByText(/^0,00/)).toBeNull();
    expect(screen.getByText(/Alt butikken har: 75,80/)).toBeDefined();
  });

  it('says when a store has too few of the items to be compared', async () => {
    const stores: PriceCheckResult['stores'] = [
      ...RESULT.stores,
      { store: 'Oda', comparableOre: null, totalOre: 1250, itemCount: 1 },
    ];
    stubFetch('on', () => Response.json({ ...RESULT, stores }));
    renderCheck();

    await userEvent.click(await screen.findByRole('button', { name: 'Sjekk pris' }));

    expect(await screen.findByText(/12,50 kr for 1 vare, for få til å sammenligne/)).toBeDefined();
  });

  it('says when the list has changed since the prices were fetched', async () => {
    stubFetch('on', () => Response.json(RESULT));
    const { showItems } = renderCheck();
    await userEvent.click(await screen.findByRole('button', { name: 'Sjekk pris' }));
    await screen.findByText('Billigst');
    expect(screen.queryByText(/Listen er endret/)).toBeNull();

    showItems([{ ...EGGS, quantityText: '3 stk' }]);

    expect(screen.getByText('Listen er endret siden prisene ble hentet.')).toBeDefined();
  });

  it('shows the server message when the check fails', async () => {
    stubFetch('on', () =>
      Response.json(
        { error: { code: 'INTERNAL', message: 'Fikk ikke hentet priser', requestId: 'r' } },
        { status: 502 },
      ),
    );
    renderCheck();

    await userEvent.click(await screen.findByRole('button', { name: 'Sjekk pris' }));

    expect(await screen.findByText('Fikk ikke hentet priser')).toBeDefined();
  });

  it('names the Kiwi prices as taken from the receipts, with their dates', async () => {
    const receipt = (ore: number, date: string, approximate: boolean) => [
      { store: 'Kiwi' as const, ore, date, approximate },
    ];
    const [eggs, bananas, cake] = RESULT.items as [
      PriceCheckResult['items'][number],
      PriceCheckResult['items'][number],
      PriceCheckResult['items'][number],
    ];
    stubFetch('on', () =>
      Response.json({
        ...RESULT,
        stores: [
          ...RESULT.stores,
          {
            store: 'Kiwi',
            comparableOre: 4600,
            totalOre: 7600,
            itemCount: 2,
            bought: { from: '2026-11-03', to: '2026-12-28' },
          },
        ],
        items: [
          { ...eggs, receiptPrices: receipt(4600, '2026-12-28', false) },
          bananas,
          { ...cake, receiptPrices: receipt(3000, '2026-11-03', true) },
        ],
      }),
    );
    renderCheck();

    await userEvent.click(await screen.findByRole('button', { name: 'Sjekk pris' }));

    expect(await screen.findByText('Fra kvitteringene, kjøpt 3. nov. – 28. des.')).toBeDefined();
    expect(screen.getByText(/Meny 45,90 kr.*Kiwi 46,00 kr \(28\. des\.\)/)).toBeDefined();
    expect(screen.getByText(/Kiwi 30,00 kr \(omtrent, 3\. nov\.\)/)).toBeDefined();
    expect(screen.queryByText(/Fant ingen pris/)).toBeNull();
  });

  it('names one date once', async () => {
    const store = {
      store: 'Kiwi',
      comparableOre: null,
      totalOre: 100,
      itemCount: 1,
      bought: { from: '2026-12-28', to: '2026-12-28' },
    };
    stubFetch('on', () => Response.json({ ...RESULT, stores: [...RESULT.stores, store] }));
    renderCheck();

    await userEvent.click(await screen.findByRole('button', { name: 'Sjekk pris' }));

    expect(await screen.findByText('Fra kvitteringene, kjøpt 28. des.')).toBeDefined();
  });
});

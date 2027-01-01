import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { products, receiptLines, receipts } from '../../src/server/db/schema.ts';
import { addDays } from '../../src/shared/dates.ts';
import type { PriceChange } from '../../src/shared/schemas.ts';
import { createTestApp } from '../helpers/createTestApp.ts';
import { loginCookie } from '../helpers/login.ts';

const NOW = '2026-09-07T12:00:00.000Z';
const TODAY = '2026-09-07';
const URL = '/api/stats/price-changes';

let app: FastifyInstance;
let cookie: string;

beforeEach(async () => {
  app = createTestApp({ now: () => new Date(NOW) });
  cookie = await loginCookie(app);
});

afterEach(async () => {
  await app.close();
});

type Purchase = {
  daysAgo: number;
  price: number | null;
  store?: string | null;
  quantity?: number;
  unit?: 'stk' | 'kg' | 'l' | null;
  kind?: 'item' | 'other';
  status?: 'done' | 'failed';
  text?: string;
};

function insertProduct(name: string, parentId: number | null = null): number {
  return app.db
    .insert(products)
    .values({ name, nameNormalized: name.toUpperCase(), parentId, createdAt: NOW, updatedAt: NOW })
    .returning()
    .get().id;
}

function buy(productId: number, purchases: Purchase[]): number[] {
  return purchases.map((purchase) => {
    const receipt = app.db
      .insert(receipts)
      .values({
        status: purchase.status ?? 'done',
        storeName: purchase.store === undefined ? 'KIWI Testgata' : purchase.store,
        purchasedAt: addDays(TODAY, -purchase.daysAgo),
        warningsJson: '[]',
        createdAt: NOW,
        updatedAt: NOW,
      })
      .returning()
      .get();
    app.db
      .insert(receiptLines)
      .values({
        receiptId: receipt.id,
        lineNo: 1,
        kind: purchase.kind ?? 'item',
        rawText: purchase.text ?? 'line',
        quantity: purchase.quantity ?? 1,
        unit: purchase.unit === undefined ? 'stk' : purchase.unit,
        unitPriceOre: purchase.price,
        totalOre: purchase.price ?? 0,
        productId,
        createdAt: NOW,
      })
      .run();
    return receipt.id;
  });
}

/** Six purchase dates, oldest first: three at `before`, three at `now`. */
function rise(before: number, now: number, extra: Partial<Purchase> = {}): Purchase[] {
  return [60, 50, 40, 30, 20, 10].map((daysAgo, index) => ({
    daysAgo,
    price: index < 3 ? before : now,
    ...extra,
  }));
}

async function priceChanges(): Promise<PriceChange[]> {
  const response = await app.inject({ method: 'GET', url: URL, headers: { cookie } });
  expect(response.statusCode).toBe(200);
  return response.json<PriceChange[]>();
}

describe('GET /api/stats/price-changes', () => {
  it('gives 401 without the auth cookie', async () => {
    const response = await app.inject({ method: 'GET', url: URL });

    expect(response.statusCode).toBe(401);
  });

  it('reports the rise per unit and the extra cost of the units bought the last year', async () => {
    const id = insertProduct('Testkaffe');
    buy(id, rise(1000, 1690, { quantity: 2 }));

    expect(await priceChanges()).toMatchObject([
      {
        productId: id,
        name: 'Testkaffe',
        unit: 'stk',
        chain: 'Kiwi',
        beforeOre: 1000,
        nowOre: 1690,
        percent: 69,
        extraPerYearOre: 690 * 12,
      },
    ]);
  });

  it('needs six purchase dates, not six lines', async () => {
    const id = insertProduct('Testkaffe');
    buy(id, rise(1000, 2000).slice(1));
    buy(id, [{ daysAgo: 10, price: 2000 }]);

    expect(await priceChanges()).toEqual([]);
  });

  it('needs a purchase in the last 90 days', async () => {
    const recent = insertProduct('Nylig');
    buy(
      recent,
      rise(1000, 2000).map((p) => ({ ...p, daysAgo: p.daysAgo + 80 })),
    );
    const lapsed = insertProduct('Gammel');
    buy(
      lapsed,
      rise(1000, 2000).map((p) => ({ ...p, daysAgo: p.daysAgo + 81 })),
    );

    expect((await priceChanges()).map((change) => change.name)).toEqual(['Nylig']);
  });

  it('does not call a change of store a price rise', async () => {
    const id = insertProduct('Testkaffe');
    buy(
      id,
      rise(1000, 2000).map((p, index) => ({
        ...p,
        store: index < 3 ? 'KIWI Testgata' : 'MENY Testgata',
      })),
    );

    expect(await priceChanges()).toEqual([]);
  });

  it('compares within the chain with most purchases that has enough of them', async () => {
    const id = insertProduct('Testkaffe');
    buy(id, rise(1000, 1500, { store: 'Rema 1000 Testgata' }));
    buy(id, [
      { daysAgo: 55, price: 2000, store: 'Kiwi Testgata' },
      { daysAgo: 45, price: 2000, store: 'KIWI 123' },
      { daysAgo: 35, price: 2000, store: 'kiwi testveien' },
      { daysAgo: 25, price: 2600, store: 'KIWI Testgata' },
      { daysAgo: 15, price: 2600, store: 'KIWI Testgata' },
      { daysAgo: 5, price: 2600, store: 'KIWI Testgata' },
      { daysAgo: 4, price: 2600, store: 'KIWI Testgata' },
    ]);
    // The most purchases of all, but all at one end of the history.
    buy(
      id,
      [9, 8, 7, 6, 3].map((daysAgo) => ({ daysAgo, price: 9000, store: null })),
    );

    expect(await priceChanges()).toMatchObject([{ chain: 'Kiwi', beforeOre: 2000, nowOre: 2600 }]);
  });

  it('does not compare one package size with another', async () => {
    const id = insertProduct('Testpostei');
    buy(
      id,
      rise(1000, 2000).map((p, index) => ({
        ...p,
        text: index < 3 ? 'Testpostei 100g' : 'Testpostei 200g',
      })),
    );

    expect(await priceChanges()).toEqual([]);
  });

  it.each([
    ['Testcola 0,33L', 'Testcola 6PK 0,33L'],
    ['Testcola 6PK 0,33L', 'Testcola 0,33L 24PK'],
    ['Testpostei 250GR', 'Testpostei 500GR'],
    ['Testpostei 250 gram', 'Testpostei 500 gram'],
    ['Testyoghurt 125GX4', 'Testyoghurt 125GX8'],
    ['Testsaft 1LTR', 'Testsaft 2LTR'],
  ])('keeps %s apart from %s', async (small, large) => {
    const id = insertProduct('Testvare');
    buy(
      id,
      rise(1000, 2000).map((p, index) => ({ ...p, text: index < 3 ? small : large })),
    );

    expect(await priceChanges()).toEqual([]);
  });

  it('reads a multiplier on either side, and a pack count, as the same package', async () => {
    const id = insertProduct('Testyoghurt');
    const spellings = [
      '4x125g',
      '125GX4',
      '4PK 125GR',
      '125 g x 4',
      '4-pack 125 gram',
      '4 X 125 G',
    ];
    buy(
      id,
      rise(2000, 3000).map((p, index) => ({ ...p, text: `Testyoghurt ${spellings[index]}` })),
    );

    expect(await priceChanges()).toMatchObject([{ beforeOre: 2000, nowOre: 3000 }]);
  });

  it('compares the package size bought last, however the receipt spells it', async () => {
    const id = insertProduct('Testjuice');
    const spellings = ['1l', '1 L', '10dl', '1000 ml', '1,0L', '1.0 l'];
    buy(
      id,
      rise(2000, 3000).map((p, index) => ({ ...p, text: `Testjuice ${spellings[index]}` })),
    );
    buy(id, [{ daysAgo: 45, price: 9000, text: 'Testjuice 4x1l' }]);

    expect(await priceChanges()).toMatchObject([{ beforeOre: 2000, nowOre: 3000 }]);
  });

  it('does not call it a rise when the first dates already had the price', async () => {
    const id = insertProduct('Testdruer');
    buy(
      id,
      [3990, 3490, 3490, 2890, 3990, 3990].map((price, index) => ({
        daysAgo: 60 - index * 10,
        price,
      })),
    );

    expect(await priceChanges()).toEqual([]);
  });

  it('does not fall back to a smaller chain when the main one moves back and forth', async () => {
    const id = insertProduct('Testdruer');
    buy(id, [
      ...rise(3000, 3000),
      { daysAgo: 5, price: 3000 },
      ...rise(2000, 2600, { store: 'Meny Testgata' }),
    ]);

    expect(await priceChanges()).toEqual([]);
  });

  it('treats each Coop banner as its own chain', async () => {
    const id = insertProduct('Testkaffe');
    const banners = ['Extra', 'Mega', 'Obs', 'Prix', 'Marked'];
    buy(
      id,
      rise(1000, 2000).map((p, index) => ({
        ...p,
        store: `Coop ${index < 3 ? banners[0] : banners[(index % 4) + 1]} Testgata`,
      })),
    );

    expect(await priceChanges()).toEqual([]);
  });

  it('names the Coop banner it compared within', async () => {
    buy(insertProduct('Testkaffe'), rise(1000, 2000, { store: 'COOP PRIX TESTGATA' }));

    expect(await priceChanges()).toMatchObject([{ chain: 'Coop Prix' }]);
  });

  it('does not list a price that went up and came back down', async () => {
    const id = insertProduct('Testkaffe');
    const purchases = rise(1000, 2000);
    purchases[5] = { ...(purchases[5] as Purchase), price: 1199 };
    buy(id, purchases);

    expect(await priceChanges()).toEqual([]);
  });

  it('lets no single campaign price decide', async () => {
    const id = insertProduct('Testkaffe');
    buy(id, [
      { daysAgo: 60, price: 500 },
      { daysAgo: 50, price: 2000 },
      { daysAgo: 40, price: 2000 },
      { daysAgo: 30, price: 2000 },
      { daysAgo: 20, price: 2000 },
      { daysAgo: 10, price: 3000 },
    ]);

    expect(await priceChanges()).toEqual([]);
  });

  it('takes now from the last three dates within 12 months', async () => {
    const stale = insertProduct('Gammel pris');
    buy(stale, [
      { daysAgo: 600, price: 1000 },
      { daysAgo: 500, price: 1000 },
      { daysAgo: 450, price: 1000 },
      { daysAgo: 400, price: 2000 },
      { daysAgo: 20, price: 2000 },
      { daysAgo: 10, price: 2000 },
    ]);

    expect(await priceChanges()).toEqual([]);
  });

  it('shows a rise of exactly 10 % and 2 kr, and nothing below either', async () => {
    buy(insertProduct('Begge'), rise(2000, 2200));
    buy(insertProduct('Under to kroner'), rise(1000, 1199));
    buy(insertProduct('Under ti prosent'), rise(3000, 3299));

    expect((await priceChanges()).map((change) => change.name)).toEqual(['Begge']);
  });

  it.each<[string, Partial<Purchase>]>([
    ['future-dated', { daysAgo: -1 }],
    ['on a receipt that is not done', { status: 'failed' }],
    ['not an item', { kind: 'other' }],
    ['without a unit price', { price: null }],
    ['with a zero unit price', { price: 0 }],
  ])('ignores a line that is %s', async (_label, override) => {
    const id = insertProduct('Testkaffe');
    const purchases = rise(1000, 2000);
    purchases[5] = { ...(purchases[5] as Purchase), ...override };
    buy(id, purchases);

    expect(await priceChanges()).toEqual([]);
  });

  it('names the purchases each price is the median of, oldest first', async () => {
    const id = insertProduct('Testkaffe');
    const [a, b, c] = buy(id, [
      { daysAgo: 60, price: 900 },
      { daysAgo: 50, price: 1000 },
      { daysAgo: 40, price: 1100 },
    ]);
    // Between the two ends, and in another chain: neither decides a price.
    buy(id, [
      { daysAgo: 35, price: 1500 },
      { daysAgo: 15, price: 5000, store: 'REMA Testgata' },
    ]);
    const [d, e, f] = buy(id, rise(0, 2000).slice(3));

    const [change] = await priceChanges();

    expect(change?.beforePurchases).toEqual([
      { receiptId: a, date: addDays(TODAY, -60), priceOre: 900 },
      { receiptId: b, date: addDays(TODAY, -50), priceOre: 1000 },
      { receiptId: c, date: addDays(TODAY, -40), priceOre: 1100 },
    ]);
    expect(change?.nowPurchases).toEqual([
      { receiptId: d, date: addDays(TODAY, -30), priceOre: 2000 },
      { receiptId: e, date: addDays(TODAY, -20), priceOre: 2000 },
      { receiptId: f, date: addDays(TODAY, -10), priceOre: 2000 },
    ]);
  });

  it('names every receipt of a date, and a receipt once per price', async () => {
    const id = insertProduct('Testkaffe');
    buy(id, rise(1000, 2000));
    const [second] = buy(id, [{ daysAgo: 10, price: 2000 }]);
    app.db
      .insert(receiptLines)
      .values({
        receiptId: second as number,
        lineNo: 2,
        kind: 'item',
        rawText: 'line',
        quantity: 1,
        unit: 'stk',
        unitPriceOre: 2000,
        totalOre: 2000,
        productId: id,
        createdAt: NOW,
      })
      .run();

    const [change] = await priceChanges();

    expect(change?.nowPurchases).toHaveLength(4);
    expect(change?.nowPurchases.filter((p) => p.receiptId === second)).toHaveLength(1);
  });

  it('keeps units apart and counts a missing unit as stk', async () => {
    const mixed = insertProduct('Blandet');
    buy(mixed, rise(1000, 2000).slice(0, 3));
    buy(mixed, rise(1000, 2000, { unit: 'kg' }).slice(3));
    const unitless = insertProduct('Uten enhet');
    const purchases = rise(1000, 2000);
    purchases[0] = { ...(purchases[0] as Purchase), unit: null };
    buy(unitless, purchases);

    expect(await priceChanges()).toMatchObject([{ name: 'Uten enhet', unit: 'stk' }]);
  });

  it('looks at each variant of a group on its own', async () => {
    const group = insertProduct('Kaffe');
    buy(insertProduct('Kaffe liten', group), rise(1000, 1000).slice(0, 3));
    const large = insertProduct('Kaffe stor', group);
    buy(large, rise(3000, 3000).slice(3));

    expect(await priceChanges()).toEqual([]);
  });

  it('sorts by extra cost over a year of units and gives at most ten', async () => {
    for (let quantity = 1; quantity <= 11; quantity += 1) {
      buy(insertProduct(`Vare ${quantity}`), rise(1000, 2000, { quantity }));
    }
    // Bought long ago: part of the history, not of the year's units.
    const old = insertProduct('Gammelt volum');
    buy(old, rise(1000, 2000));
    buy(old, [{ daysAgo: 400, price: 1000, quantity: 100 }]);

    const changes = await priceChanges();

    expect(changes).toHaveLength(10);
    expect(changes[0]).toMatchObject({ name: 'Vare 11', extraPerYearOre: 66000 });
    expect(changes.map((change) => change.name)).not.toContain('Gammelt volum');
  });
});

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  products,
  receiptLines,
  receipts,
  shoppingListItems,
  shoppingLists,
} from '../../src/server/db/schema.ts';
import { parseQuantity } from '../../src/server/domain/priceCheck.ts';
import type { PriceCheck } from '../../src/shared/priceCheck.ts';
import { createLogCapture, createTestApp } from '../helpers/createTestApp.ts';
import { loginCookie } from '../helpers/login.ts';

type Hit = { ean: string; navn: string; vekt: boolean };
type Price = number | null | 'feil';

const STAMP = '2026-09-01T10:00:00.000Z';
const TODAY = '2027-01-01';

let searches: Record<string, Hit[]> = {};
let catalogue: Record<
  string,
  { navn: string; vekt: boolean; priser: Partial<Record<string, Price>> }
> = {};
let requests: string[] = [];
let broken = false;
let server: Server;
let serviceUrl: string;
let app: FastifyInstance | undefined;

beforeEach(async () => {
  searches = {};
  catalogue = {};
  requests = [];
  broken = false;
  server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://x');
    requests.push(`${url.pathname}?${url.searchParams.get('q') ?? url.searchParams.get('v')}`);
    let body: unknown;
    if (url.pathname === '/sok') {
      body = searches[url.searchParams.get('q') ?? ''] ?? [];
    } else {
      body = (url.searchParams.get('v') ?? '').split(',').map((ean) => {
        const product = catalogue[ean];
        if (!product) {
          return { ean, feil: true };
        }
        const priser = Object.fromEntries(
          ['Oda', 'Kiwi', 'Meny', 'Spar', 'Joker'].map((store) => {
            const price = product.priser[store] ?? null;
            return [
              store,
              price === 'feil'
                ? { feil: true }
                : price === null
                  ? null
                  : { pris: price, tilbud: false, navn: product.navn },
            ];
          }),
        );
        return { ean, navn: product.navn, vekt: product.vekt, priser };
      });
    }
    response.writeHead(broken ? 502 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(broken ? { feil: true } : body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  serviceUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  server.close();
});

function start(url: string | null = serviceUrl, logStream?: ReturnType<typeof createLogCapture>) {
  app = createTestApp({
    now: () => new Date(`${TODAY}T12:00:00Z`),
    env: {
      PRICE_API_URL: url ?? '',
      ...(logStream ? { LOG_LEVEL: 'info' } : {}),
    },
    ...(logStream ? { logStream } : {}),
  });
  return app;
}

function addProduct(instance: FastifyInstance, name: string, parentId?: number): number {
  return instance.db
    .insert(products)
    .values({
      name,
      nameNormalized: name.toUpperCase(),
      parentId: parentId ?? null,
      createdAt: STAMP,
      updatedAt: STAMP,
    })
    .returning({ id: products.id })
    .get().id;
}

function buy(instance: FastifyInstance, productId: number, rawText: string, date = '2026-09-01') {
  const receiptId = instance.db
    .insert(receipts)
    .values({ status: 'done', purchasedAt: date, createdAt: STAMP, updatedAt: STAMP })
    .returning({ id: receipts.id })
    .get().id;
  instance.db
    .insert(receiptLines)
    .values({
      receiptId,
      lineNo: 1,
      kind: 'item',
      rawText,
      totalOre: 1000,
      productId,
      createdAt: STAMP,
    })
    .run();
}

type Item = { name: string; productId?: number; quantityText?: string; checked?: boolean };

function addList(instance: FastifyInstance, items: Item[]): number {
  const listId = instance.db
    .insert(shoppingLists)
    .values({ weekStart: '2026-08-31', status: 'open', createdAt: STAMP })
    .returning({ id: shoppingLists.id })
    .get().id;
  items.forEach((item, index) => {
    instance.db
      .insert(shoppingListItems)
      .values({
        listId,
        name: item.name,
        productId: item.productId ?? null,
        quantityText: item.quantityText ?? null,
        source: 'manual',
        checked: item.checked ? 1 : 0,
        position: index + 1,
        createdAt: STAMP,
      })
      .run();
  });
  return listId;
}

async function get(instance: FastifyInstance, listId: number) {
  return instance.inject({
    method: 'GET',
    url: `/api/shopping-lists/${listId}/prices`,
    headers: { cookie: await loginCookie(instance) },
  });
}

function sell(
  query: string,
  ean: string,
  navn: string,
  priser: Partial<Record<string, Price>>,
  vekt = false,
) {
  searches[query] = [...(searches[query] ?? []), { ean, navn, vekt }];
  catalogue[ean] = { navn, vekt, priser };
}

describe('parseQuantity', () => {
  it.each([
    [null, 1],
    ['2', 2],
    ['3 stk', 3],
    ['2 pakker', 2],
    ['500 g', 1],
    ['6-pk', 1],
    ['6 pk', 1],
    ['4x125 g', 1],
  ])('reads %s as %i', (text, expected) => {
    expect(parseQuantity(text)).toBe(expected);
  });
});

describe('GET /api/shopping-lists/:id/prices', () => {
  it('returns 401 without the cookie', async () => {
    const response = await start().inject({ method: 'GET', url: '/api/shopping-lists/1/prices' });
    expect(response.statusCode).toBe(401);
  });

  it('takes the hit named like the most often bought receipt text, not the top hit', async () => {
    const instance = start();
    const milk = addProduct(instance, 'Lettmelk');
    buy(instance, milk, 'Lettmelk 1l Q', '2026-09-08');
    buy(instance, milk, 'LETTMELK 1L TINE', '2026-08-01');
    buy(instance, milk, 'Lettmelk 1l Tine', '2026-08-08');
    sell('LETTMELK 1L TINE', '1', 'Lettmelk Annen', { Meny: 99 });
    sell('LETTMELK 1L TINE', '2', 'Lettmelk 1l Tine', { Meny: 20 });
    sell('Lettmelk 1l Tine', '2', 'Lettmelk 1l Tine', { Meny: 20 });

    const response = await get(
      instance,
      addList(instance, [{ name: 'Lettmelk', productId: milk }]),
    );

    const body = response.json<PriceCheck>();
    expect(body.items[0]?.match).toMatchObject({ name: 'Lettmelk 1l Tine', approximate: false });
    expect(requests).not.toContain('/sok?Lettmelk 1l Q');
  });

  it('tries a rarer receipt text before the item name, marked approximate', async () => {
    const instance = start();
    const sausages = addProduct(instance, 'Pølser');
    buy(instance, sausages, 'Grillpølser 600g', '2026-08-01');
    buy(instance, sausages, 'Grillpølser 600g', '2026-08-08');
    buy(instance, sausages, 'Wienerpølser 520g', '2026-08-15');
    sell('Wienerpølser 520g', '1', 'Wienerpølser 520g', { Meny: 80 });
    sell('Pølser', '2', 'Veganpølser 240g', { Meny: 55 });

    const response = await get(
      instance,
      addList(instance, [{ name: 'Pølser', productId: sausages }]),
    );

    expect(response.json<PriceCheck>().items[0]?.match).toMatchObject({
      name: 'Wienerpølser 520g',
      approximate: true,
    });
  });

  it('counts a group across its variants', async () => {
    const instance = start();
    const group = addProduct(instance, 'Skyr');
    const variant = addProduct(instance, 'Skyr vanilje', group);
    buy(instance, variant, 'Skyr Vanilje 160g');
    sell('Skyr Vanilje 160g', '3', 'Skyr Vanilje 160g', { Spar: 15 });

    const response = await get(instance, addList(instance, [{ name: 'Skyr', productId: group }]));

    expect(response.json<PriceCheck>().items[0]?.match).toMatchObject({
      name: 'Skyr Vanilje 160g',
      approximate: false,
    });
  });

  it('falls back to the top hit for the item name, marked approximate', async () => {
    const instance = start();
    const coffee = addProduct(instance, 'Kaffe');
    buy(instance, coffee, 'EVERGOOD FILTERM');
    sell('Kaffe', '4', 'Kaffe Filtermalt 250g', { Meny: 60 });
    sell('Brus', '5', 'Brus 1,5l', { Meny: 30 });

    const response = await get(
      instance,
      addList(instance, [
        { name: 'Kaffe', productId: coffee },
        { name: 'Brus' },
        { name: 'Bursdagskake' },
        { name: 'Kjøpt allerede', checked: true },
      ]),
    );

    const body = response.json<PriceCheck>();
    expect(body.itemCount).toBe(3);
    expect(body.items.map((item) => item.match?.approximate ?? null)).toEqual([true, true, null]);
    expect(requests).toContain('/sok?EVERGOOD FILTERM');
  });

  it('multiplies by the quantity and sums only what every shown store has', async () => {
    const instance = start();
    sell('Egg', '6', 'Egg 12pk', { Oda: 40, Meny: 45.9, Spar: 44, Kiwi: 1 });
    sell('Ost', '7', 'Ost 500g', { Meny: 100, Spar: 'feil' });
    sell('Bananer', '8', 'Bananer pr kg', { Oda: 24.9, Meny: 29.9 }, true);
    sell('Mel', '9', 'Mel 500g', { Oda: 10, Meny: 12, Spar: 11 });

    const response = await get(
      instance,
      addList(instance, [
        { name: 'Egg', quantityText: '2 stk' },
        { name: 'Ost' },
        { name: 'Bananer', quantityText: '6 stk' },
        { name: 'Mel', quantityText: '500 g' },
      ]),
    );

    const body = response.json<PriceCheck>();
    // Egg twice and one bag of flour; cheese is only at Meny and bananas are sold by weight.
    expect(body.comparableCount).toBe(2);
    expect(body.stores).toEqual([
      { store: 'Oda', comparableOre: 9000, totalOre: 9000, itemCount: 2 },
      { store: 'Spar', comparableOre: 9900, totalOre: 9900, itemCount: 2 },
      { store: 'Meny', comparableOre: 10380, totalOre: 20380, itemCount: 3 },
    ]);
    expect(body.items[2]?.match).toMatchObject({
      byWeight: true,
      prices: { Oda: 2490, Meny: 2990, Spar: null, Joker: null },
    });
    expect(body.incomplete).toBe(true);
  });

  it('leaves a store with few of the items out of the comparison', async () => {
    const instance = start();
    sell('Egg', '6', 'Egg 12pk', { Oda: 40, Meny: 45, Spar: 44 });
    sell('Ost', '7', 'Ost 500g', { Meny: 100, Spar: 90 });
    sell('Mel', '9', 'Mel 500g', { Meny: 12, Spar: 11 });

    const response = await get(
      instance,
      addList(instance, [{ name: 'Egg' }, { name: 'Ost' }, { name: 'Mel' }]),
    );

    const body = response.json<PriceCheck>();
    expect(body.comparableCount).toBe(3);
    expect(body.stores).toEqual([
      { store: 'Spar', comparableOre: 14500, totalOre: 14500, itemCount: 3 },
      { store: 'Meny', comparableOre: 15700, totalOre: 15700, itemCount: 3 },
      { store: 'Oda', comparableOre: null, totalOre: 4000, itemCount: 1 },
    ]);
  });

  it('caches searches between calls', async () => {
    const instance = start();
    sell('Egg', '6', 'Egg 12pk', { Meny: 45 });
    const listId = addList(instance, [{ name: 'Egg' }]);

    await get(instance, listId);
    await get(instance, listId);

    expect(requests.filter((request) => request.startsWith('/sok'))).toHaveLength(1);
  });

  it('asks for the prices in batches the service accepts', async () => {
    const instance = start();
    const items = Array.from({ length: 61 }, (_, index) => {
      sell(`Vare ${index}`, String(100 + index), `Vare ${index}`, { Meny: 1 });
      return { name: `Vare ${index}` };
    });

    const response = await get(instance, addList(instance, items));

    expect(response.json<PriceCheck>().comparableCount).toBe(61);
    expect(requests.filter((request) => request.startsWith('/kurv'))).toHaveLength(2);
  });

  it('answers 502 in Norwegian and logs the cause when the service fails', async () => {
    const log = createLogCapture();
    const instance = start(serviceUrl, log);
    broken = true;

    const response = await get(instance, addList(instance, [{ name: 'Egg' }]));

    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({
      error: { message: 'Fikk ikke hentet priser, prøv igjen senere' },
    });
    expect(log.lines().find((line) => line['level'] === 50)).toHaveProperty('err');
  });

  it('answers 502 when nothing listens at the address', async () => {
    const instance = start('http://127.0.0.1:1');

    const response = await get(instance, addList(instance, [{ name: 'Egg' }]));

    expect(response.statusCode).toBe(502);
  });

  it('answers 404 for a list that does not exist', async () => {
    const response = await get(start(), 999);
    expect(response.statusCode).toBe(404);
  });

  it('is off without PRICE_API_URL, and health says so', async () => {
    const instance = start(null);

    const response = await get(instance, addList(instance, [{ name: 'Egg' }]));
    const health = await instance.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(404);
    expect(health.json()).toMatchObject({ priceCheck: 'off' });
    expect(requests).toEqual([]);
  });

  it('is reported on by health with PRICE_API_URL', async () => {
    const health = await start().inject({ method: 'GET', url: '/api/health' });
    expect(health.json()).toMatchObject({ priceCheck: 'on' });
  });
});

type Purchase = {
  store?: string | null;
  date?: string;
  price?: number | null;
  unit?: 'stk' | 'kg' | 'l' | null;
  quantity?: number;
  status?: 'done' | 'failed';
  kind?: 'item' | 'other';
};

function shop(instance: FastifyInstance, productId: number, purchase: Purchase = {}) {
  const {
    store = 'KIWI 123 Testgata',
    date = '2026-12-28',
    price = 2000,
    unit = 'stk',
    quantity = 1,
    status = 'done',
    kind = 'item',
  } = purchase;
  const receiptId = instance.db
    .insert(receipts)
    .values({ status, storeName: store, purchasedAt: date, createdAt: STAMP, updatedAt: STAMP })
    .returning({ id: receipts.id })
    .get().id;
  instance.db
    .insert(receiptLines)
    .values({
      receiptId,
      lineNo: 1,
      kind,
      rawText: `VARE ${productId}`,
      unit,
      quantity,
      unitPriceOre: price,
      totalOre: price ?? 0,
      productId,
      createdAt: STAMP,
    })
    .run();
  return receiptId;
}

async function check(instance: FastifyInstance, items: Item[]) {
  return (await get(instance, addList(instance, items))).json<PriceCheck>();
}

const kiwiRow = (body: PriceCheck) => body.stores.find((store) => store.store === 'Kiwi');

describe('Kiwi prices from the receipts', () => {
  it('adds a store row with the quantity counted and the span of purchase dates', async () => {
    const instance = start();
    const egg = addProduct(instance, 'Egg');
    const flour = addProduct(instance, 'Mel');
    shop(instance, egg, { date: '2026-11-03', price: 3000 });
    shop(instance, flour, { date: '2026-12-28', price: 1500 });
    sell('Egg', '6', 'Egg 12pk', { Meny: 45 });
    sell('Mel', '9', 'Mel 500g', { Meny: 12 });

    const body = await check(instance, [
      { name: 'Egg', productId: egg, quantityText: '2 stk' },
      { name: 'Mel', productId: flour },
    ]);

    expect(body.stores).toEqual(
      [
        { store: 'Meny', comparableOre: 10200, totalOre: 10200, itemCount: 2 },
        {
          store: 'Kiwi',
          comparableOre: 7500,
          totalOre: 7500,
          itemCount: 2,
          bought: { from: '2026-11-03', to: '2026-12-28' },
        },
      ].sort((a, b) => a.comparableOre - b.comparableOre),
    );
    expect(body.items[0]?.receiptPrices).toEqual([
      { store: 'Kiwi', ore: 3000, date: '2026-11-03', approximate: false },
    ]);
  });

  it('takes the shelf price of the latest purchase, not a discount beside it', async () => {
    const instance = start();
    const egg = addProduct(instance, 'Egg');
    shop(instance, egg, { date: '2026-12-01', price: 3000 });
    const receiptId = shop(instance, egg, { date: '2026-12-20', price: 3500 });
    instance.db
      .insert(receiptLines)
      .values({
        receiptId,
        lineNo: 2,
        kind: 'discount',
        rawText: 'RABATT',
        totalOre: -500,
        createdAt: STAMP,
      })
      .run();

    const body = await check(instance, [{ name: 'Egg', productId: egg }]);

    expect(body.items[0]?.receiptPrices?.[0]).toMatchObject({ ore: 3500, date: '2026-12-20' });
  });

  it.each([
    ['KIWI 505 Testgata', true],
    ['kiwi', true],
    ['Kiwi-Testgata', true],
    ['Kiwiland', false],
    ['Testbutikk Kiwi', false],
    [null, false],
  ])('counts the store %s: %s', async (store, counted) => {
    const instance = start();
    const egg = addProduct(instance, 'Egg');
    shop(instance, egg, { store });

    const body = await check(instance, [{ name: 'Egg', productId: egg }]);

    expect(kiwiRow(body) !== undefined).toBe(counted);
  });

  it.each([
    ['bought 120 days ago', { date: '2026-09-03' }, true],
    ['bought 121 days ago', { date: '2026-09-02' }, false],
    ['bought today', { date: TODAY }, true],
    ['dated in the future', { date: '2027-01-02' }, false],
    ['sold per kg', { unit: 'kg' }, false],
    ['without a unit', { unit: null }, true],
    ['sold per litre', { unit: 'l' }, false],
    ['with a weight and no unit', { unit: null, quantity: 1.135 }, false],
    ['with a fraction of a piece', { quantity: 0.5 }, false],
    ['with several pieces', { quantity: 3 }, true],
    ['without a unit price', { price: null }, false],
    ['with a zero unit price', { price: 0 }, false],
    ['on a receipt that is not done', { status: 'failed' }, false],
    ['on a line that is not an item', { kind: 'other' }, false],
  ] as [string, Purchase, boolean][])('handles a line %s', async (_, purchase, counted) => {
    const instance = start();
    const egg = addProduct(instance, 'Egg');
    shop(instance, egg, purchase);

    const body = await check(instance, [{ name: 'Egg', productId: egg }]);

    expect(body.items[0]?.receiptPrices !== undefined).toBe(counted);
    expect(kiwiRow(body) !== undefined).toBe(counted);
  });

  it('prefers the variant the household buys most often, and marks it approximate', async () => {
    const instance = start();
    const group = addProduct(instance, 'Skyr');
    const often = addProduct(instance, 'Skyr vanilje', group);
    const rare = addProduct(instance, 'Skyr naturell', group);
    shop(instance, often, { date: '2026-12-01', price: 1500 });
    shop(instance, often, { date: '2026-08-01', store: 'Testbutikk' });
    shop(instance, rare, { date: '2026-12-28', price: 1700 });

    const body = await check(instance, [{ name: 'Skyr', productId: group }]);

    expect(body.items[0]?.receiptPrices).toEqual([
      { store: 'Kiwi', ore: 1500, date: '2026-12-01', approximate: true },
    ]);
  });

  it('takes the most recent of two variants bought as often', async () => {
    const instance = start();
    const group = addProduct(instance, 'Skyr');
    const older = addProduct(instance, 'Skyr vanilje', group);
    const newer = addProduct(instance, 'Skyr naturell', group);
    shop(instance, older, { date: '2026-12-01', price: 1500 });
    shop(instance, newer, { date: '2026-12-28', price: 1700 });

    const body = await check(instance, [{ name: 'Skyr', productId: group }]);

    expect(body.items[0]?.receiptPrices?.[0]).toMatchObject({ ore: 1700, approximate: true });
  });

  it.each([
    ['its own price', '2026-12-01', { ore: 1500, approximate: false }],
    ['the sibling, its own purchase being too old', '2026-08-01', { ore: 1700, approximate: true }],
  ])('gives a variant item %s', async (_, ownDate, expected) => {
    const instance = start();
    const group = addProduct(instance, 'Skyr');
    const own = addProduct(instance, 'Skyr vanilje', group);
    const sibling = addProduct(instance, 'Skyr naturell', group);
    shop(instance, own, { date: ownDate, price: 1500 });
    shop(instance, sibling, { date: '2026-12-20', price: 1700 });
    shop(instance, sibling, { date: '2026-12-28', price: 1700 });

    const body = await check(instance, [{ name: 'Skyr vanilje', productId: own }]);

    expect(body.items[0]?.receiptPrices?.[0]).toMatchObject(expected);
  });

  it('is not approximate for the variant the price service was asked for', async () => {
    const instance = start();
    const group = addProduct(instance, 'Skyr');
    const variant = addProduct(instance, 'Skyr vanilje', group);
    shop(instance, variant);
    sell(`VARE ${variant}`, '3', `Vare ${variant}`, { Spar: 15 });

    const body = await check(instance, [{ name: 'Skyr', productId: group }]);

    expect(body.items[0]?.receiptPrices?.[0]).toMatchObject({ approximate: false });
  });

  it('leaves a suppressed variant out of its group', async () => {
    const instance = start();
    const group = addProduct(instance, 'Skyr');
    const variant = addProduct(instance, 'Skyr vanilje', group);
    instance.db.update(products).set({ suppressed: 1 }).where(eq(products.id, variant)).run();
    shop(instance, variant);

    const body = await check(instance, [{ name: 'Skyr', productId: group }]);

    expect(kiwiRow(body)).toBeUndefined();
  });

  it('leaves goods sold by weight out', async () => {
    const instance = start();
    const bananas = addProduct(instance, 'Bananer');
    shop(instance, bananas);
    sell('Bananer', '8', 'Bananer pr kg', { Oda: 24.9 }, true);

    const body = await check(instance, [{ name: 'Bananer', productId: bananas }]);

    expect(body.items[0]?.receiptPrices).toBeUndefined();
    expect(kiwiRow(body)).toBeUndefined();
  });

  it('is compared by the same rule as the other stores', async () => {
    const instance = start();
    const egg = addProduct(instance, 'Egg');
    shop(instance, egg, { price: 100 });
    sell('Egg', '6', 'Egg 12pk', { Meny: 45 });
    sell('Ost', '7', 'Ost 500g', { Meny: 100 });
    sell('Mel', '9', 'Mel 500g', { Meny: 12 });

    const body = await check(instance, [
      { name: 'Egg', productId: egg },
      { name: 'Ost' },
      { name: 'Mel' },
    ]);

    expect(body.comparableCount).toBe(3);
    expect(body.stores.map((store) => [store.store, store.comparableOre])).toEqual([
      ['Meny', 15700],
      ['Kiwi', null],
    ]);
  });

  it('says nothing about Kiwi without such prices', async () => {
    const instance = start();
    sell('Egg', '6', 'Egg 12pk', { Meny: 45 });

    const response = await get(instance, addList(instance, [{ name: 'Egg' }]));

    expect(response.body).not.toMatch(/Kiwi|receiptPrices|bought/);
  });
});

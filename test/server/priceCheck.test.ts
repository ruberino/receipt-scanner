import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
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

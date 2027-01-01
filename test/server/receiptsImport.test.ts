import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import {
  receiptImages,
  receiptLines,
  receipts,
  shoppingLists,
} from '../../src/server/db/schema.ts';
import { FakeLlmClient, type ScriptedResult } from '../../src/server/llm/FakeLlmClient.ts';
import { createTestApp } from '../helpers/createTestApp.ts';
import { loginCookie } from '../helpers/login.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-10-14T10:00:00.000Z');

function matchAnswer(text = 'TESTMELK 1L', newProductName = 'Testmelk 1 l') {
  return {
    text: JSON.stringify({
      matches: [{ text, existingProduct: null, newProductName, category: 'Meieri' }],
    }),
    finishReason: 'stop',
    model: 'fake-model',
    usage: { promptTokens: 1, completionTokens: 1 },
    durationMs: 1,
  };
}

function importBody(overrides: Record<string, unknown> = {}) {
  return {
    source: 'test-store',
    ref: 'order-1',
    storeName: 'Testbutikken Sentrum',
    purchasedAt: '2026-10-10',
    total: 39.8,
    lines: [
      {
        text: 'TESTMELK 1L',
        kind: 'item',
        quantity: 2,
        unit: 'stk',
        unitPrice: 19.9,
        totalPrice: 39.8,
      },
    ],
    ...overrides,
  };
}

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(script: ScriptedResult[] = [matchAnswer()], env?: Record<string, string>) {
  const llm = new FakeLlmClient(script);
  app = createTestApp({ llmClient: llm, now: () => NOW, ...(env ? { env } : {}) });
  const cookie = await loginCookie(app);
  const post = (payload: object) =>
    app!.inject({ method: 'POST', url: '/api/receipts/import', payload, headers: { cookie } });
  const detail = async (id: number) =>
    (await app!.inject({ method: 'GET', url: `/api/receipts/${id}`, headers: { cookie } })).json();
  return { app, llm, cookie, post, detail };
}

function receiptCount(target: FastifyInstance): number {
  return target.db.select().from(receipts).all().length;
}

function insertReceipt(
  target: FastifyInstance,
  overrides: Partial<typeof receipts.$inferInsert> = {},
): number {
  return target.db
    .insert(receipts)
    .values({
      status: 'done',
      storeName: 'TESTBUTIKKEN Nord',
      purchasedAt: '2026-10-10',
      totalOre: 3980,
      model: 'fake-model',
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      ...overrides,
    })
    .returning()
    .get().id;
}

async function jpegBase64(): Promise<string> {
  const bytes = await readFile(path.resolve(here, '..', 'fixtures', 'images', 'receipt-small.jpg'));
  return bytes.toString('base64');
}

describe('POST /api/receipts/import', () => {
  it('answers 401 without the cookie', async () => {
    const { app } = await start([]);

    const response = await app.inject({
      method: 'POST',
      url: '/api/receipts/import',
      payload: importBody(),
    });

    expect(response.statusCode).toBe(401);
    expect(receiptCount(app)).toBe(0);
  });

  it('stores a done, reviewed receipt in the format of the earlier imports', async () => {
    const { app, llm, post, detail } = await start();

    const response = await post(importBody());

    expect(response.statusCode).toBe(201);
    const { id } = response.json();
    const row = app.db.select().from(receipts).where(eq(receipts.id, id)).get()!;
    expect(row.status).toBe('done');
    expect(row.model).toBe('import-test-store');
    expect(JSON.parse(row.rawResponse!)).toEqual({ kilde: 'test-store', ref: 'order-1' });
    const { storeName, purchasedAt, total, lines } = importBody();
    expect(JSON.parse(row.extractionJson!)).toEqual({ storeName, purchasedAt, total, lines });
    expect(row.reviewedAt).not.toBeNull();

    const body = await detail(id);
    expect(body).toMatchObject({
      storeName: 'Testbutikken Sentrum',
      purchasedAt: '2026-10-10',
      totalOre: 3980,
      warnings: [],
      hasImage: false,
    });
    expect(body.lines).toMatchObject([
      {
        lineNo: 1,
        kind: 'item',
        rawText: 'TESTMELK 1L',
        quantity: 2,
        unit: 'stk',
        unitPriceOre: 1990,
        totalOre: 3980,
        matchSource: 'llm',
        product: { name: 'Testmelk 1 l' },
      },
    ]);
    expect(llm.requests.map((request) => request.purpose)).toEqual(['match']);
  });

  it.each([
    ['without an image', async () => ({})],
    ['with an image', async () => ({ imageBase64: await jpegBase64() })],
  ])('refuses to read an imported receipt %s again', async (_name, image) => {
    const { app, llm, cookie, post, detail } = await start();
    const { id } = (await post(importBody(await image()))).json();

    const response = await app.inject({
      method: 'POST',
      url: `/api/receipts/${id}/scan`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.message).toBe('En importert kvittering kan ikke leses på nytt');
    expect((await detail(id)).imported).toBe(true);
    expect(llm.requests).toHaveLength(1);
  });

  it('refuses the same for a row imported with SQL', async () => {
    const { app, cookie, detail } = await start([]);
    const id = insertReceipt(app, {
      model: 'import-test-store',
      rawResponse: '{"kilde": "test-store", "ref": "order-1"}',
    });

    const response = await app.inject({
      method: 'POST',
      url: `/api/receipts/${id}/scan`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.message).toBe('En importert kvittering kan ikke leses på nytt');
    expect((await detail(id)).imported).toBe(true);
    expect((await detail(insertReceipt(app))).imported).toBe(false);
  });

  it('keeps the receipt with MATCHING_FAILED when matching fails', async () => {
    const { post, detail } = await start([]);

    const response = await post(importBody());

    expect(response.statusCode).toBe(201);
    const body = await detail(response.json().id);
    expect(body.status).toBe('done');
    expect(body.warnings).toEqual(['MATCHING_FAILED']);
    expect(body.lines).toHaveLength(1);
  });

  it('warns neither about a fee nor about an old date, whatever is recalculated later', async () => {
    const line = { quantity: 1, unit: null, unitPrice: null };
    const { app, cookie, post, detail } = await start([
      matchAnswer('TESTKASSE', 'Testkasse'),
      matchAnswer('TESTKASSE', 'Testkasse'),
    ]);
    const send = (method: 'PATCH' | 'DELETE' | 'POST', url: string, payload?: object) =>
      app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

    const response = await post(
      importBody({
        purchasedAt: '2026-01-02',
        total: 141,
        lines: [
          { ...line, text: 'TESTKASSE', kind: 'item', totalPrice: 100 },
          { ...line, text: 'PANT', kind: 'deposit', totalPrice: 2 },
          { ...line, text: 'LEVERING', kind: 'other', totalPrice: 49 },
          { ...line, text: 'RABATT', kind: 'discount', totalPrice: -10 },
        ],
      }),
    );

    const { id } = response.json();
    const warnings = async () => (await detail(id)).warnings as string[];
    expect(await warnings()).toEqual([]);

    await send('PATCH', `/api/receipts/${id}`, { storeName: 'Testbutikken Nett' });
    await send('PATCH', `/api/receipts/${id}`, { purchasedAt: '2026-01-03', totalOre: 14100 });
    await send('POST', `/api/receipts/${id}/rematch`);
    expect(await warnings()).toEqual([]);

    const fee = (await detail(id)).lines[2].id as number;
    await send('PATCH', `/api/receipt-lines/${fee}`, { totalOre: 4900 });
    expect(await warnings()).toEqual([]);

    await send('PATCH', `/api/receipt-lines/${fee}`, { totalOre: 100 });
    expect(await warnings()).toEqual(['TOTAL_MISMATCH']);

    await send('PATCH', `/api/receipt-lines/${fee}`, { totalOre: 4900 });
    await send('DELETE', `/api/receipt-lines/${fee}`);
    expect(await warnings()).toEqual(['TOTAL_MISMATCH']);

    await send('PATCH', `/api/receipts/${id}`, { totalOre: 9200 });
    expect(await warnings()).toEqual([]);
  });

  it('keeps leaving the other lines out of the total of a scanned receipt', async () => {
    const { app, cookie, detail } = await start([]);
    const id = insertReceipt(app, { totalOre: 4900 });
    app.db
      .insert(receiptLines)
      .values({
        receiptId: id,
        lineNo: 1,
        kind: 'other',
        rawText: 'GEBYR',
        totalOre: 4900,
        createdAt: NOW.toISOString(),
      })
      .run();

    await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { purchasedAt: '2026-01-02' },
      headers: { cookie },
    });

    expect((await detail(id)).warnings).toEqual(['OLD_DATE', 'TOTAL_MISMATCH']);
  });

  it.each([
    ['a sum 2 øre off the total', { total: 39.82 }],
    ['a date after today', { purchasedAt: '2026-10-15' }],
    ['a date that is not on the calendar', { purchasedAt: '2026-02-30' }],
    ['an amount with three decimals', { total: 39.801 }],
    ['a source that is not a slug', { source: 'Test Store' }],
    ['no item line', { lines: [{ ...importBody().lines[0], kind: 'other' }] }],
    ['a unit the import does not have', { lines: [{ ...importBody().lines[0], unit: 'l' }] }],
    ['an image that is not an image', { imageBase64: Buffer.from('tekst').toString('base64') }],
    ['an image that is not base64', { imageBase64: 'ikke base64!' }],
    ['an empty image', { imageBase64: '' }],
    ['an unknown field', { note: 'x' }],
  ])('rejects %s with 400 and stores nothing', async (_name, overrides) => {
    const { app, post } = await start([]);

    const response = await post(importBody(overrides));

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
    expect(receiptCount(app)).toBe(0);
  });

  it.each([
    ['a sum 1 øre off the total', { total: 39.81 }],
    ['today as the date', { purchasedAt: '2026-10-14' }],
  ])('accepts %s', async (_name, overrides) => {
    const { post } = await start();

    expect((await post(importBody(overrides))).statusCode).toBe(201);
  });

  it('answers exists for a ref that is already imported and changes nothing', async () => {
    const { app, llm, post } = await start();
    const { id } = (await post(importBody())).json();
    const before = app.db.select().from(receipts).all();

    const response = await post(importBody({ storeName: 'Annen Butikk' }));

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'exists', id });
    expect(app.db.select().from(receipts).all()).toEqual(before);
    expect(llm.requests).toHaveLength(1);
  });

  it('recognises a row imported with SQL, whatever the household has since changed', async () => {
    const { app, post } = await start([]);
    const id = insertReceipt(app, {
      storeName: 'Rettet Navn',
      purchasedAt: '2026-10-01',
      totalOre: 100,
      model: 'import-test-store',
      rawResponse: '{"kilde": "test-store", "ref": "order-1"}',
    });

    const response = await post(importBody());

    expect(response.json()).toEqual({ status: 'exists', id });
    expect(receiptCount(app)).toBe(1);
  });

  it('keeps the same ref from another source apart', async () => {
    const { app, post } = await start([matchAnswer()]);
    await post(importBody());

    const response = await post(
      importBody({ source: 'other-store', storeName: 'Annet Sted', total: 39.8 }),
    );

    expect(response.statusCode).toBe(201);
    expect(receiptCount(app)).toBe(2);
  });

  it('answers exists for the same purchase scanned by photo', async () => {
    const { app, post } = await start([]);
    const id = insertReceipt(app, { totalOre: 3981 });

    const response = await post(importBody());

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'exists', id });
    expect(receiptCount(app)).toBe(1);
  });

  it.each([
    ['another chain', { storeName: 'Nabobutikken' }],
    ['another date', { purchasedAt: '2026-10-09' }],
    ['a total 2 øre off', { totalOre: 3982 }],
    ['a receipt that is not done', { status: 'failed' }],
    [
      'an import with another ref',
      { model: 'import-test-store', rawResponse: '{"kilde":"test-store","ref":"order-0"}' },
    ],
  ])('imports when what looks alike is %s', async (_name, overrides) => {
    const { app, post } = await start();
    insertReceipt(app, overrides);

    const response = await post(importBody());

    expect(response.statusCode).toBe(201);
    expect(receiptCount(app)).toBe(2);
  });

  it('creates one receipt for concurrent calls with the same ref', async () => {
    const { app, post } = await start();
    const payload = importBody({ imageBase64: await jpegBase64() });

    const responses = await Promise.all([post(payload), post(payload), post(payload)]);

    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 200, 201]);
    expect(new Set(responses.map((response) => response.json().id)).size).toBe(1);
    expect(receiptCount(app)).toBe(1);
  });

  it('stores the image normalised, as an upload is', async () => {
    const { app, post, detail } = await start();
    const wide = await sharp({
      create: { width: 3200, height: 2400, channels: 3, background: '#fff' },
    })
      .jpeg()
      .toBuffer();

    const { id } = (await post(importBody({ imageBase64: wide.toString('base64') }))).json();

    const image = app.db.select().from(receiptImages).where(eq(receiptImages.receiptId, id)).get()!;
    expect([image.width, image.height, image.mimeType]).toEqual([2133, 1600, 'image/jpeg']);
    expect((await detail(id)).hasImage).toBe(true);
  });

  it('answers 409 when the image already belongs to another receipt', async () => {
    const { app, post } = await start();
    const imageBase64 = await jpegBase64();
    const { id } = (await post(importBody({ imageBase64 }))).json();

    const response = await post(importBody({ ref: 'order-2', imageBase64 }));

    expect(response.statusCode).toBe(409);
    expect(response.json().error.details).toEqual({ existingReceiptId: id });
    expect(receiptCount(app)).toBe(1);
  });

  it('takes a body over 1 MiB, and answers 413 for an image over the upload limit', async () => {
    const { post } = await start();
    const noise = await sharp({
      create: {
        width: 1200,
        height: 1200,
        channels: 3,
        background: '#000',
        noise: { type: 'gaussian', mean: 128, sigma: 60 },
      },
    })
      .jpeg({ quality: 100 })
      .toBuffer();
    expect(noise.length).toBeGreaterThan(1024 * 1024);

    expect((await post(importBody({ imageBase64: noise.toString('base64') }))).statusCode).toBe(
      201,
    );
    await app?.close();
    const small = await start([], { MAX_UPLOAD_BYTES: '100000' });
    const response = await small.post(importBody({ imageBase64: noise.toString('base64') }));
    expect(response.statusCode).toBe(413);
  });

  it('links the list completed on the purchase date, also when the import comes days later', async () => {
    const { app, post, detail } = await start();
    const list = app.db
      .insert(shoppingLists)
      .values({
        weekStart: '2026-09-28',
        status: 'done',
        createdAt: '2026-09-28T10:00:00.000Z',
        completedAt: '2026-10-03T15:00:00.000Z',
      })
      .returning()
      .get();

    const { id } = (await post(importBody({ purchasedAt: '2026-10-03' }))).json();

    expect((await detail(id)).shoppingListId).toBe(list.id);
  });
});

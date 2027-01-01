import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { receiptImages, receipts, shoppingLists } from '../../src/server/db/schema.ts';
import { FakeLlmClient } from '../../src/server/llm/FakeLlmClient.ts';
import type { LlmClient } from '../../src/server/llm/LlmClient.ts';
import { createTestApp } from '../helpers/createTestApp.ts';
import { loginCookie } from '../helpers/login.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, '..', 'fixtures', 'images', 'receipt-small.jpg');

function completion(body: unknown) {
  return {
    text: JSON.stringify(body),
    finishReason: 'stop',
    model: 'kimi-k3.1-pro',
    usage: { promptTokens: 10, completionTokens: 5 },
    durationMs: 5,
  };
}

function reading(
  overrides: {
    storeName?: string | null;
    purchasedAt?: string | null;
    total?: number;
    quantity?: number;
  } = {},
) {
  const { quantity = 2, ...fields } = overrides;
  return completion({
    storeName: 'Testbutikken',
    purchasedAt: '2026-09-03',
    total: 43.8,
    ...fields,
    lines: [
      {
        text: 'LETTMELK 1L',
        kind: 'item',
        quantity,
        unit: 'stk',
        unitPrice: 21.9,
        totalPrice: 43.8,
      },
    ],
  });
}

const matching = completion({
  matches: [
    {
      text: 'LETTMELK 1L',
      existingProduct: null,
      newProductName: 'Lettmelk',
      category: 'Meieri',
    },
  ],
});

function failure(): never {
  throw new Error('boom');
}

let app: FastifyInstance;
let cookie: string;

afterEach(async () => {
  await app.close();
});

async function start(llmClient: LlmClient) {
  app = createTestApp({ llmClient, now: () => new Date('2026-09-10T12:00:00.000Z') });
  cookie = await loginCookie(app);
}

async function request(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  return app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
}

async function upload(): Promise<number> {
  const form = new FormData();
  form.set('image', new Blob([await readFile(fixture)], { type: 'image/jpeg' }), 'r.jpg');
  const response = await app.inject({
    method: 'POST',
    url: '/api/receipts',
    payload: form,
    headers: { cookie },
  });
  return response.json().id;
}

async function scan(id: number) {
  const response = await request('POST', `/api/receipts/${id}/scan`);
  await app.receiptProcessor.drain();
  return response;
}

async function detail(id: number) {
  return (await request('GET', `/api/receipts/${id}`)).json();
}

function failMatching() {
  app.sqlite.exec(
    "CREATE TRIGGER fail_matching BEFORE INSERT ON products BEGIN SELECT RAISE(ABORT, 'boom'); END",
  );
}

function insertDoneList(): number {
  return app.db
    .insert(shoppingLists)
    .values({
      weekStart: '2026-09-07',
      status: 'done',
      createdAt: '2026-09-10T08:00:00.000Z',
      completedAt: '2026-09-10T10:00:00.000Z',
    })
    .returning()
    .get().id;
}

describe('POST /api/receipts/:id/scan on a done receipt', () => {
  it('reads the receipt again and replaces the lines', async () => {
    await start(new FakeLlmClient([reading(), matching, reading({ quantity: 3 })]));
    const id = await upload();
    await scan(id);
    await request('PATCH', `/api/receipts/${id}`, { reviewed: true });

    const response = await scan(id);

    expect(response.statusCode).toBe(202);
    const after = await detail(id);
    expect(after.status).toBe('done');
    expect(after.lines).toHaveLength(1);
    expect(after.lines[0].quantity).toBe(3);
    expect(after.reviewedAt).toBeNull();
  });

  it('restores a product chosen by hand through the alias', async () => {
    await start(new FakeLlmClient([reading(), matching, reading()]));
    const id = await upload();
    await scan(id);
    const lineId = (await detail(id)).lines[0].id;
    await request('PATCH', `/api/receipt-lines/${lineId}`, { newProductName: 'Melk til kaffen' });

    await scan(id);

    const [line] = (await detail(id)).lines;
    expect(line.id).not.toBe(lineId);
    expect(line.product.name).toBe('Melk til kaffen');
    expect(line.matchSource).toBe('alias');
  });

  it('takes the new store, date and total when the household has not changed them', async () => {
    await start(
      new FakeLlmClient([
        reading(),
        matching,
        reading({ storeName: 'Nybutikken', purchasedAt: '2026-09-04', total: 44 }),
      ]),
    );
    const id = await upload();
    await scan(id);

    await scan(id);

    expect(await detail(id)).toMatchObject({
      storeName: 'Nybutikken',
      purchasedAt: '2026-09-04',
      totalOre: 4400,
    });
  });

  it('keeps a store, date and total the household changed, also on a second re-read', async () => {
    const other = reading({ storeName: 'Nybutikken', purchasedAt: '2026-09-04', total: 44 });
    await start(new FakeLlmClient([reading(), matching, other, other]));
    const id = await upload();
    await scan(id);
    const edited = { storeName: 'Hjørnebutikken', purchasedAt: '2026-09-02', totalOre: 5000 };
    await request('PATCH', `/api/receipts/${id}`, edited);

    await scan(id);
    await scan(id);

    const after = await detail(id);
    expect(after).toMatchObject(edited);
    expect(after.warnings).toContain('TOTAL_MISMATCH');
  });

  it('keeps the store and the date when the new reading finds neither', async () => {
    await start(
      new FakeLlmClient([reading(), matching, reading({ storeName: null, purchasedAt: null })]),
    );
    const id = await upload();
    await scan(id);

    await scan(id);

    const after = await detail(id);
    expect(after).toMatchObject({ storeName: 'Testbutikken', purchasedAt: '2026-09-03' });
    expect(after.warnings).not.toContain('MISSING_STORE');
    expect(after.warnings).not.toContain('MISSING_DATE');
  });

  it('stays done with its old lines when the re-read fails, and can be read again', async () => {
    await start(new FakeLlmClient([reading(), matching, failure, reading({ quantity: 3 })]));
    const id = await upload();
    await scan(id);
    const before = await detail(id);

    await scan(id);

    const failed = await detail(id);
    expect(failed.status).toBe('done');
    expect(failed.errorMessage).not.toBeNull();
    expect(failed.lines).toEqual(before.lines);
    expect(failed.totalOre).toBe(before.totalOre);

    await scan(id);

    const retried = await detail(id);
    expect(retried.errorMessage).toBeNull();
    expect(retried.lines[0].quantity).toBe(3);
  });

  it('does not link a receipt the household has unlinked from its shopping list', async () => {
    const today = reading({ purchasedAt: '2026-09-10' });
    await start(new FakeLlmClient([today, matching, today]));
    insertDoneList();
    const id = await upload();
    await scan(id);
    expect((await detail(id)).shoppingListId).not.toBeNull();
    await request('PATCH', `/api/receipts/${id}`, { shoppingListId: null });

    await scan(id);

    expect((await detail(id)).shoppingListId).toBeNull();
  });

  it('treats a retry as a first reading when the first one never finished', async () => {
    const first = reading({ purchasedAt: '2026-09-10', storeName: 'Feil navn' });
    const second = reading({ purchasedAt: '2026-09-10' });
    await start(new FakeLlmClient([first, matching, failure, second, matching]));
    const listId = insertDoneList();
    const id = await upload();
    failMatching();
    await scan(id);
    expect((await detail(id)).status).toBe('failed');

    await scan(id);
    expect((await detail(id)).status).toBe('failed');

    app.sqlite.exec('DROP TRIGGER fail_matching');
    await scan(id);
    expect(await detail(id)).toMatchObject({
      status: 'done',
      storeName: 'Testbutikken',
      shoppingListId: listId,
      errorMessage: null,
    });
  });

  it('does not say the old lines are kept when matching the new ones fails', async () => {
    await start(new FakeLlmClient([reading(), matching, reading({ quantity: 3 }), matching]));
    const id = await upload();
    await scan(id);
    app.sqlite.exec('DELETE FROM product_aliases; DELETE FROM products;');
    failMatching();

    await scan(id);

    const after = await detail(id);
    expect(after).toMatchObject({ status: 'done', errorMessage: null });
    expect(after.lines[0].quantity).toBe(3);
    expect(after.warnings).toContain('MATCHING_FAILED');
  });

  it('gives 401 without the cookie', async () => {
    await start(new FakeLlmClient([]));

    const response = await app.inject({ method: 'POST', url: '/api/receipts/1/scan' });

    expect(response.statusCode).toBe(401);
  });

  it('gives 409 for a pending receipt', async () => {
    await start(new FakeLlmClient([]));
    const id = await upload();
    app.db.update(receipts).set({ status: 'pending' }).where(eq(receipts.id, id)).run();

    const response = await request('POST', `/api/receipts/${id}/scan`);

    expect(response.statusCode).toBe(409);
  });

  it('gives 409 for a processing receipt', async () => {
    await start(new FakeLlmClient([]));
    const id = await upload();
    app.db.update(receipts).set({ status: 'processing' }).where(eq(receipts.id, id)).run();

    const response = await request('POST', `/api/receipts/${id}/scan`);

    expect(response.statusCode).toBe(409);
  });

  it('gives 409 for a receipt without a stored image, and says so in the detail', async () => {
    await start(new FakeLlmClient([reading(), matching]));
    const id = await upload();
    await scan(id);
    expect((await detail(id)).hasImage).toBe(true);
    app.db.delete(receiptImages).where(eq(receiptImages.receiptId, id)).run();

    const response = await request('POST', `/api/receipts/${id}/scan`);

    expect(response.statusCode).toBe(409);
    expect(response.json().error.message).toBe('Kvitteringen har ikke noe bilde å lese');
    expect(await detail(id)).toMatchObject({ status: 'done', hasImage: false });
  });
});

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import {
  receiptImages,
  receiptLines,
  receipts,
  shoppingLists,
} from '../../src/server/db/schema.ts';
import { createTestApp } from '../helpers/createTestApp.ts';
import { loginCookie } from '../helpers/login.ts';

const NOW = '2026-09-03T12:00:00.000Z';

let app: FastifyInstance | undefined;
let cookie: string;

function insertDoneReceipt(overrides: Partial<typeof receipts.$inferInsert> = {}): number {
  return app!.db
    .insert(receipts)
    .values({
      status: 'done',
      storeName: 'REMA 1000 Grünerløkka',
      purchasedAt: '2026-09-03',
      totalOre: 10000,
      warningsJson: '[]',
      createdAt: NOW,
      updatedAt: NOW,
      ...overrides,
    })
    .returning()
    .get().id;
}

function insertItemLine(
  receiptId: number,
  totalOre = 10000,
  overrides: Partial<typeof receiptLines.$inferInsert> = {},
) {
  return app!.db
    .insert(receiptLines)
    .values({
      receiptId,
      lineNo: 1,
      kind: 'item',
      rawText: 'TINE LETTMELK 1L',
      totalOre,
      createdAt: NOW,
      ...overrides,
    })
    .returning()
    .get().id;
}

function insertImage(receiptId: number, sha256: string) {
  app!.db
    .insert(receiptImages)
    .values({
      receiptId,
      mimeType: 'image/jpeg',
      bytes: Buffer.from(`img-${receiptId}`),
      width: 10,
      height: 10,
      sha256,
    })
    .run();
}

function getReceipt(id: number) {
  return app!.db.select().from(receipts).where(eq(receipts.id, id)).get();
}

function insertDoneList(weekStart = '2026-09-07', completedAt = NOW): number {
  return app!.db
    .insert(shoppingLists)
    .values({ weekStart, status: 'done', createdAt: NOW, completedAt })
    .returning()
    .get().id;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('GET /api/receipts', () => {
  it('gives 401 without the auth cookie', async () => {
    app = createTestApp();

    const response = await app.inject({ method: 'GET', url: '/api/receipts' });

    expect(response.statusCode).toBe(401);
  });

  it('returns disjoint pages, newest first, with lineCount and warnings', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const ids = Array.from({ length: 5 }, (_, i) => insertDoneReceipt({ storeName: `Store ${i}` }));
    insertItemLine(ids[2]!);
    insertItemLine(ids[2]!, 10000, { lineNo: 2, rawText: 'BANAN' });

    const firstPage = await app.inject({
      method: 'GET',
      url: '/api/receipts?limit=3',
      headers: { cookie },
    });
    expect(firstPage.statusCode).toBe(200);
    const firstBody = firstPage.json();
    expect(firstBody.map((r: { id: number }) => r.id)).toEqual([ids[4], ids[3], ids[2]]);
    const withLines = firstBody.find((r: { id: number }) => r.id === ids[2]);
    expect(withLines.lineCount).toBe(2);
    expect(firstBody.find((r: { id: number }) => r.id === ids[4]).lineCount).toBe(0);

    const secondPage = await app.inject({
      method: 'GET',
      url: '/api/receipts?limit=3&offset=3',
      headers: { cookie },
    });
    const secondIds = secondPage.json().map((r: { id: number }) => r.id);
    expect(secondIds).toEqual([ids[1], ids[0]]);

    const allSeen = [...firstBody.map((r: { id: number }) => r.id), ...secondIds];
    expect(new Set(allSeen).size).toBe(allSeen.length);
  });

  it('orders by the date on the receipt, newest first, not by upload order', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const oldest = insertDoneReceipt({
      purchasedAt: '2026-08-01',
      createdAt: '2026-09-10T09:00:00.000Z',
    });
    const newest = insertDoneReceipt({
      purchasedAt: '2026-09-05',
      createdAt: '2026-09-10T10:00:00.000Z',
    });
    const middle = insertDoneReceipt({
      purchasedAt: '2026-08-20',
      createdAt: '2026-09-10T11:00:00.000Z',
    });
    // Not scanned yet, so it has no purchase date: it falls back to the day it was uploaded.
    const uploaded = insertDoneReceipt({
      status: 'uploaded',
      storeName: null,
      purchasedAt: null,
      totalOre: null,
      createdAt: '2026-09-12T08:00:00.000Z',
    });

    const response = await app.inject({ method: 'GET', url: '/api/receipts', headers: { cookie } });

    expect(response.statusCode).toBe(200);
    expect(response.json().map((r: { id: number }) => r.id)).toEqual([
      uploaded,
      newest,
      middle,
      oldest,
    ]);
  });

  it('includes updatedAt, distinct from createdAt (T30)', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const id = insertDoneReceipt({
      createdAt: '2026-09-03T12:00:00.000Z',
      updatedAt: '2026-09-03T12:05:00.000Z',
    });

    const response = await app.inject({
      method: 'GET',
      url: '/api/receipts',
      headers: { cookie },
    });

    const receipt = response.json().find((r: { id: number }) => r.id === id);
    expect(receipt.createdAt).toBe('2026-09-03T12:00:00.000Z');
    expect(receipt.updatedAt).toBe('2026-09-03T12:05:00.000Z');
  });

  it('rejects a limit outside 1-100', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);

    const tooLarge = await app.inject({
      method: 'GET',
      url: '/api/receipts?limit=101',
      headers: { cookie },
    });
    const tooSmall = await app.inject({
      method: 'GET',
      url: '/api/receipts?limit=0',
      headers: { cookie },
    });

    expect(tooLarge.statusCode).toBe(400);
    expect(tooSmall.statusCode).toBe(400);
  });
});

describe('PATCH /api/receipts/:id', () => {
  it('gives 401 without the auth cookie', async () => {
    app = createTestApp();

    const response = await app.inject({ method: 'PATCH', url: '/api/receipts/1', payload: {} });

    expect(response.statusCode).toBe(401);
  });

  it('gives 404 for an unknown id', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/receipts/999',
      payload: {},
      headers: { cookie },
    });

    expect(response.statusCode).toBe(404);
  });

  it('gives 409 for a receipt that is not done', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const id = insertDoneReceipt({ status: 'pending' });

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { reviewed: true },
      headers: { cookie },
    });

    expect(response.statusCode).toBe(409);
  });

  it('gives 400 for an unknown field or a malformed date', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const id = insertDoneReceipt();

    const unknownField = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { nope: true },
      headers: { cookie },
    });
    const badDate = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { purchasedAt: 'not-a-date' },
      headers: { cookie },
    });

    expect(unknownField.statusCode).toBe(400);
    expect(badDate.statusCode).toBe(400);
  });

  it('sets reviewedAt when reviewed is true', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const id = insertDoneReceipt();
    insertItemLine(id);

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { reviewed: true },
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().reviewedAt).not.toBeNull();
  });

  it('adds TOTAL_MISMATCH when patched to a mismatching total, and removes it when patched back', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const id = insertDoneReceipt({ totalOre: 10000 });
    insertItemLine(id, 10000);

    const mismatched = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { totalOre: 50000 },
      headers: { cookie },
    });
    expect(mismatched.json().warnings).toContain('TOTAL_MISMATCH');

    const fixed = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { totalOre: 10000 },
      headers: { cookie },
    });
    expect(fixed.json().warnings).not.toContain('TOTAL_MISMATCH');
  });

  it('adds POSSIBLE_DUPLICATE when patched to match another done receipt, and removes it when the total changes again', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const original = insertDoneReceipt({
      storeName: 'KIWI Torshov',
      purchasedAt: '2026-09-01',
      totalOre: 20000,
    });
    insertItemLine(original, 20000);
    const id = insertDoneReceipt({
      storeName: 'Somewhere Else',
      purchasedAt: '2026-09-05',
      totalOre: 15000,
    });
    insertItemLine(id, 15000);

    const duplicated = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { storeName: 'KIWI Torshov', purchasedAt: '2026-09-01', totalOre: 20000 },
      headers: { cookie },
    });
    expect(duplicated.json().warnings).toContain('POSSIBLE_DUPLICATE');
    expect(duplicated.json().possibleDuplicateOf).toBe(original);

    const changedAgain = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { totalOre: 30000 },
      headers: { cookie },
    });
    expect(changedAgain.json().warnings).not.toContain('POSSIBLE_DUPLICATE');
    expect(changedAgain.json().possibleDuplicateOf).toBeNull();
  });

  it('drops MISSING_STORE once a store name is patched in, but keeps it when patched to null', async () => {
    app = createTestApp({ now: () => new Date(NOW) });
    cookie = await loginCookie(app);
    const withStore = insertDoneReceipt({ storeName: null, warningsJson: '["MISSING_STORE"]' });
    insertItemLine(withStore);
    const staysNull = insertDoneReceipt({ storeName: null, warningsJson: '["MISSING_STORE"]' });
    insertItemLine(staysNull);

    const fixed = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${withStore}`,
      payload: { storeName: 'REMA 1000 Grünerløkka' },
      headers: { cookie },
    });
    expect(fixed.json().warnings).not.toContain('MISSING_STORE');

    const keptNull = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${staysNull}`,
      payload: { storeName: null },
      headers: { cookie },
    });
    expect(keptNull.json().warnings).toContain('MISSING_STORE');
  });

  it('drops MISSING_DATE for a past date, adds FUTURE_DATE for a future one, and drops it again for today', async () => {
    app = createTestApp({ now: () => new Date(NOW) });
    cookie = await loginCookie(app);
    const id = insertDoneReceipt({ purchasedAt: '2026-01-01', warningsJson: '["MISSING_DATE"]' });
    insertItemLine(id);

    const pastDate = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { purchasedAt: '2026-09-01' },
      headers: { cookie },
    });
    expect(pastDate.json().warnings).not.toContain('MISSING_DATE');
    expect(pastDate.json().warnings).not.toContain('FUTURE_DATE');

    const futureDate = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { purchasedAt: '2026-09-10' },
      headers: { cookie },
    });
    expect(futureDate.json().warnings).toContain('FUTURE_DATE');

    const backToToday = await app.inject({
      method: 'PATCH',
      url: `/api/receipts/${id}`,
      payload: { purchasedAt: '2026-09-03' },
      headers: { cookie },
    });
    expect(backToToday.json().warnings).not.toContain('FUTURE_DATE');
  });

  describe('shoppingListId (T39)', () => {
    it('links the receipt to a list and returns it in shoppingList and shoppingListId', async () => {
      app = createTestApp({ now: () => new Date(NOW) });
      cookie = await loginCookie(app);
      const id = insertDoneReceipt();
      const listId = insertDoneList('2026-09-07');

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/receipts/${id}`,
        payload: { shoppingListId: listId },
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        shoppingListId: listId,
        shoppingList: { id: listId, weekStart: '2026-09-07' },
      });
      expect(getReceipt(id)?.shoppingListId).toBe(listId);
    });

    it('unlinks the receipt when shoppingListId is null', async () => {
      app = createTestApp({ now: () => new Date(NOW) });
      cookie = await loginCookie(app);
      const listId = insertDoneList();
      const id = insertDoneReceipt({ shoppingListId: listId });

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/receipts/${id}`,
        payload: { shoppingListId: null },
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ shoppingListId: null, shoppingList: null });
      expect(getReceipt(id)?.shoppingListId).toBeNull();
    });

    it('gives 404 Handlelisten finnes ikke for an unknown list id', async () => {
      app = createTestApp({ now: () => new Date(NOW) });
      cookie = await loginCookie(app);
      const id = insertDoneReceipt();

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/receipts/${id}`,
        payload: { shoppingListId: 999 },
        headers: { cookie },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().error.message).toBe('Handlelisten finnes ikke');
    });

    it('leaves shoppingListId untouched when not provided', async () => {
      app = createTestApp({ now: () => new Date(NOW) });
      cookie = await loginCookie(app);
      const listId = insertDoneList();
      const id = insertDoneReceipt({ shoppingListId: listId });

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/receipts/${id}`,
        payload: { reviewed: true },
        headers: { cookie },
      });

      expect(response.json().shoppingListId).toBe(listId);
    });
  });
});

describe('DELETE /api/receipts/:id', () => {
  it('gives 401 without the auth cookie', async () => {
    app = createTestApp();

    const response = await app.inject({ method: 'DELETE', url: '/api/receipts/1' });

    expect(response.statusCode).toBe(401);
  });

  it('gives 404 for an unknown id', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);

    const response = await app.inject({
      method: 'DELETE',
      url: '/api/receipts/999',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(404);
  });

  it('deletes the receipt and cascades its image and lines', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const id = insertDoneReceipt();
    insertItemLine(id);
    insertImage(id, 'b'.repeat(64));

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/receipts/${id}`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(204);
    expect(getReceipt(id)).toBeUndefined();
    expect(
      app.db.select().from(receiptLines).where(eq(receiptLines.receiptId, id)).all(),
    ).toHaveLength(0);
    expect(
      app.db.select().from(receiptImages).where(eq(receiptImages.receiptId, id)).all(),
    ).toHaveLength(0);
  });

  it('clears POSSIBLE_DUPLICATE from the stored warnings of the receipts pointing at this one', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const original = insertDoneReceipt();
    const survivor = insertDoneReceipt({
      warningsJson: JSON.stringify(['TOTAL_MISMATCH', 'POSSIBLE_DUPLICATE']),
      possibleDuplicateOf: original,
    });

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/receipts/${original}`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(204);
    // Read the row rather than the response: the point of the delete-time cleanup is that the
    // stored state matches what the read-time guard serves, so the guard stays a safety net.
    const row = getReceipt(survivor)!;
    expect(JSON.parse(row.warningsJson)).toEqual(['TOTAL_MISMATCH']);
    expect(row.possibleDuplicateOf).toBeNull();
    expect(row.updatedAt).not.toBe(NOW);
  });

  it('leaves other receipts alone when nothing points at the deleted one', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const other = insertDoneReceipt({
      warningsJson: JSON.stringify(['POSSIBLE_DUPLICATE']),
      possibleDuplicateOf: insertDoneReceipt(),
    });
    const unrelated = insertDoneReceipt();

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/receipts/${unrelated}`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(204);
    const row = getReceipt(other)!;
    expect(JSON.parse(row.warningsJson)).toEqual(['POSSIBLE_DUPLICATE']);
    expect(row.updatedAt).toBe(NOW);
  });

  it('deletes a receipt that itself points at another', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const original = insertDoneReceipt();
    const duplicate = insertDoneReceipt({
      warningsJson: JSON.stringify(['POSSIBLE_DUPLICATE']),
      possibleDuplicateOf: original,
    });

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/receipts/${duplicate}`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(204);
    expect(getReceipt(duplicate)).toBeUndefined();
    expect(getReceipt(original)).toBeDefined();
  });
});

/** `possible_duplicate_of` is `ON DELETE SET NULL`, so a household that deals with a duplicate the
 * way the warning asks it to is left with a warning naming nothing (T41). */
describe('POSSIBLE_DUPLICATE without a pointer', () => {
  function insertDangling(): number {
    return insertDoneReceipt({
      warningsJson: JSON.stringify(['MISSING_STORE', 'POSSIBLE_DUPLICATE', 'TOTAL_MISMATCH']),
      possibleDuplicateOf: null,
    });
  }

  it('is left out of the list, keeping every other warning on the row', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const id = insertDangling();

    const response = await app.inject({
      method: 'GET',
      url: '/api/receipts',
      headers: { cookie },
    });

    const row = response.json().find((r: { id: number }) => r.id === id);
    expect(row.warnings).toEqual(['MISSING_STORE', 'TOTAL_MISMATCH']);
  });

  it('is left out of the detail', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const id = insertDangling();

    const response = await app.inject({
      method: 'GET',
      url: `/api/receipts/${id}`,
      headers: { cookie },
    });

    expect(response.json().warnings).toEqual(['MISSING_STORE', 'TOTAL_MISMATCH']);
    expect(response.json().possibleDuplicateOf).toBeNull();
  });

  it('is left out of the scan response', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const id = insertDoneReceipt({
      status: 'uploaded',
      warningsJson: JSON.stringify(['POSSIBLE_DUPLICATE']),
      possibleDuplicateOf: null,
    });

    const response = await app.inject({
      method: 'POST',
      url: `/api/receipts/${id}/scan`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(202);
    expect(response.json().warnings).toEqual([]);
    await app.receiptProcessor.drain();
  });

  it("is left out of a shopping list's linked receipts", async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const listId = insertDoneList();
    const id = insertDoneReceipt({
      warningsJson: JSON.stringify(['POSSIBLE_DUPLICATE']),
      possibleDuplicateOf: null,
      shoppingListId: listId,
    });

    const response = await app.inject({
      method: 'GET',
      url: `/api/shopping-lists/${listId}`,
      headers: { cookie },
    });

    const linked = response.json().receipts.find((r: { id: number }) => r.id === id);
    expect(linked.warnings).toEqual([]);
  });

  it('is returned untouched while the pointer is set', async () => {
    app = createTestApp();
    cookie = await loginCookie(app);
    const original = insertDoneReceipt();
    const duplicate = insertDoneReceipt({
      warningsJson: JSON.stringify(['POSSIBLE_DUPLICATE']),
      possibleDuplicateOf: original,
    });

    const response = await app.inject({
      method: 'GET',
      url: `/api/receipts/${duplicate}`,
      headers: { cookie },
    });

    expect(response.json().warnings).toEqual(['POSSIBLE_DUPLICATE']);
    expect(response.json().possibleDuplicateOf).toBe(original);
  });
});

describe('PATCH /api/receipts/:id OLD_DATE (T51)', () => {
  it('sets and clears OLD_DATE against the upload date', async () => {
    app = createTestApp({ now: () => new Date('2027-06-01T12:00:00.000Z') });
    cookie = await loginCookie(app);
    const id = insertDoneReceipt();
    insertItemLine(id);
    const patch = (purchasedAt: string) =>
      app!.inject({
        method: 'PATCH',
        url: `/api/receipts/${id}`,
        payload: { purchasedAt },
        headers: { cookie },
      });

    expect((await patch('2025-09-03')).json().warnings).toContain('OLD_DATE');
    expect((await patch('2026-09-01')).json().warnings).not.toContain('OLD_DATE');
  });
});

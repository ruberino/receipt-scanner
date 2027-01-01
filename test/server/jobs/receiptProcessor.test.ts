import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type OpenedDatabase } from '../../../src/server/db/client.ts';
import { runMigrations } from '../../../src/server/db/migrate.ts';
import {
  receiptImages,
  receiptLines,
  receipts,
  shoppingLists,
} from '../../../src/server/db/schema.ts';
import { createReceiptProcessor } from '../../../src/server/jobs/receiptProcessor.ts';
import { FakeLlmClient } from '../../../src/server/llm/FakeLlmClient.ts';
import type { JsonCompletionResult } from '../../../src/server/llm/LlmClient.ts';

const NOW = '2026-09-03T12:00:00.000Z';
const FIXED_NOW = () => new Date(NOW);
const LINE_TEXT = 'TINE LETTMELK 1L';

// A real, small JPEG: segmentImage() (T28) reads the image's actual dimensions, so a fake buffer
// like the old `Buffer.from('fake-image')` no longer round-trips through extraction.
const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_IMAGE_BYTES = readFileSync(
  path.resolve(here, '..', '..', 'fixtures', 'images', 'receipt-small.jpg'),
);

function extractionText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    storeName: 'REMA 1000 Grünerløkka',
    purchasedAt: '2026-09-03',
    total: 43.8,
    lines: [
      {
        text: LINE_TEXT,
        kind: 'item',
        quantity: 2,
        unit: 'stk',
        unitPrice: 21.9,
        totalPrice: 43.8,
      },
    ],
    ...overrides,
  });
}

function fakeExtraction(overrides: Partial<JsonCompletionResult> = {}): JsonCompletionResult {
  return {
    text: extractionText(),
    finishReason: 'stop',
    model: 'kimi-k3.1-pro',
    usage: { promptTokens: 10, completionTokens: 5 },
    durationMs: 5,
    ...overrides,
  };
}

/** A matching response that creates a new product for LINE_TEXT; used whenever a test needs matching to succeed. */
function fakeMatch(): JsonCompletionResult {
  return {
    text: JSON.stringify({
      matches: [
        {
          text: LINE_TEXT,
          existingProduct: null,
          newProductName: 'Lettmelk 1 l',
          category: 'Meieri',
        },
      ],
    }),
    finishReason: 'stop',
    model: 'kimi-k3.1-pro',
    usage: { promptTokens: 10, completionTokens: 5 },
    durationMs: 5,
  };
}

let opened: OpenedDatabase;

function createDb(): OpenedDatabase {
  const db = openDatabase(':memory:');
  runMigrations(db);
  return db;
}

function insertPendingReceipt(overrides: Partial<typeof receipts.$inferInsert> = {}): number {
  const receipt = opened.db
    .insert(receipts)
    .values({ status: 'pending', createdAt: NOW, updatedAt: NOW, ...overrides })
    .returning()
    .get();
  opened.db
    .insert(receiptImages)
    .values({
      receiptId: receipt.id,
      mimeType: 'image/jpeg',
      bytes: FIXTURE_IMAGE_BYTES,
      width: 300,
      height: 500,
      sha256: `${'a'.repeat(63)}${receipt.id}`,
    })
    .run();
  return receipt.id;
}

function getReceipt(id: number) {
  return opened.db.select().from(receipts).where(eq(receipts.id, id)).get();
}

function insertDoneList(weekStart: string, completedAt: string): number {
  return opened.db
    .insert(shoppingLists)
    .values({ weekStart, status: 'done', createdAt: NOW, completedAt })
    .returning()
    .get().id;
}

function stubLogger(): FastifyBaseLogger {
  return { error: vi.fn(), info: vi.fn() } as unknown as FastifyBaseLogger;
}

afterEach(() => {
  opened.sqlite.close();
});

describe('receiptProcessor', () => {
  it('processes an upload to done with the fake response and attempts 1, resolved by drain()', async () => {
    opened = createDb();
    const id = insertPendingReceipt();
    const llm = new FakeLlmClient([fakeExtraction(), fakeMatch()]);
    const processor = createReceiptProcessor({
      ...opened,
      llm,
      logger: stubLogger(),
      now: FIXED_NOW,
    });

    processor.enqueue(id);
    await processor.drain();

    const receipt = getReceipt(id);
    expect(receipt?.status).toBe('done');
    expect(receipt?.attempts).toBe(1);
    expect(receipt?.storeName).toBe('REMA 1000 Grünerløkka');
    const lines = opened.db.select().from(receiptLines).where(eq(receiptLines.receiptId, id)).all();
    expect(lines).toHaveLength(1);
    expect(lines[0]?.totalOre).toBe(4380);
  });

  it('leaves a receipt failed with the Norwegian message when the LLM throws, then done with attempts 2 on retry', async () => {
    opened = createDb();
    const id = insertPendingReceipt();
    const llm = new FakeLlmClient([
      () => {
        throw new Error('network down');
      },
      fakeExtraction(),
      fakeMatch(),
    ]);
    const logger = { error: vi.fn() };
    const processor = createReceiptProcessor({
      ...opened,
      llm,
      logger: logger as unknown as FastifyBaseLogger,
      now: FIXED_NOW,
    });

    processor.enqueue(id);
    await processor.drain();

    let receipt = getReceipt(id);
    expect(receipt?.status).toBe('failed');
    expect(receipt?.errorMessage).toBe('Ukjent feil under lesing');
    expect(receipt?.attempts).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ receiptId: id, attempts: 1, stage: 'extraction' }),
      'Receipt processing failed',
    );

    processor.enqueue(id);
    await processor.drain();

    receipt = getReceipt(id);
    expect(receipt?.status).toBe('done');
    expect(receipt?.attempts).toBe(2);
  });

  it('replaces lines from an interrupted attempt instead of duplicating them', async () => {
    opened = createDb();
    const id = insertPendingReceipt({ status: 'processing' });
    opened.db
      .insert(receiptLines)
      .values([
        { receiptId: id, lineNo: 1, kind: 'item', rawText: 'OLD 1', totalOre: 100, createdAt: NOW },
        { receiptId: id, lineNo: 2, kind: 'item', rawText: 'OLD 2', totalOre: 200, createdAt: NOW },
      ])
      .run();
    const llm = new FakeLlmClient([fakeExtraction(), fakeMatch()]);
    const processor = createReceiptProcessor({
      ...opened,
      llm,
      logger: stubLogger(),
      now: FIXED_NOW,
    });

    processor.enqueue(id);
    await processor.drain();

    const lines = opened.db.select().from(receiptLines).where(eq(receiptLines.receiptId, id)).all();
    expect(lines).toHaveLength(1);
    expect(lines[0]?.rawText).toBe(LINE_TEXT);
  });

  it('processes two uploads sequentially in id order', async () => {
    opened = createDb();
    const first = insertPendingReceipt();
    const second = insertPendingReceipt();
    // Up to 2 LLM calls per receipt (extraction + matching); extras are simply unused.
    const llm = new FakeLlmClient([fakeExtraction(), fakeMatch(), fakeExtraction(), fakeMatch()]);
    const processor = createReceiptProcessor({
      ...opened,
      llm,
      logger: stubLogger(),
      now: FIXED_NOW,
    });

    processor.enqueue(first);
    processor.enqueue(second);
    await processor.drain();

    const firstIndices = llm.requests.flatMap((r, i) => (r.receiptId === first ? [i] : []));
    const secondIndices = llm.requests.flatMap((r, i) => (r.receiptId === second ? [i] : []));
    expect(Math.max(...firstIndices)).toBeLessThan(Math.min(...secondIndices));
    expect(getReceipt(first)?.status).toBe('done');
    expect(getReceipt(second)?.status).toBe('done');
  });

  it('requeues pending and processing receipts on requeueUnfinished, in id order, and skips uploaded/done/failed ones', async () => {
    opened = createDb();
    const pending = insertPendingReceipt();
    const processing = insertPendingReceipt({ status: 'processing' });
    insertPendingReceipt({ status: 'uploaded' });
    insertPendingReceipt({ status: 'done' });
    insertPendingReceipt({ status: 'failed' });
    const llm = new FakeLlmClient([fakeExtraction(), fakeMatch(), fakeExtraction(), fakeMatch()]);
    const processor = createReceiptProcessor({
      ...opened,
      llm,
      logger: stubLogger(),
      now: FIXED_NOW,
    });

    processor.requeueUnfinished();
    await processor.drain();

    const pendingIndices = llm.requests.flatMap((r, i) => (r.receiptId === pending ? [i] : []));
    const processingIndices = llm.requests.flatMap((r, i) =>
      r.receiptId === processing ? [i] : [],
    );
    expect(Math.max(...pendingIndices)).toBeLessThan(Math.min(...processingIndices));
  });

  it('reports queueLength while processing and 0 once drained', async () => {
    opened = createDb();
    const id = insertPendingReceipt();
    const llm = new FakeLlmClient([fakeExtraction(), fakeMatch()]);
    const processor = createReceiptProcessor({
      ...opened,
      llm,
      logger: stubLogger(),
      now: FIXED_NOW,
    });

    expect(processor.queueLength()).toBe(0);
    processor.enqueue(id);
    expect(processor.queueLength()).toBe(1);
    await processor.drain();
    expect(processor.queueLength()).toBe(0);
  });

  it('adds POSSIBLE_DUPLICATE when store, date and total match a done receipt', async () => {
    opened = createDb();
    const firstId = insertPendingReceipt();
    const secondId = insertPendingReceipt();
    // The second receipt's line matches by alias (created while processing the first), so it needs
    // no matching call of its own; extras beyond what is actually consumed are simply unused.
    const llm = new FakeLlmClient([fakeExtraction(), fakeMatch(), fakeExtraction(), fakeMatch()]);
    const processor = createReceiptProcessor({
      ...opened,
      llm,
      logger: stubLogger(),
      now: FIXED_NOW,
    });

    processor.enqueue(firstId);
    await processor.drain();
    processor.enqueue(secondId);
    await processor.drain();

    const second = getReceipt(secondId);
    expect(second?.possibleDuplicateOf).toBe(firstId);
    expect(JSON.parse(second?.warningsJson ?? '[]')).toContain('POSSIBLE_DUPLICATE');
  });

  it('does not flag a duplicate when the total differs', async () => {
    opened = createDb();
    const firstId = insertPendingReceipt();
    const secondId = insertPendingReceipt();
    const llm = new FakeLlmClient([
      fakeExtraction(),
      fakeMatch(),
      fakeExtraction({ text: extractionText({ total: 99.9 }) }),
      fakeMatch(),
    ]);
    const processor = createReceiptProcessor({
      ...opened,
      llm,
      logger: stubLogger(),
      now: FIXED_NOW,
    });

    processor.enqueue(firstId);
    await processor.drain();
    processor.enqueue(secondId);
    await processor.drain();

    const second = getReceipt(secondId);
    expect(second?.possibleDuplicateOf).toBeNull();
    expect(JSON.parse(second?.warningsJson ?? '[]')).not.toContain('POSSIBLE_DUPLICATE');
  });
});

describe('automatic trip link at the done transition (T39)', () => {
  it('links the receipt to a list completed within one day of the purchase date, logging one info line', async () => {
    opened = createDb();
    const id = insertPendingReceipt();
    const listId = insertDoneList('2026-08-31', '2026-09-04T18:00:00.000Z');
    const llm = new FakeLlmClient([fakeExtraction(), fakeMatch()]); // purchasedAt 2026-09-03
    const logger = stubLogger();
    const processor = createReceiptProcessor({ ...opened, llm, logger, now: FIXED_NOW });

    processor.enqueue(id);
    await processor.drain();

    expect(getReceipt(id)?.shoppingListId).toBe(listId);
    expect(logger.info).toHaveBeenCalledWith(
      { receiptId: id, shoppingListId: listId },
      'Linked receipt to shopping list',
    );
  });

  it('does not link a receipt two days away from the nearest completed list', async () => {
    opened = createDb();
    const id = insertPendingReceipt();
    insertDoneList('2026-08-24', '2026-09-01T18:00:00.000Z'); // 2 days from 2026-09-03
    const llm = new FakeLlmClient([fakeExtraction(), fakeMatch()]);
    const processor = createReceiptProcessor({
      ...opened,
      llm,
      logger: stubLogger(),
      now: FIXED_NOW,
    });

    processor.enqueue(id);
    await processor.drain();

    expect(getReceipt(id)?.shoppingListId).toBeNull();
  });

  it('never overrides a receipt that already has a shoppingListId', async () => {
    opened = createDb();
    const otherListId = insertDoneList('2026-08-17', '2026-08-18T18:00:00.000Z');
    const id = insertPendingReceipt({ shoppingListId: otherListId });
    insertDoneList('2026-08-31', '2026-09-04T18:00:00.000Z'); // would otherwise qualify
    const llm = new FakeLlmClient([fakeExtraction(), fakeMatch()]);
    const processor = createReceiptProcessor({
      ...opened,
      llm,
      logger: stubLogger(),
      now: FIXED_NOW,
    });

    processor.enqueue(id);
    await processor.drain();

    expect(getReceipt(id)?.shoppingListId).toBe(otherListId);
  });
});

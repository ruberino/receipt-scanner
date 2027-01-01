import type Database from 'better-sqlite3';
import { and, eq, gte, inArray, isNotNull } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { todayInOslo } from '../../shared/dates.ts';
import type { AppDatabase } from '../db/client.ts';
import { receiptImages, receiptLines, receipts, shoppingLists } from '../db/schema.ts';
import { applyExtraction, findPossibleDuplicate } from '../domain/extraction.ts';
import { matchLines } from '../domain/matching.ts';
import { keepHandEdits } from '../domain/reread.ts';
import { findTripList, type TripListCandidate } from '../domain/tripLink.ts';
import { ExtractionError, type ExtractionStage } from '../lib/errors.ts';
import { runExtraction, type ExtractionResult } from '../llm/extractReceipt.ts';
import type { LlmClient } from '../llm/LlmClient.ts';

/** A bound on how far back to look for a candidate list, not the linking rule itself (that is
 * `findTripList`'s one-day tolerance); wide enough that no realistic gap between finishing a trip
 * and scanning its receipt falls outside it (T39, ADR-0018). */
const TRIP_LINK_CANDIDATE_WINDOW_DAYS = 3;

export function loadRecentDoneListCandidates(db: AppDatabase, now: Date): TripListCandidate[] {
  const cutoff = new Date(
    now.getTime() - TRIP_LINK_CANDIDATE_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  return db
    .select({ id: shoppingLists.id, completedAt: shoppingLists.completedAt })
    .from(shoppingLists)
    .where(
      and(
        eq(shoppingLists.status, 'done'),
        isNotNull(shoppingLists.completedAt),
        gte(shoppingLists.completedAt, cutoff),
      ),
    )
    .all()
    .filter((list): list is { id: number; completedAt: string } => list.completedAt !== null);
}

export type ReceiptProcessorDeps = {
  db: AppDatabase;
  sqlite: InstanceType<typeof Database>;
  llm: LlmClient;
  logger: FastifyBaseLogger;
  /** Defaults to `() => new Date()`; tests pin it to make `todayInOslo` deterministic. */
  now?: () => Date;
};

export type ReceiptProcessor = {
  enqueue(receiptId: number): void;
  requeueUnfinished(): void;
  queueLength(): number;
  /** Resolves once every enqueued receipt has finished processing; tests use this instead of timers. */
  drain(): Promise<void>;
};

async function processReceipt(deps: ReceiptProcessorDeps, receiptId: number): Promise<void> {
  const { db, sqlite, llm, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const nowIso = () => now().toISOString();

  const before = db.select().from(receipts).where(eq(receipts.id, receiptId)).get();
  if (!before) {
    logger.error({ receiptId }, 'Receipt not found when starting to process it');
    return;
  }
  const attempts = before.attempts + 1;
  // `extraction_json` is first set when a reading finishes, so this is a receipt being read again.
  const isReread = before.extractionJson !== null;
  db.update(receipts)
    .set({ status: 'processing', attempts, updatedAt: nowIso() })
    .where(eq(receipts.id, receiptId))
    .run();

  let stage: ExtractionStage = 'extraction';
  let savedWarnings: string[] = [];
  try {
    const image = db
      .select()
      .from(receiptImages)
      .where(eq(receiptImages.receiptId, receiptId))
      .get();
    if (!image) {
      throw new Error(`Receipt ${receiptId} has no stored image`);
    }
    const extraction = await runExtraction(llm, image.bytes, receiptId);
    const scanDate = todayInOslo(now());
    const merged =
      before.extractionJson === null
        ? { result: extraction.result, dateStillAssumed: false }
        : keepHandEdits(extraction.result, {
            storeName: before.storeName,
            purchasedAt: before.purchasedAt,
            totalOre: before.totalOre,
            warnings: JSON.parse(before.warningsJson) as string[],
            previous: JSON.parse(before.extractionJson) as ExtractionResult,
          });
    const applied = applyExtraction(
      merged.result,
      scanDate,
      todayInOslo(new Date(before.createdAt)),
    );

    const warnings = [...applied.warnings];
    if (merged.dateStillAssumed) {
      warnings.push('MISSING_DATE');
    }
    const duplicateOf = findPossibleDuplicate(
      db,
      receiptId,
      applied.storeName,
      applied.purchasedAt,
      applied.totalOre,
    );
    if (duplicateOf !== null) {
      warnings.push('POSSIBLE_DUPLICATE');
    }

    // Saved while still `processing`: matching (below) needs the lines in place, and a retry after
    // a crash here must not duplicate them, so delete-then-insert stays in the same transaction.
    sqlite.transaction(() => {
      db.delete(receiptLines).where(eq(receiptLines.receiptId, receiptId)).run();
      db.update(receipts)
        .set({
          storeName: applied.storeName,
          purchasedAt: applied.purchasedAt,
          totalOre: applied.totalOre,
          warningsJson: JSON.stringify(warnings),
          // On a first reading this waits until `done`: an interrupted one is not a reading to keep.
          ...(isReread ? { extractionJson: JSON.stringify(extraction.result) } : {}),
          rawResponse: extraction.raw,
          promptVersion: extraction.promptVersion,
          model: extraction.model,
          possibleDuplicateOf: duplicateOf,
          // The new lines have not been looked through.
          reviewedAt: null,
          updatedAt: nowIso(),
        })
        .where(eq(receipts.id, receiptId))
        .run();
      for (const line of applied.lines) {
        db.insert(receiptLines)
          .values({
            receiptId,
            lineNo: line.lineNo,
            kind: line.kind,
            rawText: line.rawText,
            quantity: line.quantity,
            unit: line.unit,
            unitPriceOre: line.unitPriceOre,
            totalOre: line.totalOre,
            createdAt: nowIso(),
          })
          .run();
      }
    })();

    stage = 'matching';
    savedWarnings = warnings;
    // matchLines never throws for an LLM/parsing failure; it returns MATCHING_FAILED instead, so
    // only a genuine extraction failure above ends the receipt as `failed`.
    const matched = await matchLines({ db, sqlite, llm, logger, receiptId });
    const finalWarnings = [...warnings, ...matched.warnings];

    // Automatic trip link (T39, ADR-0018): only on a first reading, and only when nothing has
    // linked this receipt already. A re-read must not override a manual unlink.
    let shoppingListId = before.shoppingListId;
    if (!isReread && shoppingListId === null) {
      const candidates = loadRecentDoneListCandidates(db, now());
      shoppingListId = findTripList(applied.purchasedAt, candidates);
      if (shoppingListId !== null) {
        logger.info({ receiptId, shoppingListId }, 'Linked receipt to shopping list');
      }
    }

    db.update(receipts)
      .set({
        status: 'done',
        extractionJson: JSON.stringify(extraction.result),
        warningsJson: JSON.stringify(finalWarnings),
        shoppingListId,
        updatedAt: nowIso(),
      })
      .where(eq(receipts.id, receiptId))
      .run();
  } catch (error) {
    const errorMessage =
      error instanceof ExtractionError ? error.userMessage : 'Ukjent feil under lesing';
    if (isReread && stage === 'matching') {
      // The new lines are already saved; only their products are missing.
      db.update(receipts)
        .set({
          status: 'done',
          warningsJson: JSON.stringify([...savedWarnings, 'MATCHING_FAILED']),
          updatedAt: nowIso(),
        })
        .where(eq(receipts.id, receiptId))
        .run();
    } else {
      // A failed re-read leaves the old lines in place, so the receipt stays `done` and keeps
      // counting; `error_message` says that the new reading did not happen.
      db.update(receipts)
        .set({ status: isReread ? 'done' : 'failed', errorMessage, updatedAt: nowIso() })
        .where(eq(receipts.id, receiptId))
        .run();
    }
    logger.error({ err: error, receiptId, attempts, stage }, 'Receipt processing failed');
  }
}

export function createReceiptProcessor(deps: ReceiptProcessorDeps): ReceiptProcessor {
  const queue: number[] = [];
  let active = false;
  let drainWaiters: Array<() => void> = [];

  function settleIfIdle(): void {
    if (active || queue.length > 0) {
      return;
    }
    const waiters = drainWaiters;
    drainWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }

  function runNext(): void {
    if (active) {
      return;
    }
    const nextId = queue.shift();
    if (nextId === undefined) {
      settleIfIdle();
      return;
    }
    active = true;
    processReceipt(deps, nextId)
      .catch((error: unknown) => {
        deps.logger.error({ err: error, receiptId: nextId }, 'Unexpected job runner error');
      })
      .finally(() => {
        active = false;
        runNext();
      });
  }

  return {
    enqueue(receiptId: number): void {
      queue.push(receiptId);
      runNext();
    },
    requeueUnfinished(): void {
      const unfinished = deps.db
        .select({ id: receipts.id })
        .from(receipts)
        .where(inArray(receipts.status, ['pending', 'processing']))
        .orderBy(receipts.id)
        .all();
      for (const row of unfinished) {
        queue.push(row.id);
      }
      runNext();
    },
    queueLength(): number {
      return queue.length + (active ? 1 : 0);
    },
    drain(): Promise<void> {
      return new Promise((resolve) => {
        if (!active && queue.length === 0) {
          resolve();
          return;
        }
        drainWaiters.push(resolve);
      });
    },
  };
}

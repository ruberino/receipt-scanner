import type { FastifyInstance } from 'fastify';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { patchReceiptSchema } from '../../shared/schemas.ts';
import { todayInOslo } from '../../shared/dates.ts';
import type { AppDatabase } from '../db/client.ts';
import { isUniqueViolation } from '../db/client.ts';
import { products, receiptImages, receiptLines, receipts, shoppingLists } from '../db/schema.ts';
import { findPossibleDuplicate, dateWarnings } from '../domain/extraction.ts';
import { matchLines, type MatchLinesWarning } from '../domain/matching.ts';
import { isImported } from '../domain/importReceipt.ts';
import { computeLineSum, TOTAL_MATCH_TOLERANCE_ORE } from '../domain/receiptWarnings.ts';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.ts';
import { normaliseImage } from '../lib/images.ts';

export type ReceiptsRouteOptions = {
  /** Same clock the job runner gets, so FUTURE_DATE recomputation is deterministic in tests. */
  now: () => Date;
};

const idParamsSchema = z.object({ id: z.coerce.number().int().positive() });
const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** What the household means by a receipt's date: the day it was bought, falling back to the day
 * it was uploaded while it is still `uploaded`/`failed` and has no `purchased_at` yet. `created_at`
 * is a UTC timestamp, so its first ten characters are its UTC date — close enough to order by,
 * and the row shows the Oslo date either way. `id` breaks ties, so a page never repeats a row. */
const receiptDateKey = sql`coalesce(${receipts.purchasedAt}, substr(${receipts.createdAt}, 1, 10))`;
const MATCHING_WARNINGS: readonly MatchLinesWarning[] = ['UNMATCHED_LINES', 'MATCHING_FAILED'];

/** `possible_duplicate_of` is `ON DELETE SET NULL`, so deleting the receipt a duplicate warning
 * points at leaves `POSSIBLE_DUPLICATE` behind with nothing to name, and the label interpolates the
 * null. The pointer is the warning: with no pointer the code is not reported. Reading it out here
 * covers every response shape and every row already stored, without a migration. No other warning
 * carries a foreign key, so no other warning gets this treatment (T41). */
function withoutDanglingDuplicate(
  warnings: string[],
  possibleDuplicateOf: number | null,
): string[] {
  if (possibleDuplicateOf !== null) {
    return warnings;
  }
  return warnings.filter((warning) => warning !== 'POSSIBLE_DUPLICATE');
}

/** Exported for the shopping list routes, which build a receipt summary for each linked receipt
 * (T39, ADR-0018). */
export function toReceiptSummary(receipt: typeof receipts.$inferSelect, lineCount: number) {
  return {
    id: receipt.id,
    status: receipt.status,
    storeName: receipt.storeName,
    purchasedAt: receipt.purchasedAt,
    totalOre: receipt.totalOre,
    lineCount,
    warnings: withoutDanglingDuplicate(
      JSON.parse(receipt.warningsJson) as string[],
      receipt.possibleDuplicateOf,
    ),
    errorMessage: receipt.errorMessage,
    possibleDuplicateOf: receipt.possibleDuplicateOf,
    reviewedAt: receipt.reviewedAt,
    createdAt: receipt.createdAt,
    updatedAt: receipt.updatedAt,
    shoppingListId: receipt.shoppingListId,
  };
}

/** The linked list's id and week for the receipt detail, or null (T39, ADR-0018). */
function loadShoppingListSummary(
  db: AppDatabase,
  shoppingListId: number | null,
): { id: number; weekStart: string } | null {
  if (shoppingListId === null) {
    return null;
  }
  const list = db
    .select({ id: shoppingLists.id, weekStart: shoppingLists.weekStart })
    .from(shoppingLists)
    .where(eq(shoppingLists.id, shoppingListId))
    .get();
  return list ?? null;
}

/** One `count(*) ... group by receipt_id` for however many receipts are asked about, instead of a
 * query per receipt. Exported for the shopping list routes (T39, ADR-0018). */
export function loadLineCounts(db: AppDatabase, receiptIds: number[]): Map<number, number> {
  if (receiptIds.length === 0) {
    return new Map();
  }
  const rows = db
    .select({ receiptId: receiptLines.receiptId, count: sql<number>`count(*)` })
    .from(receiptLines)
    .where(inArray(receiptLines.receiptId, receiptIds))
    .groupBy(receiptLines.receiptId)
    .all();
  return new Map(rows.map((row) => [row.receiptId, row.count]));
}

function loadLineCount(db: AppDatabase, receiptId: number): number {
  return loadLineCounts(db, [receiptId]).get(receiptId) ?? 0;
}

/** Selects the id only, so asking never loads the image bytes. */
function hasImage(db: AppDatabase, receiptId: number): boolean {
  const image = db
    .select({ receiptId: receiptImages.receiptId })
    .from(receiptImages)
    .where(eq(receiptImages.receiptId, receiptId))
    .get();
  return image !== undefined;
}

function buildReceiptDetail(app: FastifyInstance, receipt: typeof receipts.$inferSelect) {
  const lines = app.db
    .select({
      id: receiptLines.id,
      lineNo: receiptLines.lineNo,
      kind: receiptLines.kind,
      rawText: receiptLines.rawText,
      quantity: receiptLines.quantity,
      unit: receiptLines.unit,
      unitPriceOre: receiptLines.unitPriceOre,
      totalOre: receiptLines.totalOre,
      matchSource: receiptLines.matchSource,
      product: { id: products.id, name: products.name, category: products.category },
    })
    .from(receiptLines)
    .leftJoin(products, eq(receiptLines.productId, products.id))
    .where(eq(receiptLines.receiptId, receipt.id))
    .orderBy(receiptLines.lineNo)
    .all();

  return {
    ...toReceiptSummary(receipt, lines.length),
    imageUrl: `/api/receipts/${receipt.id}/image`,
    lines: lines.map((line) => ({
      ...line,
      product: line.product?.id == null ? null : line.product,
    })),
    shoppingList: loadShoppingListSummary(app.db, receipt.shoppingListId),
    hasImage: hasImage(app.db, receipt.id),
    imported: isImported(receipt.model),
  };
}

export default async function receiptsRoutes(
  app: FastifyInstance,
  options: ReceiptsRouteOptions,
): Promise<void> {
  app.post('/api/receipts', async (request, reply) => {
    const file = await request.file();
    if (!file) {
      throw new ValidationError('Ingen fil ble sendt');
    }

    // A file over config.maxUploadBytes makes @fastify/multipart throw a 413 here, which
    // appErrorFromHttpError (T02) maps to the documented PAYLOAD_TOO_LARGE body.
    const buffer = await file.toBuffer();
    const normalised = await normaliseImage(buffer);

    // A pre-check narrows the common case to a clean 409 without a failed insert in the log; the
    // unique index is still the source of truth for two identical uploads racing each other.
    const existingImage = app.db
      .select()
      .from(receiptImages)
      .where(eq(receiptImages.sha256, normalised.sha256))
      .get();
    if (existingImage) {
      throw new ConflictError('Denne kvitteringen er allerede skannet', {
        existingReceiptId: existingImage.receiptId,
      });
    }

    const now = new Date().toISOString();
    let receipt: typeof receipts.$inferSelect;
    try {
      receipt = app.sqlite.transaction(() => {
        const inserted = app.db
          .insert(receipts)
          .values({ status: 'uploaded', createdAt: now, updatedAt: now })
          .returning()
          .get();
        app.db
          .insert(receiptImages)
          .values({
            receiptId: inserted.id,
            mimeType: 'image/jpeg',
            bytes: normalised.bytes,
            width: normalised.width,
            height: normalised.height,
            sha256: normalised.sha256,
          })
          .run();
        return inserted;
      })();
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raceWinner = app.db
          .select()
          .from(receiptImages)
          .where(eq(receiptImages.sha256, normalised.sha256))
          .get();
        throw new ConflictError('Denne kvitteringen er allerede skannet', {
          existingReceiptId: raceWinner?.receiptId,
        });
      }
      throw error;
    }

    reply.status(201).send({ id: receipt.id });
  });

  app.get('/api/receipts', async (request) => {
    const query = listQuerySchema.parse(request.query);

    const rows = app.db
      .select()
      .from(receipts)
      .orderBy(desc(receiptDateKey), desc(receipts.id))
      .limit(query.limit)
      .offset(query.offset)
      .all();

    const lineCounts = loadLineCounts(
      app.db,
      rows.map((row) => row.id),
    );
    return rows.map((row) => toReceiptSummary(row, lineCounts.get(row.id) ?? 0));
  });

  app.get('/api/receipts/:id', async (request) => {
    const params = idParamsSchema.parse(request.params);

    const receipt = app.db.select().from(receipts).where(eq(receipts.id, params.id)).get();
    if (!receipt) {
      throw new NotFoundError();
    }

    return buildReceiptDetail(app, receipt);
  });

  app.patch('/api/receipts/:id', async (request) => {
    const params = idParamsSchema.parse(request.params);
    const body = patchReceiptSchema.parse(request.body);

    const receipt = app.db.select().from(receipts).where(eq(receipts.id, params.id)).get();
    if (!receipt) {
      throw new NotFoundError();
    }
    if (receipt.status !== 'done') {
      throw new ConflictError('Kvitteringen er ikke ferdig behandlet');
    }

    const nextStoreName = 'storeName' in body ? (body.storeName ?? null) : receipt.storeName;
    const nextPurchasedAt = body.purchasedAt ?? receipt.purchasedAt;
    const nextTotalOre = body.totalOre ?? receipt.totalOre;
    const recomputeChecks =
      body.storeName !== undefined || body.purchasedAt !== undefined || body.totalOre !== undefined;

    let warnings = JSON.parse(receipt.warningsJson) as string[];
    let possibleDuplicateOf = receipt.possibleDuplicateOf;

    if (body.storeName !== undefined) {
      warnings = warnings.filter((w) => w !== 'MISSING_STORE');
      if (nextStoreName === null) {
        warnings.push('MISSING_STORE');
      }
    }

    if (body.purchasedAt !== undefined) {
      warnings = warnings.filter(
        (w) => w !== 'MISSING_DATE' && w !== 'FUTURE_DATE' && w !== 'OLD_DATE',
      );
      const uploadDate = todayInOslo(new Date(receipt.createdAt));
      const found = dateWarnings(body.purchasedAt, todayInOslo(options.now()), uploadDate);
      // An imported date is exact, so its age says nothing about a misreading.
      warnings.push(...found.filter((w) => w !== 'OLD_DATE' || !isImported(receipt.model)));
    }

    if (recomputeChecks) {
      warnings = warnings.filter((w) => w !== 'TOTAL_MISMATCH' && w !== 'POSSIBLE_DUPLICATE');

      const lineSum = computeLineSum(app.db, params.id);
      if (nextTotalOre === null || Math.abs(lineSum - nextTotalOre) > TOTAL_MATCH_TOLERANCE_ORE) {
        warnings.push('TOTAL_MISMATCH');
      }

      possibleDuplicateOf =
        nextPurchasedAt !== null && nextTotalOre !== null
          ? findPossibleDuplicate(app.db, params.id, nextStoreName, nextPurchasedAt, nextTotalOre)
          : null;
      if (possibleDuplicateOf !== null) {
        warnings.push('POSSIBLE_DUPLICATE');
      }
    }

    if (body.shoppingListId !== undefined && body.shoppingListId !== null) {
      const list = app.db
        .select({ id: shoppingLists.id })
        .from(shoppingLists)
        .where(eq(shoppingLists.id, body.shoppingListId))
        .get();
      if (!list) {
        throw new NotFoundError('Handlelisten finnes ikke');
      }
    }
    const nextShoppingListId =
      body.shoppingListId !== undefined ? body.shoppingListId : receipt.shoppingListId;

    const now = new Date().toISOString();
    const updated = app.db
      .update(receipts)
      .set({
        storeName: nextStoreName,
        purchasedAt: nextPurchasedAt,
        totalOre: nextTotalOre,
        warningsJson: JSON.stringify(warnings),
        possibleDuplicateOf,
        reviewedAt: body.reviewed === true ? now : receipt.reviewedAt,
        shoppingListId: nextShoppingListId,
        updatedAt: now,
      })
      .where(eq(receipts.id, params.id))
      .returning()
      .get();

    return buildReceiptDetail(app, updated);
  });

  app.delete('/api/receipts/:id', async (request, reply) => {
    const params = idParamsSchema.parse(request.params);

    const receipt = app.db.select().from(receipts).where(eq(receipts.id, params.id)).get();
    if (!receipt) {
      throw new NotFoundError();
    }

    // Clearing the referring rows has to happen before the delete: afterwards SQLite has already
    // nulled their `possible_duplicate_of` and they can no longer be found. One transaction, so a
    // crash cannot drop the receipt and leave the warning standing (T41).
    // receipt_images and receipt_lines cascade via their foreign keys (architecture.md section 6).
    app.sqlite.transaction(() => {
      const now = new Date().toISOString();
      const referring = app.db
        .select()
        .from(receipts)
        .where(eq(receipts.possibleDuplicateOf, params.id))
        .all();
      for (const other of referring) {
        const warnings = (JSON.parse(other.warningsJson) as string[]).filter(
          (warning) => warning !== 'POSSIBLE_DUPLICATE',
        );
        app.db
          .update(receipts)
          .set({ warningsJson: JSON.stringify(warnings), updatedAt: now })
          .where(eq(receipts.id, other.id))
          .run();
      }
      app.db.delete(receipts).where(eq(receipts.id, params.id)).run();
    })();

    reply.status(204).send();
  });

  app.post('/api/receipts/:id/scan', async (request, reply) => {
    const params = idParamsSchema.parse(request.params);

    const receipt = app.db.select().from(receipts).where(eq(receipts.id, params.id)).get();
    if (!receipt) {
      throw new NotFoundError();
    }
    if (receipt.status === 'pending' || receipt.status === 'processing') {
      throw new ConflictError('Kvitteringen kan ikke skannes nå');
    }
    if (isImported(receipt.model)) {
      throw new ConflictError('En importert kvittering kan ikke leses på nytt');
    }
    if (receipt.status === 'done' && !hasImage(app.db, params.id)) {
      throw new ConflictError('Kvitteringen har ikke noe bilde å lese');
    }

    const now = new Date().toISOString();
    const updated = app.db
      .update(receipts)
      .set({ status: 'pending', errorMessage: null, updatedAt: now })
      .where(eq(receipts.id, params.id))
      .returning()
      .get();

    app.receiptProcessor.enqueue(params.id);

    reply.status(202).send(toReceiptSummary(updated, loadLineCount(app.db, params.id)));
  });

  app.post('/api/receipts/:id/rematch', async (request) => {
    const params = idParamsSchema.parse(request.params);

    const receipt = app.db.select().from(receipts).where(eq(receipts.id, params.id)).get();
    if (!receipt) {
      throw new NotFoundError();
    }
    if (receipt.status !== 'done') {
      throw new ConflictError('Kvitteringen er ikke ferdig behandlet');
    }

    const matched = await matchLines({
      db: app.db,
      sqlite: app.sqlite,
      llm: app.llm,
      logger: request.log,
      receiptId: params.id,
    });

    const keptWarnings = (JSON.parse(receipt.warningsJson) as string[]).filter(
      (warning) => !MATCHING_WARNINGS.includes(warning as MatchLinesWarning),
    );
    app.db
      .update(receipts)
      .set({
        warningsJson: JSON.stringify([...keptWarnings, ...matched.warnings]),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(receipts.id, params.id))
      .run();

    const updatedReceipt = app.db.select().from(receipts).where(eq(receipts.id, params.id)).get();
    return buildReceiptDetail(app, updatedReceipt!);
  });

  app.get('/api/receipts/:id/image', async (request, reply) => {
    const params = idParamsSchema.parse(request.params);

    const image = app.db
      .select()
      .from(receiptImages)
      .where(eq(receiptImages.receiptId, params.id))
      .get();
    if (!image) {
      throw new NotFoundError();
    }

    reply.header('Cache-Control', 'private, max-age=86400');
    reply.type(image.mimeType);
    return image.bytes;
  });
}

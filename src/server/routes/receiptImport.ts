import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { todayInOslo } from '../../shared/dates.ts';
import { importReceiptSchema } from '../../shared/schemas.ts';
import { receiptImages, receiptLines, receipts } from '../db/schema.ts';
import { applyExtraction, findPossibleDuplicate } from '../domain/extraction.ts';
import { findImportedReceipt, importMarkers } from '../domain/importReceipt.ts';
import { matchLines, type MatchLinesWarning } from '../domain/matching.ts';
import { findTripList } from '../domain/tripLink.ts';
import { loadRecentDoneListCandidates } from '../jobs/receiptProcessor.ts';
import { ConflictError, PayloadTooLargeError, ValidationError } from '../lib/errors.ts';
import { normaliseImage } from '../lib/images.ts';

export type ReceiptImportRouteOptions = {
  now: () => Date;
  maxUploadBytes: number;
};

/** Room for the lines and the other fields beside the base64 image. */
const JSON_OVERHEAD_BYTES = 256 * 1024;

const MATCHING_WARNINGS: readonly string[] = [
  'UNMATCHED_LINES',
  'MATCHING_FAILED',
] satisfies MatchLinesWarning[];

/** Matches the stored lines and replaces the matching warnings with the outcome. The receipt is
 * kept whatever happens, and other warnings the household changed meanwhile are left alone. */
async function matchImported(
  app: FastifyInstance,
  receiptId: number,
  logger: FastifyBaseLogger,
): Promise<void> {
  let warnings: MatchLinesWarning[];
  try {
    const { db, sqlite, llm } = app;
    warnings = (await matchLines({ db, sqlite, llm, logger, receiptId })).warnings;
  } catch (error) {
    logger.error({ err: error, receiptId, stage: 'matching' }, 'Product matching failed');
    warnings = ['MATCHING_FAILED'];
  }

  const receipt = app.db.select().from(receipts).where(eq(receipts.id, receiptId)).get();
  if (!receipt) {
    return;
  }
  const kept = (JSON.parse(receipt.warningsJson) as string[]).filter(
    (warning) => !MATCHING_WARNINGS.includes(warning),
  );
  app.db
    .update(receipts)
    .set({
      warningsJson: JSON.stringify([...kept, ...warnings]),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(receipts.id, receiptId))
    .run();
}

export default async function receiptImportRoutes(
  app: FastifyInstance,
  options: ReceiptImportRouteOptions,
): Promise<void> {
  const bodyLimit = Math.ceil((options.maxUploadBytes * 4) / 3) + JSON_OVERHEAD_BYTES;

  app.post('/api/receipts/import', { bodyLimit }, async (request, reply) => {
    const { source, ref, imageBase64, ...extraction } = importReceiptSchema.parse(request.body);

    const today = todayInOslo(options.now());
    if (extraction.purchasedAt > today) {
      throw new ValidationError('Kjøpsdatoen kan ikke være i fremtiden');
    }
    const applied = applyExtraction(extraction, today);
    const lineSumOre = applied.lines.reduce((sum, line) => sum + line.totalOre, 0);
    if (Math.abs(lineSumOre - applied.totalOre) > 1) {
      throw new ValidationError('Summen av linjene stemmer ikke med totalen');
    }

    let image: Awaited<ReturnType<typeof normaliseImage>> | undefined;
    if (imageBase64 !== undefined) {
      const bytes = Buffer.from(imageBase64, 'base64');
      if (bytes.length > options.maxUploadBytes) {
        throw new PayloadTooLargeError();
      }
      image = await normaliseImage(bytes);
    }

    // Looking and inserting run without an await in between, so two calls with the same ref
    // cannot both insert.
    const stored = app.sqlite.transaction(() => {
      const existingId = findImportedReceipt(app.db, {
        source,
        ref,
        storeName: extraction.storeName,
        purchasedAt: applied.purchasedAt,
        totalOre: applied.totalOre,
      });
      if (existingId !== null) {
        return { status: 'exists' as const, id: existingId };
      }

      if (image) {
        const taken = app.db
          .select({ receiptId: receiptImages.receiptId })
          .from(receiptImages)
          .where(eq(receiptImages.sha256, image.sha256))
          .get();
        if (taken) {
          throw new ConflictError('Bildet hører allerede til en annen kvittering', {
            existingReceiptId: taken.receiptId,
          });
        }
      }

      const now = new Date().toISOString();
      const shoppingListId = findTripList(
        applied.purchasedAt,
        // Counted from the purchase, not from today: an import can come a week later.
        loadRecentDoneListCandidates(app.db, new Date(applied.purchasedAt)),
      );
      const { id } = app.db
        .insert(receipts)
        .values({
          status: 'done',
          storeName: applied.storeName,
          purchasedAt: applied.purchasedAt,
          totalOre: applied.totalOre,
          extractionJson: JSON.stringify(extraction),
          ...importMarkers(source, ref),
          reviewedAt: now,
          shoppingListId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: receipts.id })
        .get();

      const duplicateOf = findPossibleDuplicate(
        app.db,
        id,
        applied.storeName,
        applied.purchasedAt,
        applied.totalOre,
      );
      // The warnings of a reading do not apply: the lines were just checked against the total and
      // the date is exact. `UNMATCHED_LINES` is true until matching has run, and offers a retry if
      // it never does.
      const warnings = [...(duplicateOf === null ? [] : ['POSSIBLE_DUPLICATE']), 'UNMATCHED_LINES'];
      app.db
        .update(receipts)
        .set({ warningsJson: JSON.stringify(warnings), possibleDuplicateOf: duplicateOf })
        .where(eq(receipts.id, id))
        .run();

      for (const line of applied.lines) {
        app.db
          .insert(receiptLines)
          .values({ ...line, receiptId: id, createdAt: now })
          .run();
      }
      if (image) {
        const { bytes, width, height, sha256 } = image;
        app.db
          .insert(receiptImages)
          .values({ receiptId: id, mimeType: 'image/jpeg', bytes, width, height, sha256 })
          .run();
      }
      return { status: 'created' as const, id };
    })();

    if (stored.status === 'exists') {
      return stored;
    }

    request.log.info({ receiptId: stored.id, source }, 'Imported receipt');
    await matchImported(app, stored.id, request.log);
    reply.status(201);
    return { id: stored.id };
  });
}

import type { ExtractionResult } from '../llm/extractReceipt.ts';
import { applyExtraction } from './extraction.ts';

export type CurrentReceiptFields = {
  storeName: string | null;
  purchasedAt: string | null;
  totalOre: number | null;
  warnings: string[];
  /** The model's previous reading, which the columns equal until the household edits them. */
  previous: ExtractionResult;
};

export type MergedReading = {
  result: ExtractionResult;
  /** The kept date is the scan date an earlier reading assumed, so it still needs the warning. */
  dateStillAssumed: boolean;
};

/**
 * Puts what must survive a re-read into the new reading, before `applyExtraction` derives fields
 * and warnings from it: a store name, date or total the household changed, and a store name or
 * date the new reading did not find.
 */
export function keepHandEdits(
  reading: ExtractionResult,
  current: CurrentReceiptFields,
): MergedReading {
  const { previous, storeName, purchasedAt, totalOre } = current;
  const result = { ...reading };
  const dateAssumed = current.warnings.includes('MISSING_DATE');

  const storeEdited = storeName !== previous.storeName;
  if (storeEdited || reading.storeName === null) {
    result.storeName = storeName;
  }

  const dateEdited = previous.purchasedAt ? purchasedAt !== previous.purchasedAt : !dateAssumed;
  const keepDate = purchasedAt !== null && (dateEdited || reading.purchasedAt === null);
  if (keepDate) {
    result.purchasedAt = purchasedAt;
  }

  if (totalOre !== null) {
    // The scan date only affects the date warnings, which are not read here.
    const readTotalOre = applyExtraction(previous, purchasedAt ?? '1970-01-01').totalOre;
    if (totalOre !== readTotalOre) {
      result.total = totalOre / 100;
    }
  }

  return { result, dateStillAssumed: keepDate && dateAssumed };
}

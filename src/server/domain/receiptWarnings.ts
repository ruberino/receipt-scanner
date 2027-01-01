import { and, eq, isNull } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.ts';
import { receiptLines, receipts } from '../db/schema.ts';
import { isImported } from './importReceipt.ts';

/** Kinds that count toward a scanned receipt's line sum for TOTAL_MISMATCH. */
const LINE_SUM_KINDS: readonly string[] = ['item', 'discount', 'deposit'];

export const TOTAL_MATCH_TOLERANCE_ORE = 100;

/** Line sum for the total-mismatch check: item, discount and deposit lines, and for an imported
 * receipt every line, since its `other` lines are fees that were paid (ADR-0026). */
export function computeLineSum(db: AppDatabase, receiptId: number): number {
  const receipt = db
    .select({ model: receipts.model })
    .from(receipts)
    .where(eq(receipts.id, receiptId))
    .get();
  const imported = isImported(receipt?.model ?? null);

  return db
    .select({ kind: receiptLines.kind, totalOre: receiptLines.totalOre })
    .from(receiptLines)
    .where(eq(receiptLines.receiptId, receiptId))
    .all()
    .filter((line) => imported || LINE_SUM_KINDS.includes(line.kind))
    .reduce((sum, line) => sum + line.totalOre, 0);
}

/** Whether any item line on the receipt still has no product, for the UNMATCHED_LINES check. */
export function hasUnmatchedItemLine(db: AppDatabase, receiptId: number): boolean {
  const row = db
    .select({ id: receiptLines.id })
    .from(receiptLines)
    .where(
      and(
        eq(receiptLines.receiptId, receiptId),
        eq(receiptLines.kind, 'item'),
        isNull(receiptLines.productId),
      ),
    )
    .get();
  return row !== undefined;
}

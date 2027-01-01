import { and, between, eq, notLike, or, isNull } from 'drizzle-orm';
import { normalizeText } from '../../shared/normalize.ts';
import type { AppDatabase } from '../db/client.ts';
import { receipts } from '../db/schema.ts';

const MODEL_PREFIX = 'import-';

/** How an imported receipt is marked; rows imported with SQL before the endpoint look the same. */
export function importMarkers(source: string, ref: string) {
  return { model: `${MODEL_PREFIX}${source}`, rawResponse: JSON.stringify({ kilde: source, ref }) };
}

export function isImported(model: string | null): boolean {
  return model?.startsWith(MODEL_PREFIX) ?? false;
}

function chainOf(storeName: string): string {
  return normalizeText(storeName).split(' ')[0] ?? '';
}

export type ImportedPurchase = {
  source: string;
  ref: string;
  storeName: string;
  purchasedAt: string;
  totalOre: number;
};

/**
 * The receipt that already holds this purchase, or null: the same source and ref, else a done
 * receipt that is not an import itself, with the same date, chain and total within 1 øre
 * (ADR-0026).
 */
export function findImportedReceipt(db: AppDatabase, purchase: ImportedPurchase): number | null {
  const { model } = importMarkers(purchase.source, purchase.ref);
  const sameRef = db
    .select({ id: receipts.id, rawResponse: receipts.rawResponse })
    .from(receipts)
    .where(eq(receipts.model, model))
    .all()
    .find((row) => (JSON.parse(row.rawResponse ?? '{}') as { ref?: unknown }).ref === purchase.ref);
  if (sameRef) {
    return sameRef.id;
  }

  const chain = chainOf(purchase.storeName);
  const photographed = db
    .select({ id: receipts.id, storeName: receipts.storeName })
    .from(receipts)
    .where(
      and(
        eq(receipts.status, 'done'),
        eq(receipts.purchasedAt, purchase.purchasedAt),
        between(receipts.totalOre, purchase.totalOre - 1, purchase.totalOre + 1),
        or(isNull(receipts.model), notLike(receipts.model, `${MODEL_PREFIX}%`)),
      ),
    )
    .all()
    .find((row) => chain !== '' && row.storeName !== null && chainOf(row.storeName) === chain);
  return photographed?.id ?? null;
}

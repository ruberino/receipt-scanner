import { and, eq, or } from 'drizzle-orm';
import { addDays } from '../../shared/dates.ts';
import { RECEIPT_CHAINS, type ReceiptPrice } from '../../shared/priceCheck.ts';
import type { AppDatabase } from '../db/client.ts';
import { products, receiptLines, receipts } from '../db/schema.ts';

const MAX_AGE_DAYS = 120;

const CHAINS = RECEIPT_CHAINS.map((store) => ({
  store,
  startsName: new RegExp(`^${store}(?![\\p{L}\\p{N}])`, 'iu'),
}));

type Line = {
  id: number;
  productId: number;
  store: string | null;
  date: string | null;
  unit: string | null;
  quantity: number;
  unitPriceOre: number | null;
};

/** The item lines of a group (ADR-0019) and of `productId`, except a suppressed sibling's. */
function groupLines(db: AppDatabase, groupId: number, productId: number): Line[] {
  return db
    .select({
      id: receiptLines.id,
      productId: products.id,
      store: receipts.storeName,
      date: receipts.purchasedAt,
      unit: receiptLines.unit,
      quantity: receiptLines.quantity,
      unitPriceOre: receiptLines.unitPriceOre,
    })
    .from(receiptLines)
    .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
    .innerJoin(products, eq(products.id, receiptLines.productId))
    .where(
      and(
        eq(receipts.status, 'done'),
        eq(receiptLines.kind, 'item'),
        or(
          eq(products.id, productId),
          eq(products.id, groupId),
          and(eq(products.parentId, groupId), eq(products.suppressed, 0)),
        ),
      ),
    )
    .all();
}

/**
 * What the household last paid per piece in each receipt chain (ADR-0024): for the product itself
 * when it is a variant, else for the variant of its group bought most often. `approximate` when
 * the product paid for is not `askedProductId`.
 */
export function receiptPrices(
  db: AppDatabase,
  productId: number,
  askedProductId: number,
  today: string,
): ReceiptPrice[] {
  const own = db.select().from(products).where(eq(products.id, productId)).get();
  const parentId = own?.parentId ?? null;
  const ownVariant = parentId === null ? null : productId;
  const lines = groupLines(db, parentId ?? productId, productId);
  const bought = new Map<number, number>();
  for (const line of lines) {
    bought.set(line.productId, (bought.get(line.productId) ?? 0) + 1);
  }
  const oldest = addDays(today, -MAX_AGE_DAYS);

  return CHAINS.flatMap(({ store, startsName }) => {
    const [best] = lines
      .flatMap(({ date, unitPriceOre, ...line }) =>
        startsName.test(line.store ?? '') &&
        (line.unit ?? 'stk') === 'stk' &&
        Number.isInteger(line.quantity) &&
        date !== null &&
        date >= oldest &&
        date <= today &&
        unitPriceOre !== null &&
        unitPriceOre > 0
          ? [{ ...line, date, unitPriceOre }]
          : [],
      )
      .sort(
        (a, b) =>
          Number(b.productId === ownVariant) - Number(a.productId === ownVariant) ||
          (bought.get(b.productId) ?? 0) - (bought.get(a.productId) ?? 0) ||
          b.date.localeCompare(a.date) ||
          b.id - a.id,
      );
    return best
      ? [
          {
            store,
            ore: best.unitPriceOre,
            date: best.date,
            approximate: best.productId !== askedProductId,
          },
        ]
      : [];
  });
}

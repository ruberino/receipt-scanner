import { and, eq, inArray } from 'drizzle-orm';
import { diffDays } from '../../shared/dates.ts';
import type { AppDatabase } from '../db/client.ts';
import { products, receiptLines, receipts } from '../db/schema.ts';
import { foldHistories, type ProductGroupParent } from './productGroups.ts';

export type ProductStats = {
  timesBought: number;
  lastBought: string | null;
  medianIntervalDays: number | null;
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2
    : (sorted[mid] as number);
}

/** timesBought is the count of distinct purchase dates; medianIntervalDays needs at least two. */
export function computeProductStats(purchaseDates: string[]): ProductStats {
  const distinctDates = [...new Set(purchaseDates)].sort();
  if (distinctDates.length === 0) {
    return { timesBought: 0, lastBought: null, medianIntervalDays: null };
  }

  const gaps: number[] = [];
  for (let i = 1; i < distinctDates.length; i += 1) {
    gaps.push(diffDays(distinctDates[i - 1] as string, distinctDates[i] as string));
  }

  return {
    timesBought: distinctDates.length,
    lastBought: distinctDates[distinctDates.length - 1] as string,
    medianIntervalDays: gaps.length > 0 ? median(gaps) : null,
  };
}

/**
 * One query for every product's purchase dates, for a product list instead of one query each.
 * With `parentOf` (T40, ADR-0019), a parent's entry is the group's folded stats — its own
 * purchases plus every child's, even when the parent has none of its own — while a child keeps
 * its own entry unchanged; an ungrouped product is unaffected either way.
 */
export function loadProductStatsMap(
  db: AppDatabase,
  parentOf: ReadonlyMap<number, number> = new Map(),
): Map<number, ProductStats> {
  const rows = db
    .select({ productId: receiptLines.productId, date: receipts.purchasedAt })
    .from(receiptLines)
    .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
    .where(and(eq(receipts.status, 'done'), eq(receiptLines.kind, 'item')))
    .all();

  const datesByProduct = new Map<number, string[]>();
  const foldedDatesByFoldKey = new Map<number, string[]>();
  for (const row of rows) {
    if (row.productId === null) {
      continue;
    }
    const date = row.date as string;
    const dates = datesByProduct.get(row.productId) ?? [];
    dates.push(date);
    datesByProduct.set(row.productId, dates);

    const foldKey = parentOf.get(row.productId) ?? row.productId;
    const foldedDates = foldedDatesByFoldKey.get(foldKey) ?? [];
    foldedDates.push(date);
    foldedDatesByFoldKey.set(foldKey, foldedDates);
  }

  const statsByProduct = new Map<number, ProductStats>();
  for (const [productId, dates] of datesByProduct) {
    statsByProduct.set(productId, computeProductStats(dates));
  }
  // Overwrites a parent's own-only entry above with the group's folded one (and adds an entry for
  // a parent with no purchases of its own); a child is never a fold key, so its own entry stands.
  for (const [foldKey, dates] of foldedDatesByFoldKey) {
    statsByProduct.set(foldKey, computeProductStats(dates));
  }
  return statsByProduct;
}

export function loadProductStats(db: AppDatabase, productId: number): ProductStats {
  const rows = db
    .select({ date: receipts.purchasedAt })
    .from(receiptLines)
    .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
    .where(
      and(
        eq(receiptLines.productId, productId),
        eq(receipts.status, 'done'),
        eq(receiptLines.kind, 'item'),
      ),
    )
    .all();
  return computeProductStats(rows.map((row) => row.date as string));
}

export type ProductPurchase = { date: string; quantity: number; unit: 'stk' | 'kg' | 'l' | null };

/** What purchases are summed by: a receipt date and a unit, so kg and stk are never added
 * together. A missing unit prints as `stk` and counts as it. */
export function purchaseKey(purchase: Pick<ProductPurchase, 'date' | 'unit'>): string {
  return `${purchase.date}|${purchase.unit ?? 'stk'}`;
}

export type ProductHistory = {
  productId: number;
  name: string;
  category: string | null;
  suppressed: boolean;
  purchases: ProductPurchase[];
  /** Names of the children folded into this row (T40, ADR-0019), sorted `nb`; empty for an
   * ungrouped product or for a row from `loadProductHistoriesUnfolded`. */
  variants: string[];
};

/** `products.id -> parentId` for every grouped product, and the product rows for every parent
 * referenced, needed by `foldHistories` to build a row for a parent with no purchases of its own. */
function loadParentInfo(db: AppDatabase): {
  parentOf: Map<number, number>;
  parents: ProductGroupParent[];
} {
  const rows = db.select({ id: products.id, parentId: products.parentId }).from(products).all();
  const parentOf = new Map<number, number>();
  const parentIds = new Set<number>();
  for (const row of rows) {
    if (row.parentId !== null) {
      parentOf.set(row.id, row.parentId);
      parentIds.add(row.parentId);
    }
  }
  if (parentIds.size === 0) {
    return { parentOf, parents: [] };
  }
  const parentRows = db
    .select({
      id: products.id,
      name: products.name,
      category: products.category,
      suppressed: products.suppressed,
    })
    .from(products)
    .where(inArray(products.id, [...parentIds]))
    .all();
  return {
    parentOf,
    parents: parentRows.map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category,
      suppressed: row.suppressed === 1,
    })),
  };
}

/**
 * Purchase history per product, purchases aggregated per receipt date and unit (quantities summed), from
 * `done` receipts' `item` lines only, folded so a variant's purchases count under its parent (T40,
 * ADR-0019). Used by the suggestion engine (T12), `refresh` and the AI proposal context; only
 * includes products with at least one such purchase, which is exactly what `computeSuggestions`'s
 * `n < 2` rule needs.
 */
export function loadProductHistories(db: AppDatabase): ProductHistory[] {
  const unfolded = loadProductHistoriesUnfolded(db);
  const { parentOf, parents } = loadParentInfo(db);
  if (parentOf.size === 0) {
    return unfolded;
  }
  return foldHistories(unfolded, parentOf, parents);
}

/** The raw, unfolded history per product (T40, ADR-0019): for the places that need a variant's
 * own purchases rather than the group's, such as a parent's product page. */
export function loadProductHistoriesUnfolded(db: AppDatabase): ProductHistory[] {
  const rows = db
    .select({
      productId: products.id,
      name: products.name,
      category: products.category,
      suppressed: products.suppressed,
      date: receipts.purchasedAt,
      quantity: receiptLines.quantity,
      unit: receiptLines.unit,
    })
    .from(receiptLines)
    .innerJoin(products, eq(products.id, receiptLines.productId))
    .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
    .where(and(eq(receipts.status, 'done'), eq(receiptLines.kind, 'item')))
    .all();

  const byProduct = new Map<
    number,
    {
      name: string;
      category: string | null;
      suppressed: boolean;
      byDate: Map<string, ProductPurchase>;
    }
  >();

  for (const row of rows) {
    let entry = byProduct.get(row.productId);
    if (!entry) {
      entry = {
        name: row.name,
        category: row.category,
        suppressed: row.suppressed === 1,
        byDate: new Map(),
      };
      byProduct.set(row.productId, entry);
    }
    const date = row.date as string;
    const key = purchaseKey({ date, unit: row.unit as ProductPurchase['unit'] });
    const existing = entry.byDate.get(key);
    if (existing) {
      existing.quantity += row.quantity;
    } else {
      entry.byDate.set(key, {
        date,
        quantity: row.quantity,
        unit: row.unit as ProductPurchase['unit'],
      });
    }
  }

  return [...byProduct.entries()].map(([productId, entry]) => ({
    productId,
    name: entry.name,
    category: entry.category,
    suppressed: entry.suppressed,
    purchases: [...entry.byDate.values()],
    variants: [],
  }));
}

/** A date after today is a misread receipt, and must not count as the last time something was
 * bought. */
export function dropFuturePurchases(histories: ProductHistory[], today: string): ProductHistory[] {
  return histories
    .map((history) => ({
      ...history,
      purchases: history.purchases.filter((purchase) => purchase.date <= today),
    }))
    .filter((history) => history.purchases.length > 0);
}

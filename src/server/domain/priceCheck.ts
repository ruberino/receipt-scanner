import { and, eq, or } from 'drizzle-orm';
import { normalizeText } from '../../shared/normalize.ts';
import { PRICE_STORES, type PriceCheck, type PriceStore } from '../../shared/priceCheck.ts';
import type { AppDatabase } from '../db/client.ts';
import { products, receiptLines, receipts } from '../db/schema.ts';
import {
  PRICE_BASKET_LIMIT,
  type BasketProduct,
  type PriceHit,
  type PriceService,
} from '../lib/priceService.ts';

const PARALLEL_SEARCHES = 4;
const SEARCH_LIMIT_MS = 30_000;
const TOTAL_LIMIT_MS = 45_000;
const RECEIPT_TEXTS_TRIED = 3;
/** A store with fewer hits than this share of the best store's would shrink the comparison for all. */
const COMPARABLE_SHARE = 0.5;
const LAST = Number.MAX_SAFE_INTEGER;
/** After the number: a size ("500 g") or a pack size ("6-pk", "4x125 g"), not how many to buy. */
const SIZE = /^(kg|g|gram|hg|ml|cl|dl|l|liter|-?\s*(pk|pack|pakning)|[x×]\s*\d+)\b/i;

export type PriceCheckItem = {
  id: number;
  productId: number | null;
  name: string;
  quantityText: string | null;
};

type Found = { ean: string; approximate: boolean };

/** "2 stk" → 2. A size such as "500 g" or "6-pk" is not a number of things, so it counts as one. */
export function parseQuantity(quantityText: string | null): number {
  const match = /^\s*(\d{1,2})(?![\d.,])\s*(.*)$/.exec(quantityText ?? '');
  if (!match || SIZE.test(match[2] ?? '')) {
    return 1;
  }
  return Math.max(1, Number(match[1]));
}

/**
 * The receipt texts the household has bought the product as most often, ties by the latest purchase.
 * A group counts its variants' lines too (ADR-0019), except a suppressed variant's.
 */
function commonReceiptTexts(db: AppDatabase, productId: number): string[] {
  const rows = db
    .select({ rawText: receiptLines.rawText, date: receipts.purchasedAt })
    .from(receiptLines)
    .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
    .innerJoin(products, eq(products.id, receiptLines.productId))
    .where(
      and(
        eq(receipts.status, 'done'),
        eq(receiptLines.kind, 'item'),
        or(
          eq(products.id, productId),
          and(eq(products.parentId, productId), eq(products.suppressed, 0)),
        ),
      ),
    )
    .all();

  const texts = new Map<string, { rawText: string; count: number; last: string }>();
  for (const row of rows) {
    const key = normalizeText(row.rawText);
    const date = row.date ?? '';
    const entry = texts.get(key) ?? { rawText: row.rawText, count: 0, last: '' };
    entry.count += 1;
    if (date >= entry.last) {
      entry.rawText = row.rawText;
      entry.last = date;
    }
    texts.set(key, entry);
  }

  return [...texts.values()]
    .sort((a, b) => b.count - a.count || b.last.localeCompare(a.last))
    .slice(0, RECEIPT_TEXTS_TRIED)
    .map((text) => text.rawText);
}

async function findProduct(
  search: (query: string) => Promise<PriceHit[]>,
  receiptTexts: string[],
  itemName: string,
): Promise<Found | null> {
  for (const [index, receiptText] of receiptTexts.entries()) {
    const wanted = normalizeText(receiptText);
    const exact = (await search(receiptText)).find((hit) => normalizeText(hit.navn) === wanted);
    if (exact) {
      return { ean: exact.ean, approximate: index > 0 };
    }
  }
  const [top] = await search(itemName);
  return top ? { ean: top.ean, approximate: true } : null;
}

async function mapInParallel<T, R>(values: T[], limit: number, job: (value: T) => Promise<R>) {
  const results: R[] = new Array<R>(values.length);
  let next = 0;
  async function worker() {
    while (next < values.length) {
      const index = next;
      next += 1;
      results[index] = await job(values[index] as T);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return results;
}

function chunk<T>(values: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, (index + 1) * size),
  );
}

type PricedProduct = Extract<BasketProduct, { priser: unknown }>;

function toOre(price: PricedProduct['priser'][PriceStore]): number | null {
  return price !== null && 'pris' in price ? Math.round(price.pris * 100) : null;
}

function summarise(items: PriceCheck['items']) {
  const countable = items.flatMap((item) =>
    item.match && !item.match.byWeight
      ? [{ quantity: item.quantity, prices: item.match.prices }]
      : [],
  );
  const counts = PRICE_STORES.map((store) => ({
    store,
    itemCount: countable.filter((item) => item.prices[store] !== null).length,
  })).filter(({ itemCount }) => itemCount > 0);
  const enough = Math.max(0, ...counts.map(({ itemCount }) => itemCount)) * COMPARABLE_SHARE;
  const isCompared = (itemCount: number) => itemCount >= enough;
  const compared = counts.filter(({ itemCount }) => isCompared(itemCount));
  const comparable = countable.filter((item) =>
    compared.every(({ store }) => item.prices[store] !== null),
  );
  const sum = (rows: typeof countable, store: PriceStore) =>
    rows.reduce((total, row) => total + (row.prices[store] ?? 0) * row.quantity, 0);

  const stores = counts
    .map(({ store, itemCount }) => ({
      store,
      comparableOre: isCompared(itemCount) ? sum(comparable, store) : null,
      totalOre: sum(countable, store),
      itemCount,
    }))
    .sort((a, b) => (a.comparableOre ?? LAST) - (b.comparableOre ?? LAST));

  return { stores, comparableCount: compared.length === 0 ? 0 : comparable.length };
}

/**
 * What the unchecked items of a list cost per store (ADR-0022). Throws when the price service
 * cannot be used at all; a single failed search only marks the result `incomplete`.
 */
export async function checkPrices(
  db: AppDatabase,
  service: PriceService,
  items: PriceCheckItem[],
): Promise<PriceCheck> {
  const totalSignal = AbortSignal.timeout(TOTAL_LIMIT_MS);
  const searchSignal = AbortSignal.timeout(SEARCH_LIMIT_MS);
  let searches = 0;
  const failures: unknown[] = [];
  const search = async (query: string) => {
    searches += 1;
    try {
      return await service.search(query, searchSignal);
    } catch (error) {
      failures.push(error);
      throw error;
    }
  };

  const found = await mapInParallel(items, PARALLEL_SEARCHES, async (item) => {
    const receiptTexts = item.productId === null ? [] : commonReceiptTexts(db, item.productId);
    // A failure is recorded by `search`; the item is then reported without a price.
    return findProduct(search, receiptTexts, item.name).catch(() => null);
  });
  if (searches > 0 && failures.length === searches) {
    throw failures[0];
  }

  const eans = [...new Set(found.flatMap((hit) => (hit ? [hit.ean] : [])))];
  const priced = new Map<string, PricedProduct>();
  let incomplete = failures.length > 0;
  for (const batch of chunk(eans, PRICE_BASKET_LIMIT)) {
    for (const product of await service.basket(batch, totalSignal)) {
      if ('priser' in product) {
        priced.set(product.ean, product);
        incomplete ||= Object.values(product.priser).some((price) => price && 'feil' in price);
      } else {
        incomplete = true;
      }
    }
  }

  const resultItems: PriceCheck['items'] = items.map((item, index) => {
    const hit = found[index];
    const product = hit ? priced.get(hit.ean) : undefined;
    return {
      itemId: item.id,
      name: item.name,
      quantity: parseQuantity(item.quantityText),
      match:
        hit && product
          ? {
              name: product.navn,
              approximate: hit.approximate,
              byWeight: product.vekt,
              prices: {
                Oda: toOre(product.priser.Oda),
                Meny: toOre(product.priser.Meny),
                Spar: toOre(product.priser.Spar),
                Joker: toOre(product.priser.Joker),
              },
            }
          : null,
    };
  });

  return {
    itemCount: items.length,
    incomplete,
    items: resultItems,
    ...summarise(resultItems),
  };
}

import { and, eq, gt, isNotNull } from 'drizzle-orm';
import { addDays, diffDays } from '../../shared/dates.ts';
import { normalizeText } from '../../shared/normalize.ts';
import type { PriceChange, PricedPurchase } from '../../shared/schemas.ts';
import type { AppDatabase } from '../db/client.ts';
import { products, receiptLines, receipts } from '../db/schema.ts';

const MIN_PURCHASE_DATES = 6;
const MAX_DAYS_SINCE_LAST = 90;
const DATES_PER_END = 3;
const YEAR_DAYS = 365;
const MIN_RISE_ORE = 200;
const MIN_RISE_PERCENT = 10;
const LIMIT = 10;
const MEASURE =
  /(?:(\d+)\s*[x×]\s*)?(\d+(?:[.,]\d+)?)\s*(kg|gram|gr|g|ml|cl|dl|ltr|l)(?:\s*[x×]\s*(\d+))?(?![\p{L}\p{N}])/iu;
const COUNT = /(\d+)\s*-?\s*(?:pk|pack|stk)(?![\p{L}\p{N}])/iu;
/** Each unit as grams or millilitres. */
const SCALE: Record<string, number> = {
  kg: 1000,
  g: 1,
  gr: 1,
  gram: 1,
  l: 1000,
  ltr: 1000,
  dl: 100,
  cl: 10,
  ml: 1,
};
const GRAMS = new Set(['kg', 'g', 'gr', 'gram']);
const COOP_BANNERS = new Set(['EXTRA', 'MEGA', 'OBS', 'PRIX', 'MARKED']);

type PricedLine = {
  receiptId: number;
  productId: number;
  name: string;
  unit: PriceChange['unit'] | null;
  date: string | null;
  storeName: string | null;
  rawText: string;
  quantity: number;
  unitPriceOre: number | null;
};

type DatedLine = PricedLine & { date: string; unitPriceOre: number };

type Comparison = {
  chain: string;
  dates: number;
  last: string;
  early: number[];
  now: number;
  latest: number;
  beforePurchases: PricedPurchase[];
  nowPurchases: PricedPurchase[];
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2
    : (sorted[mid] as number);
}

function groupBy<T>(values: T[], keyOf: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key);
    if (group) {
      group.push(value);
    } else {
      groups.set(key, [value]);
    }
  }
  return groups;
}

/** The package size the receipt text states, or `''`. A weighed line has no package. */
function packageSize({ unit, rawText }: PricedLine): string {
  if (unit === 'kg' || unit === 'l') {
    return '';
  }
  const count = COUNT.exec(rawText)?.[1];
  const measure = MEASURE.exec(rawText);
  if (!measure) {
    return count ? `${count}pk` : '';
  }
  const [, before, amount = '', symbol = '', after] = measure;
  const name = symbol.toLowerCase();
  const size = Number(amount.replace(',', '.')) * (SCALE[name] as number);
  return `${before ?? after ?? count ?? '1'}x${size}${GRAMS.has(name) ? 'g' : 'ml'}`;
}

/** A product can cover several sizes, so only the one bought last is compared. */
function lastBoughtSize(lines: DatedLine[]): DatedLine[] {
  const latest = lines.reduce((last, line) => (line.date > last.date ? line : last));
  const size = packageSize(latest);
  return lines.filter((line) => packageSize(line) === size);
}

function capitalise(word: string): string {
  return word.charAt(0) + word.slice(1).toLowerCase();
}

/** The first word of the store name, since price levels differ between chains. Coop's banners
 * differ too, so there the banner belongs to the chain. */
function chainOf(storeName: string | null): string {
  const [first = '', second = ''] = normalizeText(storeName ?? '').split(' ');
  const words = first === 'COOP' && COOP_BANNERS.has(second) ? [first, second] : [first];
  return words.map(capitalise).join(' ');
}

function isRise(before: number, price: number): boolean {
  const rise = price - before;
  return rise >= MIN_RISE_ORE && rise * 100 >= before * MIN_RISE_PERCENT;
}

/** The lines bought on `dates`, a receipt once per price. */
function purchasesOn(dates: string[], byDate: Map<string, DatedLine[]>): PricedPurchase[] {
  const lines = dates.flatMap((date) => byDate.get(date) as DatedLine[]);
  return [...groupBy(lines, (line) => `${line.receiptId}|${line.unitPriceOre}`).values()].map(
    ([line]) => {
      const { receiptId, date, unitPriceOre } = line as DatedLine;
      return { receiptId, date, priceOre: unitPriceOre };
    },
  );
}

/** The prices of the chain's first and last dates, or `null` when the two would overlap. A median
 * per end keeps one campaign price from deciding. */
function compareWithinChain(
  chain: string,
  lines: DatedLine[],
  yearStart: string,
): Comparison | null {
  const byDate = groupBy(lines, (line) => line.date);
  const dates = [...byDate.keys()].sort();
  const early = dates.slice(0, DATES_PER_END);
  const late = dates.filter((date) => date > yearStart).slice(-DATES_PER_END);
  if (late.length < DATES_PER_END || (late[0] as string) <= (early.at(-1) as string)) {
    return null;
  }
  const priceOf = (date: string) =>
    median((byDate.get(date) as DatedLine[]).map((line) => line.unitPriceOre));
  return {
    chain,
    dates: dates.length,
    last: dates.at(-1) as string,
    early: early.map(priceOf),
    now: Math.round(median(late.map(priceOf))),
    latest: priceOf(late.at(-1) as string),
    beforePurchases: purchasesOn(early, byDate),
    nowPurchases: purchasesOn(late, byDate),
  };
}

function changeFor(lines: DatedLine[], today: string): PriceChange | null {
  const dates = [...new Set(lines.map((line) => line.date))].sort();
  if (
    dates.length < MIN_PURCHASE_DATES ||
    diffDays(dates.at(-1) as string, today) > MAX_DAYS_SINCE_LAST
  ) {
    return null;
  }

  const yearStart = addDays(today, -YEAR_DAYS);
  const withChain = lines.filter((line) => chainOf(line.storeName) !== '');
  const [comparison] = [...groupBy(withChain, (line) => chainOf(line.storeName))]
    .flatMap(([chain, chainLines]) => compareWithinChain(chain, chainLines, yearStart) ?? [])
    .sort(
      (a, b) => b.dates - a.dates || b.last.localeCompare(a.last) || a.chain.localeCompare(b.chain),
    );
  // Today's price among the first ones means a price that moves back and forth, not a rise.
  if (!comparison || comparison.early.includes(comparison.now)) {
    return null;
  }

  const { chain, early, now, latest, beforePurchases, nowPurchases } = comparison;
  const before = Math.round(median(early));
  // The latest date too, or a price that has come back down is still reported.
  if (!isRise(before, now) || !isRise(before, latest)) {
    return null;
  }
  const rise = now - before;

  const unitsLastYear = lines
    .filter((line) => line.date > yearStart)
    .reduce((sum, line) => sum + line.quantity, 0);
  const [{ productId, name, unit }] = lines as [DatedLine];
  return {
    productId,
    name,
    unit: unit ?? 'stk',
    chain,
    beforeOre: before,
    nowOre: now,
    percent: Math.round((rise / before) * 100),
    extraPerYearOre: Math.round(rise * unitsLastYear),
    beforePurchases,
    nowPurchases,
  };
}

/** The products that cost more now than they used to, dearest to the household first. Shelf
 * prices: a discount line is not linked to the item it lowers. */
export function computePriceChanges(lines: PricedLine[], today: string): PriceChange[] {
  const usable = lines.filter(
    (line): line is DatedLine =>
      line.date !== null && line.date <= today && (line.unitPriceOre ?? 0) > 0,
  );
  return [...groupBy(usable, (line) => `${line.productId}|${line.unit ?? 'stk'}`).values()]
    .flatMap((productLines) => changeFor(lastBoughtSize(productLines), today) ?? [])
    .sort((a, b) => b.extraPerYearOre - a.extraPerYearOre || a.name.localeCompare(b.name, 'nb'))
    .slice(0, LIMIT);
}

export function loadPriceChanges(db: AppDatabase, today: string): PriceChange[] {
  const rows = db
    .select({
      receiptId: receipts.id,
      productId: products.id,
      name: products.name,
      unit: receiptLines.unit,
      date: receipts.purchasedAt,
      storeName: receipts.storeName,
      rawText: receiptLines.rawText,
      quantity: receiptLines.quantity,
      unitPriceOre: receiptLines.unitPriceOre,
    })
    .from(receiptLines)
    .innerJoin(products, eq(products.id, receiptLines.productId))
    .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
    .where(
      and(
        eq(receipts.status, 'done'),
        eq(receiptLines.kind, 'item'),
        isNotNull(receiptLines.unitPriceOre),
        gt(receiptLines.unitPriceOre, 0),
      ),
    )
    .all();
  return computePriceChanges(
    rows.map((row) => ({ ...row, unit: row.unit as PricedLine['unit'] })),
    today,
  );
}

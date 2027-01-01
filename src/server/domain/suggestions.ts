import { diffDays, isoWeekKey, mondayOf } from '../../shared/dates.ts';
import type { ProductHistory, ProductPurchase } from './productStats.ts';

/** A product bought within this many days of `today` was already bought "this trip". */
const RECENT_PURCHASE_DAYS = 1;
/** `dueIn = medianGap - daysSinceLast`; due strictly before the next weekly trip counts as due —
 * the list is the week's shopping, not just what is needed right now (T36, ADR-0008 amendment). */
const HORIZON_DAYS = 7;
const FREQUENCY_WINDOW_DAYS = 84;
const FREQUENCY_WINDOW_WEEKS = 12;
const FREQUENCY_THRESHOLD = 0.5;
/** The window the staple requirement and the ranking count purchase weeks in (26 weeks, T50). */
const STAPLE_WINDOW_DAYS = 26 * 7;
/** A staple needs one purchase week per this many weeks of household history, within the bounds
 * below: a new household still gets suggestions, an old one no longer lists one-offs. */
const HISTORY_WEEKS_PER_REQUIRED_WEEK = 6;
const MIN_REQUIRED_WEEKS = 2;
const MAX_REQUIRED_WEEKS = 6;
/** A product is lapsed after `max(LAPSED_MIN_DAYS, LAPSED_MEDIAN_GAP_FACTOR * medianGap)` days. */
const LAPSED_MIN_DAYS = 21;
const LAPSED_MEDIAN_GAP_FACTOR = 2.5;
const MAX_SUGGESTIONS = 40;

export type Suggestion = {
  productId: number;
  name: string;
  category: string | null;
  reason: string;
  quantityText: string;
  /** The number of distinct ISO weeks the product was bought in during the last 26 weeks, which
   * is what the list is ranked by: higher means more of a staple. */
  score: number;
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2
    : (sorted[mid] as number);
}

/** `7` stays a whole number in the reason text; a half-week median (e.g. `10.5`) gets a Norwegian comma. */
function formatMedianGap(medianGap: number): string {
  return Number.isInteger(medianGap) ? String(medianGap) : medianGap.toFixed(1).replace('.', ',');
}

/** `null` prints as `stk`, so the two are one unit. */
function unitOf(purchase: ProductPurchase): 'stk' | 'kg' | 'l' {
  return purchase.unit ?? 'stk';
}

/** How many ISO weeks the household's history spans, the current week included, derived from the
 * histories themselves so the engine stays pure. */
function householdHistoryWeeks(histories: ProductHistory[], today: string): number {
  let earliest = today;
  for (const history of histories) {
    for (const purchase of history.purchases) {
      if (purchase.date < earliest) {
        earliest = purchase.date;
      }
    }
  }
  return diffDays(mondayOf(earliest), mondayOf(today)) / 7 + 1;
}

/** Section 8, step 11: the median of the week's total, not of a single purchase, since the list
 * is a week's shopping (T36) — two purchases in the same week (e.g. milk on Monday and Thursday)
 * count as one week's worth. Only `kg` gets a decimal; `stk` and `l` (and no unit) round to a
 * whole count. */
function formatQuantityText(purchases: ProductPurchase[]): string {
  const mostRecentUnit = unitOf(
    purchases.reduce((latest, purchase) => (purchase.date > latest.date ? purchase : latest)),
  );
  const weeklySums = new Map<string, number>();
  for (const purchase of purchases.filter((p) => unitOf(p) === mostRecentUnit)) {
    const weekKey = isoWeekKey(purchase.date);
    weeklySums.set(weekKey, (weeklySums.get(weekKey) ?? 0) + purchase.quantity);
  }
  const medianQuantity = median([...weeklySums.values()]);
  if (mostRecentUnit === 'kg') {
    return `${medianQuantity.toFixed(1).replace('.', ',')} kg`;
  }
  return `${Math.max(1, Math.round(medianQuantity))} stk`;
}

/**
 * Pure, deterministic suggestion engine (ADR-0008); the algorithm and worked example in
 * architecture.md section 8 are normative. No I/O: `histories` comes from `loadProductHistories`.
 */
export function computeSuggestions(histories: ProductHistory[], today: string): Suggestion[] {
  const suggestions: Suggestion[] = [];
  const requiredWeeks = Math.min(
    MAX_REQUIRED_WEEKS,
    Math.max(
      MIN_REQUIRED_WEEKS,
      Math.ceil(householdHistoryWeeks(histories, today) / HISTORY_WEEKS_PER_REQUIRED_WEEK),
    ),
  );

  for (const history of histories) {
    if (history.suppressed) {
      continue;
    }

    const dates = history.purchases.map((purchase) => purchase.date);

    // One representative date per distinct ISO week, so weekly gaps can be measured from its Monday.
    const dateByWeekKey = new Map<string, string>();
    for (const date of dates) {
      const weekKey = isoWeekKey(date);
      if (!dateByWeekKey.has(weekKey)) {
        dateByWeekKey.set(weekKey, date);
      }
    }
    const distinctWeeks = [...dateByWeekKey.keys()].sort();

    const countWeeksWithin = (days: number): number =>
      new Set(dates.filter((date) => diffDays(date, today) <= days).map((date) => isoWeekKey(date)))
        .size;
    const stapleWeeks = countWeeksWithin(STAPLE_WINDOW_DAYS);
    if (stapleWeeks < requiredWeeks) {
      continue;
    }

    const lastPurchaseDate = dates.reduce((latest, date) => (date > latest ? date : latest));
    const daysSinceLast = diffDays(lastPurchaseDate, today);
    if (daysSinceLast <= RECENT_PURCHASE_DAYS) {
      continue;
    }

    const weekGaps: number[] = [];
    for (let i = 1; i < distinctWeeks.length; i += 1) {
      const previousMonday = mondayOf(dateByWeekKey.get(distinctWeeks[i - 1]!)!);
      const currentMonday = mondayOf(dateByWeekKey.get(distinctWeeks[i]!)!);
      weekGaps.push(diffDays(previousMonday, currentMonday) / 7);
    }
    const medianGap = 7 * median(weekGaps);

    if (daysSinceLast > Math.max(LAPSED_MIN_DAYS, LAPSED_MEDIAN_GAP_FACTOR * medianGap)) {
      continue;
    }

    const dueIn = medianGap - daysSinceLast;
    const dueRule = dueIn < HORIZON_DAYS;

    const weeksBought = countWeeksWithin(FREQUENCY_WINDOW_DAYS);
    const freqRule = weeksBought / FREQUENCY_WINDOW_WEEKS >= FREQUENCY_THRESHOLD;

    if (!dueRule && !freqRule) {
      continue;
    }

    const reason = dueRule
      ? `Kjøpes ca. hver ${formatMedianGap(medianGap)}. dag, sist for ${daysSinceLast} dager siden`
      : `Kjøpt ${weeksBought} av de siste 12 ukene`;

    suggestions.push({
      productId: history.productId,
      name: history.name,
      category: history.category,
      reason,
      quantityText: formatQuantityText(history.purchases),
      score: stapleWeeks,
    });
  }

  return suggestions
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'nb'))
    .slice(0, MAX_SUGGESTIONS);
}

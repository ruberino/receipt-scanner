import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { computeSuggestions } from '../../../src/server/domain/suggestions.ts';
import type { ProductHistory, ProductPurchase } from '../../../src/server/domain/productStats.ts';
import { addDays } from '../../../src/shared/dates.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(here, '..', '..', 'fixtures', 'suggestions');

async function readFixture(name: string): Promise<{ today: string; histories: ProductHistory[] }> {
  const raw = await readFile(path.join(fixturesDir, name), 'utf-8');
  return JSON.parse(raw) as { today: string; histories: ProductHistory[] };
}

function history(
  productId: number,
  name: string,
  dates: string[],
  options: {
    category?: string | null;
    suppressed?: boolean;
    quantities?: number[];
    unit?: ProductPurchase['unit'];
  } = {},
): ProductHistory {
  return {
    productId,
    name,
    category: options.category ?? null,
    suppressed: options.suppressed ?? false,
    purchases: dates.map((date, i) => ({
      date,
      quantity: options.quantities?.[i] ?? 1,
      unit: options.unit ?? null,
    })),
    variants: [],
  };
}

describe('computeSuggestions — worked example (architecture.md section 8)', () => {
  it('suggests milk, bananas and coffee, and skips lapsed flour, twice-bought chips and yesterday-bought eggs', async () => {
    const { today, histories } = await readFixture('worked-example.json');

    const suggestions = computeSuggestions(histories, today);

    expect(suggestions.map((s) => [s.name, s.score, s.reason])).toEqual([
      ['Melk', 4, 'Kjøpes ca. hver 7. dag, sist for 7 dager siden'],
      ['Bananer', 3, 'Kjøpes ca. hver 7. dag, sist for 2 dager siden'],
      ['Kaffe', 3, 'Kjøpes ca. hver 21. dag, sist for 21 dager siden'],
    ]);
  });
});

/** `count` dates seven days apart, ending on `last`. */
function weeklyUntil(last: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDays(last, -7 * (count - 1 - i)));
}

describe('computeSuggestions — household staples (T50)', () => {
  const today = '2026-09-04';
  const yearLong = history(100, 'Årsvare', weeklyUntil('2026-08-28', 52));

  it('does not suggest a twice-bought product once the household has a long history', () => {
    const suggestions = computeSuggestions(
      [yearLong, history(101, 'To ganger', ['2026-08-14', '2026-08-21'])],
      today,
    );

    expect(suggestions.map((s) => s.name)).toEqual(['Årsvare']);
  });

  it('still suggests for a household with two weeks of history', () => {
    const suggestions = computeSuggestions(
      [history(102, 'Ny vare', ['2026-08-21', '2026-08-28'])],
      today,
    );

    expect(suggestions.map((s) => s.name)).toEqual(['Ny vare']);
  });

  it('raises the requirement from two to three purchase weeks after twelve weeks of history', () => {
    const twice = history(103, 'To uker', ['2026-08-21', '2026-08-28']);
    const names = (weeks: number) =>
      computeSuggestions(
        [history(104, 'Fast', weeklyUntil('2026-08-28', weeks)), twice],
        today,
      ).map((s) => s.name);

    // The history's length counts the current ISO week too: 11 purchase weeks span 12.
    expect(names(11)).toContain('To uker');
    expect(names(12)).not.toContain('To uker');
  });

  it('requires six purchase weeks of a year-long household, and never more', () => {
    const suggestions = computeSuggestions(
      [
        yearLong,
        history(105, 'Seks uker', weeklyUntil('2026-08-28', 6)),
        history(107, 'Fem uker', weeklyUntil('2026-08-28', 5)),
      ],
      today,
    );

    expect(suggestions.map((s) => s.name)).toEqual(['Årsvare', 'Seks uker']);
  });

  it('counts only purchase weeks within the last 26 weeks', () => {
    const suggestions = computeSuggestions(
      [
        yearLong,
        history(106, 'Gammel vane', ['2026-01-05', '2026-01-12', '2026-01-19', '2026-08-28']),
      ],
      today,
    );

    expect(suggestions.map((s) => s.name)).toEqual(['Årsvare']);
  });

  it('ranks the weekly staple first', () => {
    const suggestions = computeSuggestions(
      [
        history(107, 'Sjelden', ['2026-05-01', '2026-06-01', '2026-07-01', '2026-08-01']),
        history(108, 'Ukesmelk', weeklyUntil('2026-08-28', 20)),
      ],
      today,
    );

    expect(suggestions.map((s) => s.name)).toEqual(['Ukesmelk', 'Sjelden']);
    expect(suggestions[0]?.score).toBe(20);
  });

  it('drops a weekly product more than 21 days after its last purchase', () => {
    const weekly = history(109, 'Sluttet', weeklyUntil('2026-08-14', 8));

    expect(computeSuggestions([weekly], '2026-09-04')).toHaveLength(1);
    expect(computeSuggestions([weekly], '2026-09-05')).toEqual([]);
  });

  it('drops a slower product after 2.5 times its median gap', () => {
    const monthly = history(110, 'Månedlig', [
      '2026-02-06',
      '2026-03-06',
      '2026-04-03',
      '2026-05-01',
    ]);

    expect(computeSuggestions([monthly], '2026-07-10')).toHaveLength(1);
    expect(computeSuggestions([monthly], '2026-07-11')).toEqual([]);
  });

  it('caps the list at 40', () => {
    const histories = Array.from({ length: 45 }, (_, i) =>
      history(200 + i, `Vare ${String(i).padStart(2, '0')}`, weeklyUntil('2026-08-28', 4)),
    );

    const suggestions = computeSuggestions(histories, today);

    expect(suggestions).toHaveLength(40);
    expect(suggestions.at(-1)?.name).toBe('Vare 39');
  });

  it('takes the quantity median over the most recently used unit only', () => {
    const mixed: ProductHistory = {
      ...history(111, 'Blandet', []),
      purchases: [
        { date: '2026-08-07', quantity: 6, unit: 'stk' },
        { date: '2026-08-14', quantity: 8, unit: null },
        { date: '2026-08-21', quantity: 0.5, unit: 'kg' },
        { date: '2026-08-28', quantity: 0.7, unit: 'kg' },
      ],
    };

    expect(computeSuggestions([mixed], today)[0]?.quantityText).toBe('0,6 kg');
  });

  it('treats a purchase without a unit as stk', () => {
    const mixed: ProductHistory = {
      ...history(112, 'Stk-blanding', []),
      purchases: [
        { date: '2026-08-14', quantity: 4, unit: null },
        { date: '2026-08-21', quantity: 9, unit: 'kg' },
        { date: '2026-08-28', quantity: 2, unit: 'stk' },
      ],
    };

    expect(computeSuggestions([mixed], today)[0]?.quantityText).toBe('3 stk');
  });
});

describe('computeSuggestions — one rule per test', () => {
  it('skips a product bought only once (fewer than two purchase weeks)', () => {
    const suggestions = computeSuggestions(
      [history(1, 'Engangsvare', ['2026-08-01'])],
      '2026-09-01',
    );

    expect(suggestions).toEqual([]);
  });

  it('skips a product bought twice in the same ISO week (fewer than two purchase weeks)', () => {
    const suggestions = computeSuggestions(
      [history(2, 'Samme uke', ['2026-08-31', '2026-09-01'])],
      '2026-09-10',
    );

    expect(suggestions).toEqual([]);
  });

  it('skips a product bought yesterday or today, including exactly on the boundary (T36: RECENT_PURCHASE_DAYS = 1)', () => {
    const weekly = ['2026-08-07', '2026-08-14'];

    expect(computeSuggestions([history(3, 'Nettopp kjøpt', weekly)], '2026-08-15')).toEqual([]);
    expect(computeSuggestions([history(3, 'Nettopp kjøpt', weekly)], '2026-08-16')).not.toEqual([]);
  });

  it('suggests a weekly product two or eight days after purchase with the same reason text, but not one day after (T36 acceptance)', () => {
    const weekly = ['2026-08-07', '2026-08-14', '2026-08-21', '2026-08-28'];

    expect(computeSuggestions([history(15, 'Ukentlig', weekly)], '2026-08-29')).toEqual([]);
    expect(computeSuggestions([history(15, 'Ukentlig', weekly)], '2026-08-30')[0]).toMatchObject({
      reason: 'Kjøpes ca. hver 7. dag, sist for 2 dager siden',
    });
    expect(computeSuggestions([history(15, 'Ukentlig', weekly)], '2026-09-05')[0]).toMatchObject({
      reason: 'Kjøpes ca. hver 7. dag, sist for 8 dager siden',
    });
  });

  it('does not suggest a biweekly product 6 days after purchase (dueIn 8) but does at 8 days (dueIn 6) (T36 acceptance)', () => {
    const biweekly = ['2026-07-01', '2026-07-15', '2026-07-29', '2026-08-12'];

    expect(computeSuggestions([history(16, 'Hver 14. dag', biweekly)], '2026-08-18')).toEqual([]);
    expect(computeSuggestions([history(16, 'Hver 14. dag', biweekly)], '2026-08-20')).not.toEqual(
      [],
    );
  });

  it('skips a lapsed product (not bought for longer than max(21, 2.5x medianGap))', () => {
    const suggestions = computeSuggestions(
      [history(4, 'Gammelt', ['2026-06-01', '2026-06-15'])],
      '2026-09-04',
    );

    expect(suggestions).toEqual([]);
  });

  it('suggests via the due rule alone when the product is not frequent', () => {
    const suggestions = computeSuggestions(
      [history(5, 'Kryddermiks', ['2026-06-01', '2026-07-01'])],
      '2026-07-28',
    );

    expect(suggestions).toEqual([
      expect.objectContaining({
        name: 'Kryddermiks',
        reason: 'Kjøpes ca. hver 28. dag, sist for 27 dager siden',
      }),
    ]);
  });

  it('suggests via the frequency rule alone when the product is not due yet', () => {
    const suggestions = computeSuggestions(
      [
        history(6, 'Fruktpose', [
          '2026-06-01',
          '2026-06-15',
          '2026-06-29',
          '2026-07-13',
          '2026-07-27',
          '2026-08-10',
          '2026-08-24',
        ]),
      ],
      '2026-08-30',
    );

    expect(suggestions).toEqual([
      expect.objectContaining({
        name: 'Fruktpose',
        reason: 'Kjøpt 6 av de siste 12 ukene',
      }),
    ]);
  });

  it('never suggests a suppressed product, even with an otherwise-suggestible history', () => {
    const suggestions = computeSuggestions(
      [
        history(7, 'Undertrykt', ['2026-08-07', '2026-08-14', '2026-08-21', '2026-08-28'], {
          suppressed: true,
        }),
      ],
      '2026-09-04',
    );

    expect(suggestions).toEqual([]);
  });
});

describe('computeSuggestions — quantityText', () => {
  it('rounds a median of 2 to "2 stk"', () => {
    const suggestions = computeSuggestions(
      [
        history(8, 'Stk-vare', ['2026-08-07', '2026-08-14', '2026-08-21'], {
          quantities: [1, 2, 3],
        }),
      ],
      '2026-08-28',
    );

    expect(suggestions[0]?.quantityText).toBe('2 stk');
  });

  it('matches the architecture.md worked example exactly: milk bought 08-17, 08-20, 08-24, 08-27 (2 each) against today 2026-09-04', () => {
    const suggestions = computeSuggestions(
      [
        history(
          17,
          'Melk (arbeidseksempel)',
          ['2026-08-17', '2026-08-20', '2026-08-24', '2026-08-27'],
          {
            quantities: [2, 2, 2, 2],
          },
        ),
      ],
      '2026-09-04',
    );

    expect(suggestions[0]).toMatchObject({
      reason: 'Kjøpes ca. hver 7. dag, sist for 8 dager siden',
      quantityText: '4 stk',
    });
  });

  it("sums same-week purchases before taking the median, since the list is a week's shopping (T36)", () => {
    // Milk bought twice in each of two weeks (35: 08-24 and 08-27; 36: 08-31 and 09-03), 2 each
    // time: weekly sums of 4 and 4, so the median quantity is 4, not the single-purchase median of
    // 2. `today` is later than architecture.md's worked example so the item is not "just bought".
    const suggestions = computeSuggestions(
      [
        history(
          13,
          'Melk (ukentlig sum)',
          ['2026-08-24', '2026-08-27', '2026-08-31', '2026-09-03'],
          {
            quantities: [2, 2, 2, 2],
          },
        ),
      ],
      '2026-09-10',
    );

    expect(suggestions[0]?.quantityText).toBe('4 stk');
  });

  it('formats a median of 1.135 kg as "1,1 kg"', () => {
    const suggestions = computeSuggestions(
      [
        history(9, 'Kg-vare', ['2026-08-07', '2026-08-14', '2026-08-21'], {
          quantities: [1.0, 1.135, 1.3],
          unit: 'kg',
        }),
      ],
      '2026-08-28',
    );

    expect(suggestions[0]?.quantityText).toBe('1,1 kg');
  });
});

describe('computeSuggestions — sorting', () => {
  it('sorts by weeks bought descending, then by name', () => {
    const weekly = ['2026-08-07', '2026-08-14', '2026-08-21', '2026-08-28'];
    const suggestions = computeSuggestions(
      [history(10, 'Bravo', weekly), history(11, 'Alfa', weekly)],
      '2026-09-04',
    );

    expect(suggestions.map((s) => s.name)).toEqual(['Alfa', 'Bravo']);
  });

  it('formats a fractional (half-week) medianGap with a Norwegian comma', () => {
    const suggestions = computeSuggestions(
      [history(12, 'Delvis', ['2026-08-01', '2026-08-08', '2026-08-22'])],
      '2026-08-30',
    );

    expect(suggestions[0]?.reason).toBe('Kjøpes ca. hver 10,5. dag, sist for 8 dager siden');
  });
});

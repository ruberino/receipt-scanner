import { describe, expect, it } from 'vitest';
import { measureGrouping } from '../../eval/grouping.ts';
import type { GroupingProduct } from '../../src/server/domain/autoGroup.ts';

function product(id: number, name: string, parentId: number | null = null): GroupingProduct {
  return { id, name, category: 'Meieri', parentId, suppressed: false };
}

describe('measureGrouping', () => {
  it('counts variants and ungrouped products in the half their id puts them in', () => {
    const halves = measureGrouping([
      product(1, 'Klemmeyoghurt'),
      product(2, 'Klemmeyoghurt jordbær', 1),
      product(3, 'Klemmeyoghurt banan', 1),
      product(4, 'Rømme'),
      product(5, 'Kefir'),
    ]);

    const { tuning, holdout } = halves;
    expect(tuning.right + tuning.wrong + tuning.unsure).toBe(1);
    expect(holdout.right + holdout.wrong + holdout.unsure).toBe(1);
    expect([tuning.ungrouped, holdout.ungrouped]).toEqual([1, 1]);
  });
});

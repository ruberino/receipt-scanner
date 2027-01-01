import { describe, expect, it } from 'vitest';
import { buildGroupFinder, type GroupingProduct } from '../../../src/server/domain/autoGroup.ts';

const YOGHURT = 1;
const SAUSAGE = 2;
const JUICE = 3;

function product(
  id: number,
  name: string,
  overrides: Partial<GroupingProduct> = {},
): GroupingProduct {
  return { id, name, category: 'Meieri', parentId: null, suppressed: false, ...overrides };
}

/** As many other groups as a household has: how rare a word is depends on how many there are. */
function unrelatedGroups(): GroupingProduct[] {
  const syllables = ['ba', 'du', 'fi', 'go', 'hy', 'ka', 'lu', 'mo', 'ne', 'pi', 'ru', 'vy'];
  return syllables
    .flatMap((first) => syllables.map((second) => `${first}${second}x`))
    .flatMap((kind, index) => {
      const parentId = 1000 + index * 10;
      return [
        product(parentId, kind),
        product(parentId + 1, `${kind} original`, { parentId }),
        product(parentId + 2, `${kind} jordbær`, { parentId }),
      ];
    });
}

function catalogue(overrides: Record<number, Partial<GroupingProduct>> = {}): GroupingProduct[] {
  const meat = { category: 'Kjøtt og fisk' };
  const drink = { category: 'Drikke' };
  return [
    ...unrelatedGroups(),
    product(YOGHURT, 'Klemmeyoghurt'),
    product(10, 'Klemmeyoghurt jordbær 90 g', { parentId: YOGHURT }),
    product(11, 'Klemmeyoghurt banan 90 g', { parentId: YOGHURT }),
    product(12, 'Klemmeyoghurt skogsbær 90 g', { parentId: YOGHURT }),
    product(SAUSAGE, 'Pølser', meat),
    product(20, 'Grillpølser 600 g', { ...meat, parentId: SAUSAGE }),
    product(21, 'Wienerpølser 550 g', { ...meat, parentId: SAUSAGE }),
    product(JUICE, 'Juice', drink),
    product(30, 'Eplejuice 1,3 l', { ...drink, parentId: JUICE }),
    product(31, 'Appelsinjuice 1,3 l', { ...drink, parentId: JUICE }),
  ].map((row) => ({ ...row, ...overrides[row.id] }));
}

describe('buildGroupFinder', () => {
  it('finds the group of a new flavour', () => {
    const find = buildGroupFinder(catalogue());

    expect(find({ name: 'Klemmeyoghurt pære 90 g', category: 'Meieri' })).toBe(YOGHURT);
  });

  it('finds the group of a compound that ends in a variant of the group', () => {
    const find = buildGroupFinder(catalogue());

    expect(find({ name: 'Ostegrillpølser 500 g', category: 'Kjøtt og fisk' })).toBe(SAUSAGE);
  });

  it('is unsure about a name unlike every variant', () => {
    const find = buildGroupFinder(catalogue());

    expect(find({ name: 'Rømme 300 g', category: 'Meieri' })).toBeNull();
  });

  it('is unsure about a faint likeness even without a second group', () => {
    const find = buildGroupFinder(catalogue());

    expect(find({ name: 'Lammepølser 400 g', category: 'Kjøtt og fisk' })).toBeNull();
  });

  it('ignores sizes and pack counts', () => {
    const find = buildGroupFinder(catalogue());

    expect(find({ name: 'Klemmeyoghurt pære 3x77g 9x77g 924g 13x41g', category: 'Meieri' })).toBe(
      YOGHURT,
    );
  });

  it('is unsure when a second group is about as close', () => {
    const twin = [
      product(4, 'Barneyoghurt'),
      product(40, 'Klemmeyoghurt vanilje 90 g', { parentId: 4 }),
    ];
    const find = buildGroupFinder([...catalogue(), ...twin]);

    expect(find({ name: 'Klemmeyoghurt pære 90 g', category: 'Meieri' })).toBeNull();
  });

  it('requires the category of the group', () => {
    const find = buildGroupFinder(catalogue());

    expect(find({ name: 'Klemmeyoghurt pære 90 g', category: 'Frossen' })).toBeNull();
  });

  it('never attaches to a suppressed parent', () => {
    const find = buildGroupFinder(catalogue({ [YOGHURT]: { suppressed: true } }));

    expect(find({ name: 'Klemmeyoghurt pære 90 g', category: 'Meieri' })).toBeNull();
  });

  it('never attaches to a parent that is itself a variant', () => {
    const find = buildGroupFinder(catalogue({ [YOGHURT]: { parentId: JUICE } }));

    expect(find({ name: 'Klemmeyoghurt pære 90 g', category: 'Meieri' })).toBeNull();
  });

  it('does not let suppressed variants speak for a group', () => {
    const suppressed = { suppressed: true };
    const find = buildGroupFinder(catalogue({ 10: suppressed, 11: suppressed, 12: suppressed }));

    expect(find({ name: 'Klemmeyoghurt pære 90 g', category: 'Meieri' })).toBeNull();
  });

  it('does not make a group out of two products without one', () => {
    const find = buildGroupFinder([product(50, 'Kefir naturell'), product(51, 'Kefir vanilje')]);

    expect(find({ name: 'Kefir bringebær', category: 'Meieri' })).toBeNull();
  });
});

describe('buildGroupFinder — a brand or qualifier alone says nothing about the kind', () => {
  function group(
    id: number,
    category: string,
    name: string,
    variants: string[],
  ): GroupingProduct[] {
    return [
      product(id, name, { category }),
      ...variants.map((variant, index) =>
        product(id + index + 1, variant, { category, parentId: id }),
      ),
    ];
  }

  function findIn(...groups: GroupingProduct[][]) {
    return buildGroupFinder([...unrelatedGroups(), ...groups.flat()]);
  }

  it.each([
    {
      created: 'Økologisk smør',
      category: 'Meieri',
      name: 'Økologisk melk',
      variants: ['Økologisk lettmelk 1 l', 'Økologisk helmelk 1 l'],
    },
    {
      created: 'Fjellgård smør',
      category: 'Meieri',
      name: 'Fjellgård yoghurt',
      variants: ['Fjellgård yoghurt vanilje', 'Fjellgård yoghurt skogsbær'],
    },
    {
      created: 'Glutenfritt mel',
      category: 'Brød og bakevarer',
      name: 'Glutenfritt brød',
      variants: ['Glutenfritt grovbrød', 'Glutenfritt loff'],
    },
    {
      created: 'Hvitløk',
      category: 'Tørrvarer',
      name: 'Tomatsaus',
      variants: ['Tomatsaus hvitløk', 'Tomatsaus med hvitløk og basilikum'],
    },
  ])('leaves $created out of $name', ({ created, category, name, variants }) => {
    const find = findIn(group(5000, category, name, variants));

    expect(find({ name: created, category })).toBeNull();
  });

  it('does not take a brand of two words as evidence of the kind', () => {
    const find = findIn(
      group(6000, 'Meieri', 'Grønn Gård yoghurt', [
        'Grønn Gård yoghurt vanilje',
        'Grønn Gård yoghurt skogsbær',
      ]),
      group(7000, 'Tørrvarer', 'Pålegg', ['Peanøtt smør grov', 'Peanøtt smør fin']),
    );

    expect(find({ name: 'Grønn Gård smør', category: 'Meieri' })).toBeNull();
  });

  it.each([
    { kind: 'Ost', created: 'Fjellgård kompost' },
    { kind: 'Ris', created: 'Fjellgård lakris' },
    { kind: 'Mel', created: 'Fjellgård karamel' },
  ])('does not find the short kind $kind at the end of $created', ({ kind, created }) => {
    const lower = kind.toLowerCase();
    const find = findIn(
      group(8000, 'Annet', kind, [`Fjellgård ${lower} fin`, `Fjellgård ${lower} grov`]),
    );

    expect(find({ name: created, category: 'Annet' })).toBeNull();
  });

  it('finds a short kind that is a whole word of the new name', () => {
    const find = findIn(group(8000, 'Annet', 'Ost', ['Fjellgård ost fin', 'Fjellgård ost grov']));

    expect(find({ name: 'Fjellgård ost', category: 'Annet' })).toBe(8000);
  });
});

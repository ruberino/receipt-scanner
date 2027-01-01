import { normalizeText } from '../../shared/normalize.ts';

export type GroupingProduct = {
  id: number;
  name: string;
  category: string | null;
  parentId: number | null;
  suppressed: boolean;
};

export type NewProduct = { name: string; category: string };

/** Measured by leave-one-out on the household's own catalogue (ADR-0025); a change to either, or
 * to how names are compared, is measured the same way before it ships. */
const MIN_SIMILARITY = 0.55;
const MIN_MARGIN = 0.25;

const VOTERS = 5;
const MIN_ENDING_LENGTH = 4;
const TRIGRAM_WEIGHT = 0.4;
const FIRST_WORD_WEIGHT = 1.5;
const FILLER_WORDS = new Set([
  ...['L', 'CL', 'DL', 'ML', 'G', 'KG', 'MM', 'CM', 'M', 'X', 'STK', 'PK', 'PACK', 'CA'],
  ...['OG', 'MED', 'UTEN', 'I', 'PÅ', 'TIL', 'AV', 'FRA', 'EL', 'ELLER'],
]);

type Named = { groupId: number; category: string | null; words: string[]; isParent: boolean };

function wordsOf(name: string): string[] {
  return normalizeText(name)
    .split(' ')
    .filter((word) => word.length > 1 && !/\d/.test(word) && !FILLER_WORDS.has(word));
}

/** Norwegian joins words, so the kind of thing a compound is often sits at its end. */
function featuresOf(words: string[], vocabulary: ReadonlySet<string>): Set<string> {
  const features = new Set(words);
  for (const word of words) {
    for (let start = 1; start <= word.length - MIN_ENDING_LENGTH; start += 1) {
      const ending = word.slice(start);
      if (vocabulary.has(ending)) {
        features.add(ending);
      }
    }
    const padded = ` ${word} `;
    for (let start = 0; start + 3 <= padded.length; start += 1) {
      features.add(`#${padded.slice(start, start + 3)}`);
    }
  }
  return features;
}

function sharesAnyFeature(a: string, b: string, vocabulary: ReadonlySet<string>): boolean {
  const theirs = featuresOf([b], vocabulary);
  return [...featuresOf([a], vocabulary)].some(
    (feature) => !feature.startsWith('#') && theirs.has(feature),
  );
}

/** Likeness alone would follow a brand or a qualifier that only one group happens to have. The
 * kind of thing is the last word of the group's name, and the new name has to share it: as a whole
 * word, or as a compound ending long enough not to be a chance run of letters. */
function isSameKind(words: string[], kind: string, vocabulary: ReadonlySet<string>): boolean {
  return words.some((word) => sharesAnyFeature(word, kind, vocabulary));
}

/** An existing group is an unsuppressed, ungrouped parent with unsuppressed variants; the parent's
 * own name speaks for it beside theirs. */
function namesInGroups(products: GroupingProduct[]): Named[] {
  const byId = new Map(products.map((product) => [product.id, product]));
  const parents = new Map<number, GroupingProduct>();
  const named: Named[] = [];
  for (const product of products) {
    const parent = product.parentId === null ? undefined : byId.get(product.parentId);
    if (product.suppressed || !parent || parent.suppressed || parent.parentId !== null) {
      continue;
    }
    parents.set(parent.id, parent);
    named.push({
      groupId: parent.id,
      category: parent.category,
      words: wordsOf(product.name),
      isParent: false,
    });
  }
  for (const parent of parents.values()) {
    named.push({
      groupId: parent.id,
      category: parent.category,
      words: wordsOf(parent.name),
      isParent: true,
    });
  }
  return named;
}

/**
 * Finds the existing group a newly created product clearly belongs to, or `null` (ADR-0025). The
 * nearest names in the same category vote; the winner has to hold a name that is both close enough
 * and clearly closer than any name outside it, and to be the same kind of thing.
 */
export function buildGroupFinder(
  products: GroupingProduct[],
): (created: NewProduct) => number | null {
  const named = namesInGroups(products);
  const vocabulary = new Set(named.flatMap((entry) => entry.words));
  const entries = named.map((entry) => ({
    ...entry,
    features: featuresOf(entry.words, vocabulary),
  }));

  const groupsWith = new Map<string, Set<number>>();
  for (const { groupId, features } of entries) {
    for (const feature of features) {
      const groups = groupsWith.get(feature) ?? new Set<number>();
      groups.add(groupId);
      groupsWith.set(feature, groups);
    }
  }
  const groupCount = new Set(named.map((entry) => entry.groupId)).size;

  function vectorOf(words: string[], features: Set<string>): Map<string, number> {
    const vector = new Map<string, number>();
    for (const feature of features) {
      const rarity = Math.log((groupCount + 1) / ((groupsWith.get(feature)?.size ?? 0) + 0.5));
      const kind = feature.startsWith('#') ? TRIGRAM_WEIGHT : 1;
      const place = feature === words[0] ? FIRST_WORD_WEIGHT : 1;
      vector.set(feature, rarity * kind * place);
    }
    const length = Math.hypot(...vector.values());
    for (const [feature, weight] of vector) {
      vector.set(feature, weight / length);
    }
    return vector;
  }

  const vectors = entries.map((entry) => ({
    groupId: entry.groupId,
    category: entry.category,
    vector: vectorOf(entry.words, entry.features),
  }));

  const kinds = new Map(
    named
      .filter((entry) => entry.isParent)
      .map((entry) => [entry.groupId, entry.words.at(-1) ?? '']),
  );

  return ({ name, category }) => {
    const words = wordsOf(name);
    const wanted = vectorOf(words, featuresOf(words, vocabulary));
    const nearest: { groupId: number; similarity: number }[] = [];
    for (const entry of vectors) {
      if (entry.category !== category) {
        continue;
      }
      let similarity = 0;
      for (const [feature, weight] of wanted) {
        similarity += weight * (entry.vector.get(feature) ?? 0);
      }
      if (similarity > 0) {
        nearest.push({ groupId: entry.groupId, similarity });
      }
    }
    nearest.sort((a, b) => b.similarity - a.similarity);

    const votes = new Map<number, number>();
    for (const { groupId, similarity } of nearest.slice(0, VOTERS)) {
      votes.set(groupId, (votes.get(groupId) ?? 0) + similarity ** 2);
    }
    const winner = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (winner === undefined) {
      return null;
    }
    const closest = nearest.find((entry) => entry.groupId === winner)!.similarity;
    const rival = nearest.find((entry) => entry.groupId !== winner)?.similarity ?? 0;
    const isClear = closest >= MIN_SIMILARITY && closest - rival >= MIN_MARGIN;
    return isClear && isSameKind(words, kinds.get(winner)!, vocabulary) ? winner : null;
  };
}

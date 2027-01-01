import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { buildGroupFinder, type GroupingProduct } from '../src/server/domain/autoGroup.ts';

type HalfCounts = {
  right: number;
  wrong: number;
  unsure: number;
  ungroupedAssigned: number;
  ungrouped: number;
};

const emptyCounts = (): HalfCounts => ({
  right: 0,
  wrong: 0,
  unsure: 0,
  ungroupedAssigned: 0,
  ungrouped: 0,
});

/**
 * Leave-one-out (ADR-0025): every product is hidden in turn and asked for its group. A variant has
 * a right answer; any answer for an ungrouped product counts against the finder. Even ids are the
 * tuning half and odd ids the holdout, variants and ungrouped products alike.
 */
export function measureGrouping(products: GroupingProduct[]) {
  const parentIds = new Set(products.map((product) => product.parentId));
  const halves = { tuning: emptyCounts(), holdout: emptyCounts() };

  for (const product of products) {
    const isGroup = parentIds.has(product.id);
    if (product.suppressed || isGroup || product.category === null) {
      continue;
    }
    const counts = product.id % 2 === 0 ? halves.tuning : halves.holdout;
    const find = buildGroupFinder(products.filter((other) => other.id !== product.id));
    const found = find({ name: product.name, category: product.category });
    if (product.parentId === null) {
      counts.ungrouped += 1;
      counts.ungroupedAssigned += found === null ? 0 : 1;
    } else if (found === null) {
      counts.unsure += 1;
    } else if (found === product.parentId) {
      counts.right += 1;
    } else {
      counts.wrong += 1;
    }
  }

  return halves;
}

function describeHalf(name: string, counts: HalfCounts): string {
  const { right, wrong, unsure, ungroupedAssigned, ungrouped } = counts;
  const percent = (part: number, whole: number) =>
    whole === 0 ? '-' : `${((100 * part) / whole).toFixed(1)} %`;
  return [
    `${name}: right ${right}, wrong ${wrong}, unsure ${unsure}`,
    `ungrouped assigned ${ungroupedAssigned} of ${ungrouped}`,
    `right of all assigned ${percent(right, right + wrong + ungroupedAssigned)}`,
    `variants covered ${percent(right, right + wrong + unsure)}`,
  ].join(', ');
}

function loadProducts(databasePath: string): GroupingProduct[] {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const rows = database
      .prepare('SELECT id, name, category, parent_id AS parentId, suppressed FROM products')
      .all() as (Omit<GroupingProduct, 'suppressed'> & { suppressed: number })[];
    return rows.map((row) => ({ ...row, suppressed: row.suppressed === 1 }));
  } finally {
    database.close();
  }
}

const isMainModule =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMainModule) {
  const databasePath = process.argv[2];
  if (!databasePath) {
    console.error('Usage: npm run eval:grouping -- <path to a database>');
    process.exitCode = 1;
  } else {
    const { tuning, holdout } = measureGrouping(loadProducts(path.resolve(databasePath)));
    console.log(describeHalf('tuning (even ids)', tuning));
    console.log(describeHalf('holdout (odd ids)', holdout));
  }
}

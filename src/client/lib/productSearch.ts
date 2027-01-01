import { normalizeText } from '../../shared/normalize.ts';

export const SEARCH_RESULT_LIMIT = 20;

/** The product whose normalized name is the typed text: the only one Enter may choose (T52). */
export function findExactProduct<T extends { name: string }>(
  products: T[],
  query: string,
): T | undefined {
  const normalized = normalizeText(query);
  return products.find((product) => normalizeText(product.name) === normalized);
}

/** What a search popover shows: the exact match, then prefix matches, then the rest in the
 * server's order, cut at {@link SEARCH_RESULT_LIMIT} with a hint when something was cut. */
export function searchResults<T extends { name: string }>(
  products: T[],
  query: string,
): { shown: T[]; hint: string | null } {
  const normalized = normalizeText(query);
  function rank(product: T): number {
    const name = normalizeText(product.name);
    if (normalized === '') {
      return 2;
    }
    if (name === normalized) {
      return 0;
    }
    return name.startsWith(normalized) ? 1 : 2;
  }

  const ranked = [...products].sort((a, b) => rank(a) - rank(b));
  let hint: string | null = null;
  if (ranked.length > SEARCH_RESULT_LIMIT) {
    hint = normalized === '' ? 'Skriv for å søke' : 'Flere treff, skriv mer';
  }
  return { shown: ranked.slice(0, SEARCH_RESULT_LIMIT), hint };
}

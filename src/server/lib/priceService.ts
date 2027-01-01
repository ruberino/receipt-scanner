import { z } from 'zod';

const CACHE_MS = 6 * 60 * 60 * 1000;
const CACHE_ENTRIES = 500;

/** The service's `/kurv` takes at most this many products and drops the rest. */
export const PRICE_BASKET_LIMIT = 60;
const QUERY_MAX_CHARS = 60;

const hitSchema = z.object({ ean: z.string().regex(/^\d{1,14}$/), navn: z.string() });
const searchSchema = z.array(hitSchema);

/** `null`: the store does not have it. `{ feil: true }`: the store could not be asked. */
const storePriceSchema = z.union([
  z.object({ pris: z.number().nonnegative() }),
  z.object({ feil: z.literal(true) }),
  z.null(),
]);

const basketSchema = z.array(
  z.union([
    z.object({ ean: z.string(), feil: z.literal(true) }),
    z.object({
      ean: z.string(),
      navn: z.string(),
      vekt: z.boolean(),
      priser: z.object({
        Oda: storePriceSchema,
        Meny: storePriceSchema,
        Spar: storePriceSchema,
        Joker: storePriceSchema,
      }),
    }),
  ]),
);

export type PriceHit = z.infer<typeof hitSchema>;
export type BasketProduct = z.infer<typeof basketSchema>[number];

export type PriceService = {
  search(query: string, signal: AbortSignal): Promise<PriceHit[]>;
  basket(eans: string[], signal: AbortSignal): Promise<BasketProduct[]>;
};

/** Client for the optional local price service (ADR-0022). Searches are cached in memory. */
export function createPriceService(baseUrl: string, now: () => Date): PriceService {
  const cache = new Map<string, { at: number; hits: PriceHit[] }>();

  async function get<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
    const response = await fetch(new URL(path, baseUrl), { signal });
    if (!response.ok) {
      throw new Error(`Price service answered ${response.status}`);
    }
    return schema.parse(await response.json());
  }

  return {
    async search(query, signal) {
      const q = query.trim().slice(0, QUERY_MAX_CHARS);
      const cached = cache.get(q);
      if (cached && now().getTime() - cached.at < CACHE_MS) {
        return cached.hits;
      }
      const hits = await get(`sok?q=${encodeURIComponent(q)}`, searchSchema, signal);
      // The service answers `[]` when every chain failed, so an empty answer is not kept.
      if (hits.length > 0) {
        cache.delete(q);
        cache.set(q, { at: now().getTime(), hits });
        const oldest = cache.keys().next().value;
        if (cache.size > CACHE_ENTRIES && oldest !== undefined) {
          cache.delete(oldest);
        }
      }
      return hits;
    },
    basket(eans, signal) {
      return get(`kurv?v=${eans.join(',')}`, basketSchema, signal);
    },
  };
}

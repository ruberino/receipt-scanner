import { z } from 'zod';

/** The chains the price check compares. Kiwi is left out: the price service only has a few of its prices. */
export const PRICE_STORES = ['Oda', 'Meny', 'Spar', 'Joker'] as const;

export const priceStoreSchema = z.enum(PRICE_STORES);

export type PriceStore = z.infer<typeof priceStoreSchema>;

const oreSchema = z.number().int().nullable();

export const priceCheckSchema = z.object({
  /** Unchecked items on the list. */
  itemCount: z.number().int(),
  /** Items that every compared store has, which `comparableOre` is the sum of. */
  comparableCount: z.number().int(),
  /** True when some search or price lookup failed, so a price may be missing that exists. */
  incomplete: z.boolean(),
  /** Stores with at least one price, cheapest comparable sum first. */
  stores: z.array(
    z.object({
      store: priceStoreSchema,
      /** `null` when the store has too few of the items to be compared. */
      comparableOre: z.number().int().nullable(),
      totalOre: z.number().int(),
      itemCount: z.number().int(),
    }),
  ),
  items: z.array(
    z.object({
      itemId: z.number().int(),
      name: z.string(),
      quantity: z.number().int(),
      match: z
        .object({
          name: z.string(),
          approximate: z.boolean(),
          /** Sold by weight: in no sum. `prices` are per kg or per piece; the service does not say which. */
          byWeight: z.boolean(),
          prices: z.object({ Oda: oreSchema, Meny: oreSchema, Spar: oreSchema, Joker: oreSchema }),
        })
        .nullable(),
    }),
  ),
});

export type PriceCheck = z.infer<typeof priceCheckSchema>;

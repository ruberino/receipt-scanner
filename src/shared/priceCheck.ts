import { z } from 'zod';

/** The chains the price service is asked about. It has only a few of Kiwi's prices, so Kiwi is not one. */
export const PRICE_STORES = ['Oda', 'Meny', 'Spar', 'Joker'] as const;

export const priceStoreSchema = z.enum(PRICE_STORES);

export type PriceStore = z.infer<typeof priceStoreSchema>;

/** Chains priced from the household's own receipts instead (ADR-0024). */
export const RECEIPT_CHAINS = ['Kiwi'] as const;

const receiptPriceSchema = z.object({
  store: z.enum(RECEIPT_CHAINS),
  ore: z.number().int(),
  date: z.string(),
  /** True when the purchase was another product than the one the price service was asked for. */
  approximate: z.boolean(),
});

export type ReceiptPrice = z.infer<typeof receiptPriceSchema>;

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
      store: z.enum([...PRICE_STORES, ...RECEIPT_CHAINS]),
      /** `null` when the store has too few of the items to be compared. */
      comparableOre: z.number().int().nullable(),
      totalOre: z.number().int(),
      itemCount: z.number().int(),
      /** Set for a receipt chain only: the first and last purchase date behind its sums. */
      bought: z.object({ from: z.string(), to: z.string() }).optional(),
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
      /** Absent when no receipt chain has a price for the item. */
      receiptPrices: z.array(receiptPriceSchema).optional(),
    }),
  ),
});

export type PriceCheck = z.infer<typeof priceCheckSchema>;

import { z } from 'zod';

export const ACTION_SLUGS = [
  'create-list',
  'reopen-list',
  'add-item',
  'toggle-item',
  'edit-item',
  'remove-item',
  'refresh-suggestions',
  'finish-trip',
  'delete-list',
  'ai-proposal',
  'add-proposed',
  'price-check',
  'take-photo',
  'choose-image',
  'scan',
  'edit-receipt',
  'edit-line',
  'rematch-receipt',
  'reread-receipt',
  'finish-review',
  'group-products',
  'merge-product',
] as const;

export type ActionSlug = (typeof ACTION_SLUGS)[number];

export function isActionSlug(value: string): value is ActionSlug {
  return (ACTION_SLUGS as readonly string[]).includes(value);
}

export const CLIENT_USAGE_KINDS = [
  'feedback',
  'search_miss',
  'client_error',
  'slow',
  'api_error',
  'action',
] as const;

export type ClientUsageKind = (typeof CLIENT_USAGE_KINDS)[number];
export type UsageKind = ClientUsageKind | 'server_error';

/** Shown when a request gets no answer; being offline is not an error worth logging. */
export const NETWORK_MESSAGE = 'Uten nett. Dette krever dekning.';

export const USAGE_DETAIL_MAX = 500;
export const FEEDBACK_MAX = 1000;
export const USAGE_BATCH_MAX = 50;
export const USAGE_DURATION_MAX_MS = 3_600_000;

export function detailLimit(kind: UsageKind): number {
  return kind === 'feedback' ? FEEDBACK_MAX : USAGE_DETAIL_MAX;
}

/** The route pattern of a path: no query string, and no concrete id. */
export function routePattern(path: string): string {
  return (path.split(/[?#]/)[0] ?? '').replace(/\/\d+(?=\/|$)/g, '/:id');
}

const usageEventSchema = z
  .object({
    kind: z.enum(CLIENT_USAGE_KINDS),
    page: z.string().max(200).transform(routePattern),
    detail: z.string().min(1).max(FEEDBACK_MAX),
    durationMs: z.number().int().min(0).max(USAGE_DURATION_MAX_MS).optional(),
  })
  .strict()
  .refine((event) => event.detail.length <= detailLimit(event.kind), { path: ['detail'] })
  .refine((event) => event.kind !== 'action' || isActionSlug(event.detail), { path: ['detail'] });

export const usageBatchSchema = z
  .object({ events: z.array(usageEventSchema).min(1).max(USAGE_BATCH_MAX) })
  .strict();

export type UsageEventInput = z.infer<typeof usageEventSchema>;

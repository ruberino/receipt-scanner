import type { FastifyInstance } from 'fastify';
import { todayInOslo } from '../../shared/dates.ts';
import { computeSuggestions } from '../domain/suggestions.ts';
import { dropFuturePurchases, loadProductHistories } from '../domain/productStats.ts';

export type SuggestionsRouteOptions = {
  /** Same clock the receipts routes get, so `todayInOslo` is deterministic in tests. */
  now: () => Date;
};

export default async function suggestionsRoutes(
  app: FastifyInstance,
  options: SuggestionsRouteOptions,
): Promise<void> {
  app.get('/api/suggestions', async () => {
    const today = todayInOslo(options.now());
    return computeSuggestions(dropFuturePurchases(loadProductHistories(app.db), today), today);
  });
}

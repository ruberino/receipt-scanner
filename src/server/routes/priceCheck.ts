import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { todayInOslo } from '../../shared/dates.ts';
import { shoppingListItems, shoppingLists } from '../db/schema.ts';
import { checkPrices } from '../domain/priceCheck.ts';
import { NotFoundError, PriceServiceError } from '../lib/errors.ts';
import { createPriceService } from '../lib/priceService.ts';

export type PriceCheckRouteOptions = {
  /** `PRICE_API_URL`; undefined turns the feature off (ADR-0022). */
  priceApiUrl: string | undefined;
  now: () => Date;
};

const idParamsSchema = z.object({ id: z.coerce.number().int().positive() });

export default async function priceCheckRoutes(
  app: FastifyInstance,
  options: PriceCheckRouteOptions,
): Promise<void> {
  const service =
    options.priceApiUrl === undefined ? null : createPriceService(options.priceApiUrl, options.now);

  app.get('/api/shopping-lists/:id/prices', async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    if (service === null) {
      throw new NotFoundError('Prissjekk er ikke slått på');
    }
    const list = app.db.select().from(shoppingLists).where(eq(shoppingLists.id, id)).get();
    if (!list) {
      throw new NotFoundError('Handlelisten finnes ikke');
    }
    const items = app.db
      .select()
      .from(shoppingListItems)
      .where(and(eq(shoppingListItems.listId, id), eq(shoppingListItems.checked, 0)))
      .orderBy(shoppingListItems.position)
      .all();

    const startedAt = Date.now();
    const today = todayInOslo(options.now());
    const result = await checkPrices(app.db, service, items, today).catch((cause: unknown) => {
      throw new PriceServiceError({ cause });
    });
    request.log.info(
      {
        listId: id,
        itemCount: result.itemCount,
        matched: result.items.filter((item) => item.match !== null).length,
        incomplete: result.incomplete,
        durationMs: Date.now() - startedAt,
      },
      'Price check done',
    );
    return result;
  });
}

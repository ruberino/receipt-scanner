import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { usageBatchSchema } from '../../shared/usage.ts';
import { usageEvents } from '../db/schema.ts';
import { summariseUsage } from '../domain/usage.ts';

const summaryQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

export type UsageEventsRouteOptions = {
  now: () => Date;
};

export default async function usageEventsRoutes(
  app: FastifyInstance,
  options: UsageEventsRouteOptions,
): Promise<void> {
  app.post('/api/usage-events', async (request, reply) => {
    const { events } = usageBatchSchema.parse(request.body);
    const createdAt = options.now().toISOString();
    app.db
      .insert(usageEvents)
      .values(events.map((event) => ({ ...event, createdAt })))
      .run();
    reply.status(204).send();
  });

  app.get('/api/usage-events/summary', async (request) => {
    const { days } = summaryQuerySchema.parse(request.query);
    return summariseUsage(app.db, days, options.now());
  });
}

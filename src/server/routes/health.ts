import type { FastifyInstance } from 'fastify';

export type HealthRouteOptions = {
  version: string;
  replicationEnabled: boolean;
  /** Whether `PRICE_API_URL` is set; the client hides the price check button when off (ADR-0022). */
  priceCheckEnabled: boolean;
  /** The extraction/matching provider's model name (ADR-0015), so an operator can see which one is live. */
  model: string;
  /** The `purpose: 'propose'` provider's model name; equals `model` unless `LLM_PROVIDER_PROPOSE` is set (ADR-0017). */
  proposalModel: string;
};

export default async function healthRoutes(
  app: FastifyInstance,
  options: HealthRouteOptions,
): Promise<void> {
  // Never calls the LLM (ADR-0011).
  app.get('/api/health', async () => ({
    status: 'ok',
    version: options.version,
    queueLength: app.receiptProcessor.queueLength(),
    replication: options.replicationEnabled ? 'on' : 'off',
    priceCheck: options.priceCheckEnabled ? 'on' : 'off',
    model: options.model,
    proposalModel: options.proposalModel,
  }));
}

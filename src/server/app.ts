import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { configWarnings, type Config } from './config.ts';
import type { AppDatabase } from './db/client.ts';
import { openDatabase } from './db/client.ts';
import { runMigrations } from './db/migrate.ts';
import { pruneUsageEvents, recordServerError } from './domain/usage.ts';
import {
  AppError,
  NotFoundError,
  ValidationError,
  appErrorFromHttpError,
  toErrorResponse,
} from './lib/errors.ts';
import { createReceiptProcessor, type ReceiptProcessor } from './jobs/receiptProcessor.ts';
import { activeModels, createLlmClient } from './llm/OpenAiCompatibleClient.ts';
import type { LlmClient } from './llm/LlmClient.ts';
import authPlugin from './plugins/auth.ts';
import healthRoutes from './routes/health.ts';
import priceCheckRoutes from './routes/priceCheck.ts';
import productsRoutes from './routes/products.ts';
import receiptImportRoutes from './routes/receiptImport.ts';
import receiptLinesRoutes from './routes/receiptLines.ts';
import receiptsRoutes from './routes/receipts.ts';
import shoppingListsRoutes from './routes/shoppingLists.ts';
import statsRoutes from './routes/stats.ts';
import suggestionsRoutes from './routes/suggestions.ts';
import usageEventsRoutes from './routes/usageEvents.ts';

declare module 'fastify' {
  interface FastifyInstance {
    db: AppDatabase;
    sqlite: InstanceType<typeof Database>;
    llm: LlmClient;
    receiptProcessor: ReceiptProcessor;
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const clientDistDir = path.join(repoRoot, 'dist', 'client');

function readVersion(): string {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf-8')) as {
    version: string;
  };
  return pkg.version;
}

export type LogStream = { write(message: string): void };

export type BuildAppOptions = {
  config: Config;
  /** Overrides `config.databasePath`; tests pass `:memory:` or a temporary file. */
  databasePath?: string;
  /** Where pino writes; tests capture log lines through it. */
  logStream?: LogStream;
  /** Overrides the directory `dist/client` is served from in production; tests point this at a fixture. */
  clientDir?: string;
  /** Overrides the LLM client; otherwise `createLlmClient` builds one from config. Tests inject a `FakeLlmClient`. */
  llmClient?: LlmClient;
  /** Overrides the job runner's clock; tests pin it for deterministic `todayInOslo` results. */
  now?: () => Date;
  /** better-sqlite3's `verbose` hook, one call per executed SQL statement; tests use it to count queries. */
  dbVerbose?: (message?: unknown, ...additionalArgs: unknown[]) => void;
};

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const { config } = options;
  const clientDir = options.clientDir ?? clientDistDir;

  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: ['req.headers.cookie', 'req.headers.authorization'],
      ...(options.logStream ? { stream: options.logStream } : {}),
    },
    trustProxy: config.nodeEnv === 'production',
    // Fastify's default id (req-1, req-2, …) resets every restart; a UUID stays unique across them.
    genReqId: () => randomUUID(),
  });

  for (const warning of configWarnings(config)) {
    app.log.warn(warning);
  }

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    return payload;
  });

  const now = options.now ?? (() => new Date());

  function storeServerError(error: unknown, request: FastifyRequest): void {
    try {
      recordServerError(
        app.db,
        error,
        { method: request.method, route: request.routeOptions.url },
        now(),
      );
    } catch (writeError) {
      request.log.warn({ err: writeError }, 'Could not store the server error');
    }
  }

  app.setErrorHandler((error, request, reply) => {
    const requestId = request.id;

    if (error instanceof ZodError) {
      const validationError = new ValidationError('Ugyldig forespørsel', error.issues);
      reply.status(validationError.statusCode).send(toErrorResponse(validationError, requestId));
      return;
    }

    if (error instanceof AppError) {
      if (error.statusCode >= 500) {
        request.log.error({ err: error, requestId }, error.message);
        storeServerError(error, request);
      }
      reply.status(error.statusCode).send(toErrorResponse(error, requestId));
      return;
    }

    const mapped = appErrorFromHttpError(error);
    if (mapped) {
      // Log the original Fastify/plugin error, not the Norwegian-mapped one, so the real cause stays available for triage.
      request.log.warn({ err: error, requestId }, 'Request rejected');
      reply.status(mapped.statusCode).send(toErrorResponse(mapped, requestId));
      return;
    }

    request.log.error({ err: error, requestId }, 'Unhandled error');
    storeServerError(error, request);
    reply.status(500).send(toErrorResponse(error, requestId));
  });

  app.setNotFoundHandler((request, reply) => {
    const requestId = request.id;

    if (request.url.startsWith('/api/')) {
      const notFound = new NotFoundError();
      reply.status(notFound.statusCode).send(toErrorResponse(notFound, requestId));
      return;
    }

    const accept = request.headers.accept ?? '';
    if (
      config.nodeEnv === 'production' &&
      request.method === 'GET' &&
      accept.includes('text/html')
    ) {
      reply.type('text/html').sendFile('index.html', clientDir);
      return;
    }

    reply.status(404).send('Not found');
  });

  if (config.nodeEnv === 'production') {
    // Without revalidating these two, a phone could keep starting the previous deploy
    // (ADR-0027). The hashed assets they point at may be cached for as long as one likes.
    app.register(fastifyStatic, {
      root: clientDir,
      cacheControl: false,
      setHeaders: (reply, filePath) => {
        const revalidate = ['index.html', 'sw.js'].includes(path.basename(filePath));
        reply.header('cache-control', revalidate ? 'no-cache' : 'public, max-age=0');
      },
    });
  }

  const opened = openDatabase(options.databasePath ?? config.databasePath, {
    verbose: options.dbVerbose,
  });
  const { sqlite, db } = opened;
  runMigrations(opened);
  pruneUsageEvents(db, now());
  app.decorate('db', db);
  app.decorate('sqlite', sqlite);
  app.addHook('onClose', async () => {
    sqlite.close();
  });

  const llmClient = options.llmClient ?? createLlmClient(config, app.log);
  app.decorate('llm', llmClient);

  const receiptProcessor = createReceiptProcessor({
    db,
    sqlite,
    llm: llmClient,
    logger: app.log,
    ...(options.now ? { now: options.now } : {}),
  });
  app.decorate('receiptProcessor', receiptProcessor);
  receiptProcessor.requeueUnfinished();

  app.register(fastifyMultipart, { limits: { fileSize: config.maxUploadBytes, files: 1 } });

  app.register(healthRoutes, {
    version: readVersion(),
    replicationEnabled: config.litestreamBucket !== undefined,
    priceCheckEnabled: config.priceApiUrl !== undefined,
    ...activeModels(config),
  });
  app.register(authPlugin, { config });
  app.register(receiptsRoutes, { now: options.now ?? (() => new Date()) });
  app.register(receiptImportRoutes, {
    now: options.now ?? (() => new Date()),
    maxUploadBytes: config.maxUploadBytes,
  });
  app.register(receiptLinesRoutes);
  app.register(productsRoutes);
  app.register(suggestionsRoutes, { now: options.now ?? (() => new Date()) });
  app.register(shoppingListsRoutes, { now: options.now ?? (() => new Date()) });
  app.register(priceCheckRoutes, {
    priceApiUrl: config.priceApiUrl,
    now: options.now ?? (() => new Date()),
  });
  app.register(statsRoutes, { now: options.now ?? (() => new Date()) });
  app.register(usageEventsRoutes, { now });

  return app;
}

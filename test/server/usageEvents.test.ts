import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { ACTION_SLUGS } from '../../src/shared/usage.ts';
import { AppError } from '../../src/server/lib/errors.ts';
import { createTestApp } from '../helpers/createTestApp.ts';
import { loginCookie } from '../helpers/login.ts';

const NOW = () => new Date('2027-01-31T12:00:00.000Z');

type Row = {
  kind: string;
  page: string;
  detail: string;
  duration_ms: number | null;
  created_at: string;
};

let apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.map((app) => app.close()));
  apps = [];
});

function makeApp(options: Parameters<typeof createTestApp>[0] = {}): FastifyInstance {
  const app = createTestApp({ now: NOW, ...options });
  apps.push(app);
  return app;
}

function rows(app: FastifyInstance): Row[] {
  return app.sqlite.prepare('select * from usage_events order by id').all() as Row[];
}

function seed(app: FastifyInstance, kind: string, detail: string, createdAt: string, ms?: number) {
  app.sqlite
    .prepare(
      'insert into usage_events (kind, page, detail, duration_ms, created_at) values (?, ?, ?, ?, ?)',
    )
    .run(kind, '/', detail, ms ?? null, createdAt);
}

async function post(app: FastifyInstance, events: unknown[]) {
  const cookie = await loginCookie(app);
  return app.inject({
    method: 'POST',
    url: '/api/usage-events',
    headers: { cookie },
    payload: { events },
  });
}

async function summary(app: FastifyInstance, query = '') {
  const cookie = await loginCookie(app);
  const response = await app.inject({
    url: `/api/usage-events/summary${query}`,
    headers: { cookie },
  });
  expect(response.statusCode).toBe(200);
  return response.json();
}

describe('POST /api/usage-events', () => {
  it('answers 401 without the cookie', async () => {
    const response = await makeApp().inject({
      method: 'POST',
      url: '/api/usage-events',
      payload: { events: [{ kind: 'feedback', page: '/', detail: 'x' }] },
    });

    expect(response.statusCode).toBe(401);
  });

  it('stores the batch with the server clock and answers 204', async () => {
    const app = makeApp();

    const response = await post(app, [
      { kind: 'slow', page: '/products', detail: 'GET /api/products', durationMs: 1500 },
      { kind: 'feedback', page: '/', detail: 'Knappen er liten' },
    ]);

    expect(response.statusCode).toBe(204);
    expect(rows(app)).toMatchObject([
      { kind: 'slow', page: '/products', duration_ms: 1500, created_at: NOW().toISOString() },
      { kind: 'feedback', detail: 'Knappen er liten', duration_ms: null },
    ]);
  });

  it('stores the route pattern, never a concrete id or a query string', async () => {
    const app = makeApp();

    await post(app, [{ kind: 'client_error', page: '/receipts/42?x=1', detail: 'boom' }]);

    expect(rows(app)[0]?.page).toBe('/receipts/:id');
  });

  it.each([
    ['a server_error', { kind: 'server_error', page: '/', detail: 'x' }],
    ['an unknown action', { kind: 'action', page: '/', detail: 'Lettmelk' }],
    ['a detail over 500 characters', { kind: 'client_error', page: '/', detail: 'x'.repeat(501) }],
    ['feedback over 1000 characters', { kind: 'feedback', page: '/', detail: 'x'.repeat(1001) }],
  ])('rejects %s and stores nothing', async (_name, event) => {
    const app = makeApp();

    const response = await post(app, [event]);

    expect(response.statusCode).toBe(400);
    expect(rows(app)).toEqual([]);
  });

  it('takes 50 events and rejects 51', async () => {
    const app = makeApp();
    const event = { kind: 'action', page: '/', detail: ACTION_SLUGS[0] };

    expect((await post(app, Array(50).fill(event))).statusCode).toBe(204);
    expect((await post(app, Array(51).fill(event))).statusCode).toBe(400);
    expect(rows(app)).toHaveLength(50);
  });
});

describe('server_error', () => {
  function withFailingRoutes(app: FastifyInstance) {
    app.get('/api/boom/:id', async () => {
      throw new TypeError('kaboom');
    });
    app.get('/api/bad-gateway', async () => {
      throw new AppError(502, 'INTERNAL', 'Nede');
    });
    app.get('/api/conflict', async () => {
      throw new AppError(409, 'CONFLICT', 'Konflikt');
    });
    return app;
  }

  async function get(app: FastifyInstance, url: string) {
    const cookie = await loginCookie(app);
    return app.inject({ url, headers: { cookie } });
  }

  it('is stored for a 5xx with method, route pattern and error name and message', async () => {
    const app = withFailingRoutes(makeApp());

    await get(app, '/api/boom/7');
    await get(app, '/api/bad-gateway');

    expect(rows(app)).toMatchObject([
      { kind: 'server_error', page: '/api/boom/:id', detail: 'GET TypeError: kaboom' },
      { kind: 'server_error', page: '/api/bad-gateway', detail: 'GET AppError: Nede' },
    ]);
  });

  it('is not stored for a 4xx', async () => {
    const app = withFailingRoutes(makeApp());

    await get(app, '/api/conflict');

    expect(rows(app)).toEqual([]);
  });

  it('leaves the response alone when the write fails', async () => {
    const app = withFailingRoutes(makeApp());
    await app.ready();
    app.sqlite.exec('drop table usage_events');

    const response = await get(app, '/api/boom/7');

    expect(response.statusCode).toBe(500);
    expect(response.json().error).toMatchObject({ code: 'INTERNAL', message: 'Noe gikk galt' });
  });
});

describe('retention', () => {
  it('deletes rows older than 180 days at startup, except feedback', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'usage-'));
    const databasePath = path.join(dir, 'test.db');
    const first = createTestApp({ databasePath, now: NOW });
    const old = '2026-08-01T00:00:00.000Z';
    seed(first, 'action', 'old action', old);
    seed(first, 'feedback', 'old feedback', old);
    seed(first, 'action', 'recent action', '2026-08-10T00:00:00.000Z');
    await first.close();

    const second = createTestApp({ databasePath, now: NOW });

    expect(rows(second).map((row) => row.detail)).toEqual(['old feedback', 'recent action']);
    await second.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('GET /api/usage-events/summary', () => {
  it('answers 401 without the cookie', async () => {
    const response = await makeApp().inject({ url: '/api/usage-events/summary' });

    expect(response.statusCode).toBe(401);
  });

  it('lists feedback newest first and groups the rest by frequency', async () => {
    const app = makeApp();
    seed(app, 'feedback', 'first', '2027-01-10T00:00:00.000Z');
    seed(app, 'feedback', 'second', '2027-01-20T00:00:00.000Z');
    seed(app, 'search_miss', 'tofu', '2027-01-10T00:00:00.000Z');
    seed(app, 'search_miss', 'kimchi', '2027-01-11T00:00:00.000Z');
    seed(app, 'search_miss', 'kimchi', '2027-01-12T00:00:00.000Z');
    for (const ms of [1100, 1300, 5000, 1200]) {
      seed(app, 'slow', 'GET /api/products', '2027-01-15T00:00:00.000Z', ms);
    }

    const body = await summary(app);

    expect(body.feedback).toEqual([
      { text: 'second', page: '/', createdAt: '2027-01-20T00:00:00.000Z' },
      { text: 'first', page: '/', createdAt: '2027-01-10T00:00:00.000Z' },
    ]);
    expect(body.searchMisses).toEqual([
      { page: '/', detail: 'kimchi', count: 2, lastAt: '2027-01-12T00:00:00.000Z' },
      { page: '/', detail: 'tofu', count: 1, lastAt: '2027-01-10T00:00:00.000Z' },
    ]);
    expect(body.slow).toEqual([
      {
        page: '/',
        detail: 'GET /api/products',
        count: 4,
        lastAt: '2027-01-15T00:00:00.000Z',
        maxMs: 5000,
        medianMs: 1250,
      },
    ]);
    expect(body).toMatchObject({ clientErrors: [], apiErrors: [], serverErrors: [] });
  });

  it('counts actions and includes the unused ones with 0', async () => {
    const app = makeApp();
    seed(app, 'action', 'scan', '2027-01-15T00:00:00.000Z');
    seed(app, 'action', 'scan', '2027-01-16T00:00:00.000Z');

    const { actions } = await summary(app);

    expect(actions[0]).toEqual({ action: 'scan', count: 2 });
    expect(actions).toHaveLength(ACTION_SLUGS.length);
    expect(actions.at(-1).count).toBe(0);
  });

  it('only looks back the asked number of days, 30 by default', async () => {
    const app = makeApp();
    seed(app, 'feedback', 'ten days', '2027-01-21T12:00:00.000Z');
    seed(app, 'feedback', 'forty days', '2026-12-22T12:00:00.000Z');

    expect((await summary(app)).feedback).toHaveLength(1);
    expect((await summary(app, '?days=60')).feedback).toHaveLength(2);
    expect((await summary(app, '?days=5')).feedback).toHaveLength(0);
  });
});

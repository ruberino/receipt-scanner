import { and, desc, gte, lt, ne } from 'drizzle-orm';
import { ACTION_SLUGS, USAGE_DETAIL_MAX } from '../../shared/usage.ts';
import type { AppDatabase } from '../db/client.ts';
import { usageEvents } from '../db/schema.ts';

const RETENTION_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

function daysBefore(now: Date, days: number): string {
  return new Date(now.getTime() - days * DAY_MS).toISOString();
}

export function pruneUsageEvents(db: AppDatabase, now: Date): void {
  db.delete(usageEvents)
    .where(
      and(
        lt(usageEvents.createdAt, daysBefore(now, RETENTION_DAYS)),
        ne(usageEvents.kind, 'feedback'),
      ),
    )
    .run();
}

export function recordServerError(
  db: AppDatabase,
  error: unknown,
  request: { method: string; route: string | undefined },
  now: Date,
): void {
  const { name, message } = error instanceof Error ? error : new Error(String(error));
  db.insert(usageEvents)
    .values({
      kind: 'server_error',
      page: request.route ?? 'unknown',
      detail: `${request.method} ${name}: ${message}`.slice(0, USAGE_DETAIL_MAX),
      createdAt: now.toISOString(),
    })
    .run();
}

type Row = typeof usageEvents.$inferSelect;

type Group = { page: string; detail: string; count: number; lastAt: string; durations: number[] };

/** Rows must be newest first, so a group's first row dates it. */
function group(rows: Row[]): Group[] {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const key = JSON.stringify([row.page, row.detail]);
    const existing = groups.get(key) ?? {
      page: row.page,
      detail: row.detail,
      count: 0,
      lastAt: row.createdAt,
      durations: [],
    };
    existing.count += 1;
    if (row.durationMs !== null) {
      existing.durations.push(row.durationMs);
    }
    groups.set(key, existing);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : Math.round(((sorted[middle - 1] ?? 0) + upper) / 2);
}

export function summariseUsage(db: AppDatabase, days: number, now: Date) {
  const rows = db
    .select()
    .from(usageEvents)
    .where(gte(usageEvents.createdAt, daysBefore(now, days)))
    .orderBy(desc(usageEvents.createdAt), desc(usageEvents.id))
    .all();
  const ofKind = (kind: string) => rows.filter((row) => row.kind === kind);
  const grouped = (kind: string) =>
    group(ofKind(kind)).map(({ durations: _durations, ...rest }) => rest);

  const actionRows = ofKind('action');

  return {
    days,
    feedback: ofKind('feedback').map((row) => ({
      text: row.detail,
      page: row.page,
      createdAt: row.createdAt,
    })),
    searchMisses: grouped('search_miss'),
    clientErrors: grouped('client_error'),
    apiErrors: grouped('api_error'),
    serverErrors: grouped('server_error'),
    slow: group(ofKind('slow')).map(({ durations, ...rest }) => ({
      ...rest,
      maxMs: Math.max(0, ...durations),
      medianMs: median(durations),
    })),
    actions: ACTION_SLUGS.map((action) => ({
      action,
      count: actionRows.filter((row) => row.detail === action).length,
    })).sort((a, b) => b.count - a.count),
  };
}

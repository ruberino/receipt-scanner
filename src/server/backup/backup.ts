import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { addDays, todayInOslo } from '../../shared/dates';

const COPIES_KEPT = 30;
const COPY_HOUR = 20;
const COPY_NAME = /^receipt-scanner-\d{4}-\d{2}-\d{2}\.db$/;

const OSLO_HOUR = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Oslo',
  hour: '2-digit',
  hourCycle: 'h23',
});

export type BackupLog = {
  info: (context: object, message: string) => void;
  error: (context: object, message: string) => void;
};

export type BackupOptions = {
  dbPath: string;
  backupDir: string;
  log: BackupLog;
  now?: () => Date;
};

const copyName = (date: string) => `receipt-scanner-${date}.db`;

const isPastCopyHour = (now: Date) => Number(OSLO_HOUR.format(now)) >= COPY_HOUR;

/** The first Oslo date whose 20:00 copy is still ahead. */
function nextCopyDate(now: Date): string {
  const today = todayInOslo(now);
  return isPastCopyHour(now) ? addDays(today, 1) : today;
}

function removeWithSidecars(file: string): void {
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    rmSync(file + suffix, { force: true });
  }
}

/** Writes a checked copy of the database to `target`, which is replaced only when the check passes. */
async function writeCopy(dbPath: string, target: string): Promise<void> {
  const partial = `${target}.partial`;
  removeWithSidecars(partial);
  try {
    const source = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      await source.backup(partial);
    } finally {
      source.close();
    }
    const copy = new Database(partial, { fileMustExist: true });
    try {
      // A single file, with no -wal or -shm beside it to lose when it is moved.
      copy.pragma('journal_mode = DELETE');
      const result = copy.pragma('integrity_check', { simple: true });
      if (result !== 'ok') {
        throw new Error(`integrity_check failed: ${String(result)}`);
      }
    } finally {
      copy.close();
    }
    renameSync(partial, target);
  } finally {
    removeWithSidecars(partial);
  }
}

function removeExpiredCopies(backupDir: string): string[] {
  const expired = readdirSync(backupDir)
    .filter((name) => COPY_NAME.test(name))
    .sort()
    .slice(0, -COPIES_KEPT);
  for (const name of expired) {
    rmSync(join(backupDir, name));
  }
  return expired;
}

/**
 * Daily copies of the database: at 20:00 in Oslo, and at start when today has none.
 * `tick` is meant to be called every minute; comparing the wall clock instead of sleeping until
 * 20:00 means a machine that slept through it copies when it wakes.
 */
export function createBackupRunner({
  dbPath,
  backupDir,
  log,
  now = () => new Date(),
}: BackupOptions) {
  let pending = nextCopyDate(now());

  async function copyToday(): Promise<void> {
    const file = copyName(todayInOslo(now()));
    try {
      mkdirSync(backupDir, { recursive: true });
      await writeCopy(dbPath, join(backupDir, file));
      const sizeBytes = statSync(join(backupDir, file)).size;
      const removed = removeExpiredCopies(backupDir);
      log.info({ file, sizeBytes, removed }, 'database copied');
    } catch (error) {
      log.error({ err: error, file }, 'database copy failed');
    }
  }

  return {
    async start(): Promise<void> {
      pending = nextCopyDate(now());
      if (!existsSync(join(backupDir, copyName(todayInOslo(now()))))) {
        await copyToday();
      }
    },
    async tick(): Promise<void> {
      const current = now();
      const today = todayInOslo(current);
      if (today > pending || (today === pending && isPastCopyHour(current))) {
        pending = nextCopyDate(current);
        await copyToday();
      }
    },
  };
}

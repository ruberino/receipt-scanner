import Database from 'better-sqlite3';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBackupRunner } from '../../src/server/backup/backup';

let root: string;
let backupDir: string;
let dbPath: string;
let source: Database.Database;
let clock: Date;
let errors: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'backup-test-'));
  backupDir = join(root, 'backups');
  dbPath = join(root, 'app.db');
  source = new Database(dbPath);
  source.pragma('journal_mode = WAL');
  source.exec('create table receipts (id integer primary key, total integer check (total >= 0))');
  source.exec('insert into receipts (total) values (100), (200), (300)');
  clock = new Date('2027-01-10T09:00:00Z');
  errors = [];
});

afterEach(() => {
  source.close();
  rmSync(root, { recursive: true, force: true });
});

function runner(path = dbPath) {
  return createBackupRunner({
    dbPath: path,
    backupDir,
    now: () => clock,
    log: { info: () => {}, error: (_context, message) => errors.push(message) },
  });
}

const copyName = (date: string) => `receipt-scanner-${date}.db`;
const files = () => readdirSync(backupDir).sort();

function rowsIn(name: string): number {
  const copy = new Database(join(backupDir, name), { readonly: true });
  try {
    return copy.prepare('select count(*) from receipts').pluck().get() as number;
  } finally {
    copy.close();
  }
}

function addReceipt(total: number): void {
  source.prepare('insert into receipts (total) values (?)').run(total);
}

function breakSource(): void {
  source.pragma('ignore_check_constraints = ON');
  addReceipt(-1);
}

describe('backup at start', () => {
  it('writes one self-contained dated file with every row, including those still in the WAL', async () => {
    await runner().start();

    expect(files()).toEqual([copyName('2027-01-10')]);
    expect(rowsIn(copyName('2027-01-10'))).toBe(3);
  });

  it('names the file after the date in Oslo, not in UTC', async () => {
    clock = new Date('2027-01-10T23:30:00Z');

    await runner().start();

    expect(files()).toEqual([copyName('2027-01-11')]);
  });

  it('does not copy again when today already has a copy', async () => {
    await runner().start();
    addReceipt(400);

    await runner().start();

    expect(rowsIn(copyName('2027-01-10'))).toBe(3);
  });
});

describe('daily schedule', () => {
  it.each([
    ['winter time', '2027-01-10T18:59:00Z', '2027-01-10T19:00:00Z'],
    ['the day summer time starts', '2027-03-28T17:59:00Z', '2027-03-28T18:00:00Z'],
    ['the day summer time ends', '2027-10-31T18:59:00Z', '2027-10-31T19:00:00Z'],
  ])('copies at 20:00 in Oslo on %s', async (_label, before, at) => {
    const date = at.slice(0, 10);
    clock = new Date(`${date}T06:00:00Z`);
    const backups = runner();
    await backups.start();
    addReceipt(400);

    clock = new Date(before);
    await backups.tick();
    expect(rowsIn(copyName(date))).toBe(3);

    clock = new Date(at);
    await backups.tick();
    expect(rowsIn(copyName(date))).toBe(4);
  });

  it('copies once an evening, and again the next evening', async () => {
    clock = new Date('2027-01-10T19:30:00Z');
    const backups = runner();
    await backups.start();
    addReceipt(400);

    clock = new Date('2027-01-10T22:00:00Z');
    await backups.tick();
    expect(rowsIn(copyName('2027-01-10'))).toBe(3);

    clock = new Date('2027-01-11T19:00:00Z');
    await backups.tick();
    expect(rowsIn(copyName('2027-01-11'))).toBe(4);
  });

  it('catches up on the first tick when the machine slept through 20:00', async () => {
    const backups = runner();
    await backups.start();

    clock = new Date('2027-01-11T06:00:00Z');
    await backups.tick();

    expect(files()).toEqual([copyName('2027-01-10'), copyName('2027-01-11')]);
  });
});

describe('a failed copy', () => {
  it('keeps the earlier copy of the day when the new one fails its integrity check', async () => {
    const backups = runner();
    await backups.start();
    breakSource();

    clock = new Date('2027-01-10T19:00:00Z');
    await backups.tick();

    expect(files()).toEqual([copyName('2027-01-10')]);
    expect(rowsIn(copyName('2027-01-10'))).toBe(3);
    expect(errors).toHaveLength(1);
  });

  it('removes no old copies', async () => {
    await runner().start();
    const old = Array.from({ length: 35 }, (_, i) =>
      copyName(`2026-03-${String(i).padStart(2, '0')}`),
    );
    for (const name of old) writeFileSync(join(backupDir, name), 'old');
    breakSource();

    clock = new Date('2027-01-11T09:00:00Z');
    await runner().start();

    expect(files()).toEqual([...old, copyName('2027-01-10')]);
  });

  it('logs a missing database instead of creating one or crashing', async () => {
    await runner(join(root, 'missing.db')).start();

    expect(files()).toEqual([]);
    expect(readdirSync(root)).not.toContain('missing.db');
    expect(errors).toHaveLength(1);
  });
});

describe('retention', () => {
  it('keeps the 30 newest copies and leaves every other file alone', async () => {
    await runner().start();
    const old = Array.from({ length: 31 }, (_, i) =>
      copyName(`2026-12-${String(i + 1).padStart(2, '0')}`),
    );
    const others = [
      'receipt-scanner-2020-01-01.db.bak',
      'receipt-scanner-before-move.db',
      'kvitteringer-2020-01-01.db',
      'notes.txt',
    ];
    for (const name of [...old, ...others]) writeFileSync(join(backupDir, name), 'x');

    clock = new Date('2027-01-11T09:00:00Z');
    await runner().start();

    const kept = [...old.slice(3), copyName('2027-01-10'), copyName('2027-01-11')];
    expect(files()).toEqual([...kept, ...others].sort());
  });
});

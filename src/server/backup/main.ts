import { setTimeout as sleep } from 'node:timers/promises';
import { pino } from 'pino';
import { createBackupRunner } from './backup';

const TICK_MS = 60_000;

const log = pino({ level: process.env.LOG_LEVEL || 'info' });
const runner = createBackupRunner({
  dbPath: process.env.DATABASE_PATH || '/data/receipt-scanner.db',
  backupDir: process.env.BACKUP_DIR || '/backups',
  log,
});

await runner.start();
for (;;) {
  await sleep(TICK_MS);
  await runner.tick();
}

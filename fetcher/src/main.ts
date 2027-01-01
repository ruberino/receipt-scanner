import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createAppClient } from './appClient.ts';
import { VNC_PORT, openBrowser, type Browser } from './browser.ts';
import { convertOda, convertTrumf } from './convert.ts';
import { SHOPS, runFetch, type RunResult, type ShopId, type ShopResult } from './run.ts';
import { isStale, nextRun, parseSchedule } from './schedule.ts';
import { createPageServer } from './server.ts';

const dataDir = process.env.DATA_DIR ?? '/data';
const appUrl = process.env.APP_URL ?? 'http://app:8080';
const password = process.env.APP_PASSWORD ?? '';
const schedule = parseSchedule(process.env.FETCH_SCHEDULE || 'sun 18:00');
const loginWaitMs = Number(process.env.LOGIN_WAIT_MINUTES || 300) * 60 * 1000;
const stateFile = path.join(dataDir, 'state.json');
const convert = { trumf: convertTrumf, oda: convertOda };
const app = createAppClient(appUrl, password);

type Phase = 'idle' | 'waiting-app' | 'fetching' | 'login';
type State = {
  lastSuccess: string | null;
  lastRun: {
    started: string;
    finished: string | null;
    error: string | null;
    shops: Record<ShopId, ShopResult> | null;
  } | null;
};

function load(): State {
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8')) as State;
  } catch {
    return { lastSuccess: null, lastRun: null };
  }
}

function save() {
  writeFileSync(`${stateFile}.tmp`, JSON.stringify(state));
  renameSync(`${stateFile}.tmp`, stateFile);
}

function log(message: string) {
  console.log(`${new Date().toISOString()} ${message}`);
}

mkdirSync(dataDir, { recursive: true });
const state = load();
let phase: Phase = 'idle';
let running = false;
let stopping = false;
let browser: Browser | null = null;
let asked = false;
let next = nextRun(new Date(), schedule);

async function fetchReceipts() {
  if (running || stopping) {
    return;
  }
  running = true;
  const lastRun: NonNullable<State['lastRun']> = {
    started: new Date().toISOString(),
    finished: null,
    error: null,
    shops: null,
  };
  state.lastRun = lastRun;
  try {
    phase = 'waiting-app';
    while (!(await app.isUp())) {
      await sleep(10_000);
    }
    phase = 'fetching';
    log('Henter kvitteringer');
    browser = await openBrowser(path.join(dataDir, 'profile'));
    const current = browser;
    const result: RunResult = await runFetch(
      {
        open: (shop) => current.open(shop),
        attempt: (shop) => current.attempt(shop),
        address: (shop) => current.address(shop),
        requested() {
          const was = asked;
          asked = false;
          return was;
        },
        async importShop(shop, data) {
          const { receipts, errors } = convert[shop](data);
          const outcome = await app.importReceipts(receipts);
          return { ...outcome, fetched: data.length, errors: [...errors, ...outcome.errors] };
        },
        async showLogin() {
          phase = 'login';
          current.showView();
          log('Venter på innlogging');
        },
        async hideLogin() {
          current.hideView();
          page.disconnectViewers();
          phase = 'fetching';
        },
        sleep: (ms) => sleep(ms),
        now: Date.now,
        report(shops) {
          lastRun.shops = shops;
          save();
        },
      },
      loginWaitMs,
    );
    lastRun.shops = result.shops;
    if (result.success) {
      state.lastSuccess = new Date().toISOString();
    }
    for (const { id, name } of SHOPS) {
      const shop = result.shops[id];
      log(
        `${name}: ${shop.state}, ${shop.fetched} hentet, ${shop.created.length} nye, ${shop.existing} fantes`,
      );
      if (shop.note) {
        log(`${name}: ${shop.note}`);
      }
      shop.errors.forEach((error) => log(`${name}: FEIL ${error}`));
    }
  } catch (error) {
    lastRun.error = (error as Error).message;
    log(`FEIL: ${lastRun.error}`);
  } finally {
    await browser?.close();
    browser = null;
    lastRun.finished = new Date().toISOString();
    phase = 'idle';
    running = false;
    save();
  }
}

const page = createPageServer({
  status: () => ({ phase, next: next.toISOString(), ...state }),
  // While a login is waited for, the button asks for a new try in the run that waits.
  fetchNow() {
    if (phase === 'login') {
      asked = true;
    } else {
      void fetchReceipts();
    }
  },
  viewOpen: () => phase === 'login',
  vncPort: VNC_PORT,
  publicDir: path.join(import.meta.dirname, '../public'),
  novncDir: '/usr/share/novnc',
});

async function stop() {
  stopping = true;
  await browser?.close();
  process.exit(0);
}
process.once('SIGTERM', () => void stop());
process.once('SIGINT', () => void stop());

page.server.listen(6080, '0.0.0.0', () => log(`Klar. Neste henting ${next.toISOString()}`));

// A tick rather than one long timer, which drifts when the PC sleeps.
setInterval(() => {
  if (Date.now() >= next.getTime()) {
    next = nextRun(new Date(), schedule);
    void fetchReceipts();
  }
}, 30_000);

if (isStale(state.lastSuccess, new Date())) {
  void fetchReceipts();
}

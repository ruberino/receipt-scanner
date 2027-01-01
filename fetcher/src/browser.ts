import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { connectCdp } from './cdp.ts';
import { SHOPS, type Attempt, type ShopId } from './run.ts';
import {
  READ_PAGE_SIGNS,
  failedAttempt,
  fetchOda,
  fetchTrumf,
  isBotCheck,
  isLoginPage,
  safePageError,
  siteAddress,
  skippedNote,
  type PageResult,
  type PageSigns,
} from './shops.ts';

const DISPLAY = ':99';
const SCREEN = { width: 1024, height: 768 };
const FETCH_DAYS = 35;
const SCRIPTS = { trumf: fetchTrumf, oda: fetchOda };
export const VNC_PORT = 6081;
const RFB_PORT = 5900;

type Send = ReturnType<typeof connectCdp>;
type Target = { targetId: string; type: string; url: string };
type Evaluation = {
  result: { value?: unknown };
  exceptionDetails?: { text: string; exception?: { description?: string } };
};

function start(command: string, args: string[]): ChildProcess {
  const child = spawn(command, args, { stdio: 'ignore', env: { ...process.env, DISPLAY } });
  child.on('error', (error) => console.error(`${command}: ${error.message}`));
  return child;
}

/** Xvfb, a window manager and Chromium with the saved profile, for the length of one fetch. */
export async function openBrowser(profileDir: string) {
  mkdirSync(profileDir, { recursive: true });
  // A restarted or recreated container leaves these behind, and both programs then refuse to start.
  for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    rmSync(path.join(profileDir, name), { force: true });
  }
  rmSync(`/tmp/.X${DISPLAY.slice(1)}-lock`, { force: true });

  const { width, height } = SCREEN;
  const screen = start('Xvfb', [
    DISPLAY,
    '-screen',
    '0',
    `${width}x${height}x24`,
    '-nolisten',
    'tcp',
  ]);
  await sleep(1000);
  const windows = start('openbox', []);
  const chromium = spawn(
    'chromium',
    [
      `--user-data-dir=${profileDir}`,
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      // Keeps session cookies, and so the login, between one fetch and the next.
      '--restore-last-session',
      '--hide-crash-restore-bubble',
      '--disable-dev-shm-usage',
      '--password-store=basic',
      '--lang=nb',
      '--window-position=0,0',
      `--window-size=${width},${height}`,
      '--remote-debugging-pipe',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], env: { ...process.env, DISPLAY } },
  );
  const exited = new Promise<void>((resolve) => {
    chromium.once('exit', () => resolve());
    chromium.once('error', () => resolve());
  });
  const send: Send = connectCdp(chromium.stdio[3] as Writable, chromium.stdio[4] as Readable);
  const sessions = new Map<string, string>();
  let view: ChildProcess[] = [];

  const pages = async () =>
    (await send<{ targetInfos: Target[] }>('Target.getTargets')).targetInfos.filter(
      (target) => target.type === 'page',
    );

  async function evaluate(targetId: string, expression: string): Promise<unknown> {
    let sessionId = sessions.get(targetId);
    if (!sessionId) {
      ({ sessionId } = await send<{ sessionId: string }>('Target.attachToTarget', {
        targetId,
        flatten: true,
      }));
      sessions.set(targetId, sessionId);
    }
    const { result, exceptionDetails } = await send<Evaluation>(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (exceptionDetails) {
      throw new Error(
        safePageError(exceptionDetails.exception?.description ?? exceptionDetails.text),
      );
    }
    return result.value;
  }

  function hideView() {
    view.forEach((child) => child.kill());
    view = [];
  }

  async function close() {
    hideView();
    // Closing through the protocol lets Chromium write its cookies and session to the profile.
    await send('Browser.close').catch(() => {});
    await Promise.race([exited, sleep(10_000)]);
    chromium.kill('SIGKILL');
    windows.kill();
    screen.kill();
  }

  try {
    await send('Browser.getVersion');
    await sleep(2000);
    // Tabs restored from last time would be mistaken for this run's; one blank tab stays.
    const restored = await pages();
    await send('Target.createTarget', { url: 'about:blank' });
    for (const page of restored) {
      await send('Target.closeTarget', { targetId: page.targetId }).catch(() => {});
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    close,
    hideView,

    async address(shop: ShopId) {
      const { url } = SHOPS.find((entry) => entry.id === shop)!;
      return siteAddress(
        (await pages()).map((page) => page.url),
        url,
      );
    },

    async open(shop: ShopId) {
      const { url } = SHOPS.find((entry) => entry.id === shop)!;
      await send('Target.createTarget', { url });
    },

    /** Tries every tab on the shop's own origin; none of them means the login is elsewhere. */
    async attempt(shop: ShopId): Promise<Attempt> {
      const origin = new URL(SHOPS.find((entry) => entry.id === shop)!.url).origin;
      let failure: Attempt = { state: 'login' };
      for (const page of await pages()) {
        if (!page.url.startsWith(`${origin}/`)) {
          continue;
        }
        try {
          if (isBotCheck((await evaluate(page.targetId, READ_PAGE_SIGNS)) as PageSigns)) {
            return { state: 'bot' };
          }
          if (isLoginPage(page.url)) {
            continue;
          }
          const source = `(${SCRIPTS[shop].toString()})(${FETCH_DAYS})`;
          const result = (await evaluate(page.targetId, source)) as PageResult;
          const { data, feil, blocked, skipped } = result;
          const note = skippedNote(skipped);
          return {
            state: 'ok',
            data,
            errors: feil,
            ...(blocked && { blocked }),
            ...(note && { note }),
          };
        } catch (error) {
          failure = failedAttempt((error as Error).message);
        }
      }
      return failure;
    },

    showView() {
      hideView();
      view = [
        start('x11vnc', [
          '-display',
          DISPLAY,
          '-localhost',
          '-rfbport',
          String(RFB_PORT),
          '-forever',
          '-shared',
          '-nopw',
          '-xkb',
          '-quiet',
        ]),
        start('websockify', [`127.0.0.1:${VNC_PORT}`, `127.0.0.1:${RFB_PORT}`]),
      ];
    },
  };
}

export type Browser = Awaited<ReturnType<typeof openBrowser>>;

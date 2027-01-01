export type ShopId = 'trumf' | 'oda';

export const SHOPS: { id: ShopId; name: string; url: string }[] = [
  { id: 'trumf', name: 'Trumf', url: 'https://kiwi.no/trumf-profil/kvitteringer' },
  { id: 'oda', name: 'Oda', url: 'https://oda.com/no/account/orders/' },
];

export type Attempt =
  /** `blocked`: the shop refused partway, and `data` is what was read until then. */
  | { state: 'ok'; data: unknown[]; errors: string[]; blocked?: true; note?: string }
  /** `unsure`: a changed page looks the same. */
  | { state: 'login'; unsure?: true }
  | { state: 'bot' }
  | { state: 'blocked' }
  /** `transient`: the page may only have been on its way somewhere. */
  | { state: 'error'; message: string; transient?: true };

export type Imported = { fetched: number; created: string[]; existing: number; errors: string[] };

export type ShopResult = Imported & {
  state: 'pending' | 'done' | 'login' | 'bot' | 'blocked' | 'error';
  /** Information that is no error. */
  note?: string;
};

export type RunResult = { shops: Record<ShopId, ShopResult>; success: boolean };

export type RunDeps = {
  open(shop: ShopId): Promise<void>;
  attempt(shop: ShopId): Promise<Attempt>;
  /** Where the tab is on the shop's site, '' when elsewhere or on a login page; asks it nothing. */
  address(shop: ShopId): Promise<string>;
  /** Whether the owner has asked for a new try since the last call. */
  requested(): boolean;
  importShop(shop: ShopId, data: unknown[]): Promise<Imported>;
  showLogin(): Promise<void>;
  hideLogin(): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
  report(shops: Record<ShopId, ShopResult>): void;
};

const SETTLE_MS = 6000;
const LOOK_MS = 3000;
const TRY_GAP_MS = 15_000;
const MAX_TRIES = 20;

const blank = (): ShopResult => ({
  state: 'pending',
  fetched: 0,
  created: [],
  existing: 0,
  errors: [],
});

type Waiting = { seen: string; due: boolean; tries: number; triedAt: number };

export async function runFetch(deps: RunDeps, loginWaitMs: number): Promise<RunResult> {
  const shops: Record<ShopId, ShopResult> = { trumf: blank(), oda: blank() };
  const waiting = new Map<ShopId, Waiting>();

  const settle = async (shop: ShopId, attempt: Attempt) => {
    const result = shops[shop];
    if (attempt.state === 'ok') {
      result.note = attempt.note;
      try {
        const imported = await deps.importShop(shop, attempt.data);
        const errors = [...attempt.errors, ...imported.errors];
        const state = attempt.blocked ? 'blocked' : errors.length ? 'error' : 'done';
        Object.assign(result, imported, { errors, state });
      } catch (error) {
        Object.assign(result, { state: 'error', errors: [(error as Error).message] });
      }
    } else if (attempt.state === 'error') {
      Object.assign(result, { state: 'error', errors: [attempt.message] });
    } else {
      const unsure = attempt.state === 'login' && attempt.unsure;
      const errors = unsure ? ['Må logges inn, eller siden er endret'] : [];
      Object.assign(result, { state: attempt.state, errors });
    }
    deps.report(shops);
  };

  for (const { id } of SHOPS) {
    try {
      await deps.open(id);
      await deps.sleep(SETTLE_MS);
      let attempt = await deps.attempt(id);
      if (attempt.state === 'error' && attempt.transient) {
        await deps.sleep(SETTLE_MS);
        attempt = await deps.attempt(id);
      }
      if (attempt.state === 'login') {
        const seen = await deps.address(id);
        waiting.set(id, { seen, due: false, tries: 0, triedAt: deps.now() });
      }
      await settle(id, attempt);
    } catch (error) {
      await settle(id, { state: 'error', message: (error as Error).message });
    }
  }

  /** Each shop's last answer during the wait that did not end it: what it ends with. */
  const unsettled = new Map<ShopId, Attempt>();

  if (waiting.size > 0) {
    const started = deps.now();
    // A press from before the view was there means nothing now.
    deps.requested();
    await deps.showLogin();
    try {
      while (waiting.size > 0 && deps.now() - started < loginWaitMs) {
        await deps.sleep(LOOK_MS);
        if (deps.requested()) {
          waiting.forEach((shop) => (shop.due = true));
        }
        for (const [id, shop] of [...waiting]) {
          const address = await deps.address(id);
          // Tried once the new address has stood still for a moment.
          if (address !== shop.seen) {
            shop.seen = address;
            shop.due = address !== '';
            continue;
          }
          if (!shop.due || deps.now() - shop.triedAt < TRY_GAP_MS) {
            continue;
          }
          const attempt = await deps.attempt(id);
          Object.assign(shop, { due: false, tries: shop.tries + 1, triedAt: deps.now() });
          const passing =
            attempt.state === 'login' || (attempt.state === 'error' && attempt.transient);
          if (passing) {
            unsettled.set(id, attempt);
          } else {
            unsettled.delete(id);
            await settle(id, attempt);
          }
          if (!passing || shop.tries >= MAX_TRIES) {
            waiting.delete(id);
          }
        }
      }
      for (const [id, attempt] of unsettled) {
        await settle(id, attempt);
      }
    } finally {
      await deps.hideLogin();
    }
  }

  return { shops, success: SHOPS.every(({ id }) => shops[id].state === 'done') };
}

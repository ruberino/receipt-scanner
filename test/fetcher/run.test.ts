import { describe, expect, it } from 'vitest';
import { runFetch, type Attempt, type RunDeps, type ShopId } from '../../fetcher/src/run.ts';

const LOGIN: Attempt = { state: 'login' };
const ok: Attempt = { state: 'ok', data: [], errors: [] };
const HOURS = 60 * 60 * 1000;

type Fake = {
  attempts: Record<ShopId, Attempt[]>;
  /** The shop's on-site address at a time; '' while the tab is elsewhere or on a login page. */
  address?: (shop: ShopId, at: number) => string;
  requested?: (at: number) => boolean;
  importFails?: ShopId;
};

/** A login that takes a minute: the tab leaves the shop and comes back. */
const comesBack = (_shop: ShopId, at: number) => (at > 20_000 && at < 60_000 ? '' : 'orders');

/** Each shop answers with its attempts in turn and then repeats the last; time moves with sleep. */
function fake({ attempts, address = comesBack, requested, importFails }: Fake) {
  let clock = 0;
  const events: string[] = [];
  const tries: Record<ShopId, number[]> = { trumf: [], oda: [] };
  const deps: RunDeps = {
    open: async () => {},
    attempt: async (shop) => {
      tries[shop].push(clock);
      const list = attempts[shop];
      return (list.length > 1 ? list.shift() : list[0]) as Attempt;
    },
    address: async (shop) => address(shop, clock),
    requested: () => requested?.(clock) ?? false,
    importShop: async (shop) => {
      if (shop === importFails) {
        throw new Error('appen sa nei');
      }
      events.push(`import ${shop}`);
      return { fetched: 0, created: [], existing: 0, errors: [] };
    },
    showLogin: async () => void events.push('show'),
    hideLogin: async () => void events.push('hide'),
    sleep: async (ms) => void (clock += ms),
    now: () => clock,
    report: () => {},
  };
  return { deps, events, tries, elapsed: () => clock };
}

describe('runFetch', () => {
  it('needs no login view when both shops are logged in', async () => {
    const { deps, events } = fake({ attempts: { trumf: [ok], oda: [ok] } });
    const result = await runFetch(deps, 5 * HOURS);
    expect(events).toEqual(['import trumf', 'import oda']);
    expect(result.success).toBe(true);
  });

  it('shows the view while one shop is logged out and goes on by itself', async () => {
    const { deps, events } = fake({ attempts: { trumf: [LOGIN, ok], oda: [ok] } });
    const result = await runFetch(deps, 5 * HOURS);
    expect(events).toEqual(['import oda', 'show', 'import trumf', 'hide']);
    expect(result.success).toBe(true);
  });

  it('asks a shop nothing while its tab stays where it is', async () => {
    const { deps, events, tries, elapsed } = fake({
      attempts: { trumf: [LOGIN], oda: [LOGIN] },
      address: () => 'orders',
    });
    const result = await runFetch(deps, 5 * HOURS);
    expect(tries.trumf).toHaveLength(1);
    expect(tries.oda).toHaveLength(1);
    expect(events).toEqual(['show', 'hide']);
    expect(elapsed()).toBeGreaterThanOrEqual(5 * HOURS);
    expect(elapsed()).toBeLessThan(5.1 * HOURS);
    expect(result.shops.trumf.state).toBe('login');
    expect(result.success).toBe(false);
  });

  it('does not ask while the tab is away or on a login page', async () => {
    const { deps, tries } = fake({
      attempts: { trumf: [LOGIN], oda: [ok] },
      address: (_shop, at) => (at > 10_000 ? '' : 'orders'),
    });
    await runFetch(deps, HOURS);
    expect(tries.trumf).toHaveLength(1);
  });

  it('tries at most 20 times, 15 seconds apart, while the address keeps changing', async () => {
    const { deps, tries, elapsed } = fake({
      attempts: { trumf: [LOGIN], oda: [ok] },
      address: (_shop, at) => `page-${Math.floor(at / 9000)}`,
    });
    await runFetch(deps, 5 * HOURS);
    const waits = tries.trumf.slice(1);
    expect(waits).toHaveLength(20);
    waits.slice(1).forEach((at, i) => expect(at - waits[i]!).toBeGreaterThanOrEqual(15_000));
    expect(elapsed()).toBeLessThan(HOURS);
  });

  it('tries again when the owner asks for it, though nothing has moved', async () => {
    let asked = false;
    const { deps, events } = fake({
      attempts: { trumf: [LOGIN, ok], oda: [ok] },
      address: () => 'orders',
      requested: (at) => {
        const now = !asked && at > 60_000;
        asked ||= now;
        return now;
      },
    });
    await runFetch(deps, HOURS);
    expect(events).toEqual(['import oda', 'show', 'import trumf', 'hide']);
  });

  it('stops a blocked shop at once and asks for no login', async () => {
    const { deps, events, tries } = fake({
      attempts: { trumf: [{ state: 'blocked' }], oda: [ok] },
    });
    const result = await runFetch(deps, 5 * HOURS);
    expect(tries.trumf).toHaveLength(1);
    expect(events).toEqual(['import oda']);
    expect(result.shops.trumf.state).toBe('blocked');
    expect(result.success).toBe(false);
  });

  it('asks once when the shop answers with an error, and again only for a page in motion', async () => {
    const limited = fake({
      attempts: { trumf: [{ state: 'error', message: 'HTTP 429' }], oda: [ok] },
    });
    await runFetch(limited.deps, HOURS);
    expect(limited.tries.trumf).toHaveLength(1);

    const moving = fake({
      attempts: { trumf: [{ state: 'error', message: 'borte', transient: true }, ok], oda: [ok] },
    });
    await runFetch(moving.deps, HOURS);
    expect(moving.tries.trumf).toHaveLength(2);
    expect(moving.events).toEqual(['import trumf', 'import oda']);
  });

  it('stops a shop that is blocked, limited or shows a bot check during the login', async () => {
    for (const last of [
      { state: 'bot' },
      { state: 'blocked' },
      { state: 'error', message: 'HTTP 429' },
    ] satisfies Attempt[]) {
      const { deps, events, tries } = fake({ attempts: { trumf: [LOGIN, last], oda: [ok] } });
      const result = await runFetch(deps, 5 * HOURS);
      expect(events).toEqual(['import oda', 'show', 'hide']);
      expect(tries.trumf).toHaveLength(2);
      expect(result.shops.trumf.state).toBe(last.state);
    }
  });

  it('imports what was read before the shop blocked the rest', async () => {
    const { deps, events } = fake({
      attempts: {
        trumf: [{ state: 'ok', data: [], errors: ['HTTP 403'], blocked: true }],
        oda: [ok],
      },
    });
    const result = await runFetch(deps, HOURS);
    expect(events).toEqual(['import trumf', 'import oda']);
    expect(result.shops.trumf.state).toBe('blocked');
  });

  it('says so when a login and a changed page look alike', async () => {
    const { deps } = fake({ attempts: { trumf: [{ state: 'login', unsure: true }], oda: [ok] } });
    const result = await runFetch(deps, HOURS);
    expect(result.shops.trumf.errors).toEqual(['Må logges inn, eller siden er endret']);
  });

  it('stays done and says what was skipped', async () => {
    const note = 'Hoppet over: Fuel (1)';
    const { deps } = fake({
      attempts: { trumf: [{ state: 'ok', data: [], errors: [], note }], oda: [ok] },
    });
    const result = await runFetch(deps, HOURS);
    expect(result.shops.trumf).toMatchObject({ state: 'done', note });
    expect(result.success).toBe(true);
  });

  it('ends with the error met during the login, not only with the login', async () => {
    const changed: Attempt = { state: 'error', message: 'Uventet svar', transient: true };
    const { deps, events } = fake({ attempts: { trumf: [LOGIN, changed], oda: [ok] } });
    const result = await runFetch(deps, HOURS);
    expect(result.shops.trumf).toMatchObject({ state: 'error', errors: ['Uventet svar'] });
    expect(events).toEqual(['import oda', 'show', 'hide']);

    const unsure = fake({
      attempts: { trumf: [LOGIN, { state: 'login', unsure: true }], oda: [ok] },
    });
    const second = await runFetch(unsure.deps, HOURS);
    expect(second.shops.trumf.errors).toEqual(['Må logges inn, eller siden er endret']);
  });

  it('lets the other shop through when one fails', async () => {
    const failing = fake({
      attempts: { trumf: [{ state: 'error', message: 'nede' }], oda: [ok] },
    });
    const first = await runFetch(failing.deps, 5 * HOURS);
    expect(failing.events).toEqual(['import oda']);
    expect(first.shops.trumf).toMatchObject({ state: 'error', errors: ['nede'] });

    const refused = fake({ attempts: { trumf: [ok], oda: [ok] }, importFails: 'trumf' });
    const second = await runFetch(refused.deps, 5 * HOURS);
    expect(refused.events).toEqual(['import oda']);
    expect(second.shops.trumf).toMatchObject({ state: 'error', errors: ['appen sa nei'] });
    expect(second.success).toBe(false);
  });

  it('is no success when some receipts were refused', async () => {
    const { deps } = fake({
      attempts: { trumf: [{ state: 'ok', data: [], errors: ['x'] }], oda: [ok] },
    });
    expect((await runFetch(deps, HOURS)).success).toBe(false);
  });
});

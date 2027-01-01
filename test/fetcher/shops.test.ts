import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  failedAttempt,
  fetchOda,
  fetchTrumf,
  isBotCheck,
  safePageError,
  siteAddress,
  skippedNote,
} from '../../fetcher/src/shops.ts';

afterEach(() => vi.unstubAllGlobals());

const answer = (status: number, body = '') => vi.fn(async () => new Response(body, { status }));

const sentToLogin = vi.fn(async () => ({
  status: 200,
  ok: true,
  redirected: true,
  url: 'https://oda.com/no/user/login/?next=x',
  text: async () => '',
  json: async () => ({}),
}));

const flight = (json: string) => `<script>self.__next_f.push([1,${JSON.stringify(json)}])</script>`;

const transaction = (over: Record<string, string> = {}) => ({
  batchId: 'made-up',
  filterCategory: 'KIWI',
  transaksjonKategori: 'ACCRUAL',
  transaksjonsTidspunkt: `$D${new Date().toISOString()}`,
  beskrivelse: 'KIWI Testgata',
  kilde: 'x',
  ...over,
});

const details = flight('"purchaseDetails":{"belop":10,"varelinjer":[]}');

/** The list answers with the transactions, each detail page with the next answer. */
function trumfShop(transactions: unknown[], ...pages: Response[]) {
  const fetch = vi.fn(async (url: string) =>
    url.includes('?')
      ? (pages.shift() ?? new Response(details))
      : new Response(flight(`"transactionsData":${JSON.stringify(transactions)}`)),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('what a shop answers', () => {
  it.each([
    ['trumf', fetchTrumf],
    ['oda', fetchOda],
  ])('%s: only 401 and the login page mean logged out', async (_name, script) => {
    vi.stubGlobal('fetch', answer(401));
    await expect(script(35)).rejects.toThrow(/^IKKE INNLOGGET$/);
    vi.stubGlobal('fetch', sentToLogin);
    await expect(script(35)).rejects.toThrow(/^IKKE INNLOGGET$/);
    for (const status of [403, 429, 503]) {
      const fetch = answer(status);
      vi.stubGlobal('fetch', fetch);
      await expect(script(35)).rejects.toThrow(`HTTP ${status}`);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('trumf without the receipt data may be logged out or changed', async () => {
    vi.stubGlobal('fetch', answer(200, '<html>Logg inn</html>'));
    await expect(fetchTrumf(35)).rejects.toThrow('IKKE INNLOGGET ELLER ENDRET SIDE');
  });

  it.each([
    [429, undefined],
    [500, undefined],
    [403, true],
  ])('trumf stops at %i on a receipt and keeps what it has', async (status, blocked) => {
    const fetch = trumfShop(
      [transaction(), transaction(), transaction()],
      new Response(details),
      new Response('', { status }),
    );
    const result = await fetchTrumf(35);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(result.data).toHaveLength(1);
    expect(result.feil[0]).toContain(`HTTP ${status}`);
    expect(result.blocked).toBe(blocked);
  });
});

describe('a changed trumf page', () => {
  it('is an error when no transaction is of a known kind', async () => {
    trumfShop([transaction({ transaksjonKategori: 'NY' })]);
    expect((await fetchTrumf(35)).feil).toEqual(['Siden er endret: ingen kjente transaksjoner']);
  });

  it('is an error when a time cannot be read, and the rest is still read', async () => {
    trumfShop([transaction(), transaction({ transaksjonsTidspunkt: 'i går' })]);
    const result = await fetchTrumf(35);
    expect(result.data).toHaveLength(1);
    expect(result.feil).toEqual(['Siden er endret: ukjent tidspunkt']);
  });

  it('is no error without any transactions', async () => {
    trumfShop([]);
    expect(await fetchTrumf(35)).toEqual({ data: [], feil: [] });
  });
});

describe('a trumf transaction that is not imported', () => {
  it('knows the chains in any case and names what else it skipped', async () => {
    const old = '$D2000-01-01T10:00:00.000Z';
    trumfShop([
      transaction({ filterCategory: 'Kiwi' }),
      transaction({ filterCategory: 'MENY' }),
      transaction({ filterCategory: 'Fuel' }),
      transaction({ filterCategory: 'Fuel' }),
      transaction({ transaksjonKategori: 'REVERSAL' }),
      transaction({ filterCategory: 'Gammel', transaksjonsTidspunkt: old }),
    ]);
    const result = await fetchTrumf(35);
    expect(result.data).toHaveLength(2);
    expect(result.feil).toEqual([]);
    expect(result.skipped).toEqual(['Fuel', 'Fuel', 'REVERSAL']);
  });

  it('is counted per value, with length and number capped', () => {
    expect(skippedNote(['Fuel', 'REVERSAL', 'Fuel'])).toBe('Hoppet over: Fuel (2), REVERSAL (1)');
    expect(skippedNote([])).toBeUndefined();
    expect(skippedNote(undefined)).toBeUndefined();
    expect(skippedNote(['a\nb' + 'x'.repeat(100), 7])).toBe(
      `Hoppet over: a b${'x'.repeat(27)} (1), 7 (1)`,
    );
    const many = Array.from({ length: 12 }, (_, i) => `v${i}`);
    expect(skippedNote(many)?.split(', ')).toHaveLength(9);
    expect(skippedNote(many)).toMatch(/, 4 andre$/);
  });
});

describe('what an answer means', () => {
  it.each([
    ['IKKE INNLOGGET', { state: 'login' }],
    ['IKKE INNLOGGET ELLER ENDRET SIDE', { state: 'login', unsure: true }],
    ['HTTP 403', { state: 'blocked' }],
    ['HTTP 429', { state: 'error', message: 'HTTP 429' }],
    ['HTTP 502', { state: 'error', message: 'HTTP 502' }],
    [
      'Execution context was destroyed.',
      { state: 'error', message: 'Execution context was destroyed.', transient: true },
    ],
  ])('%s', (message, attempt) => {
    expect(failedAttempt(message)).toEqual(attempt);
  });

  it('is on the shop only outside its login pages', () => {
    const shop = 'https://oda.com/no/account/orders/';
    expect(siteAddress(['about:blank', 'https://id.example/x'], shop)).toBe('');
    expect(siteAddress(['https://oda.com/no/user/login/?next=a'], shop)).toBe('');
    expect(siteAddress([shop, 'about:blank'], shop)).toBe(shop);
  });
});

describe('page scripts', () => {
  it('oda reads the orders of the two newest months', async () => {
    const order = {
      order_number: 'made-up',
      delivery: { delivery_time: 'lørdag 9. mars, 10:00' },
      status: { payment_status: 'Betalt' },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          url === '/api/v1/orders/'
            ? { results: [{ name: 'Mars 2030', orders: [order] }] }
            : {
                summary: { gross_amount: 10 },
                items: {
                  item_groups: [
                    { items: [{ description: 'Testvare', quantity: 1, gross_amount: 10 }] },
                  ],
                  extra_item_groups: [],
                },
              },
        ),
      ),
    );
    const result = await fetchOda();
    expect(result.feil).toEqual([]);
    expect(result.data).toHaveLength(1);
  });

  it('each script stands alone, as the page gets only its source', () => {
    for (const script of [fetchTrumf, fetchOda]) {
      expect(() => new Function(`return (${script.toString()})`)).not.toThrow();
    }
  });
});

describe('safePageError', () => {
  it('keeps our own messages and drops text that came from the page', () => {
    expect(safePageError('Error: IKKE INNLOGGET ELLER ENDRET SIDE 403')).toContain(
      'IKKE INNLOGGET',
    );
    expect(safePageError('SyntaxError: Unexpected token, "Hemmelig" is not JSON')).toBe(
      'Uventet svar fra butikken (SyntaxError)',
    );
  });
});

describe('isBotCheck', () => {
  it('knows an interstitial from an ordinary login page', () => {
    expect(isBotCheck({ title: 'Just a moment...', text: '', challenge: false })).toBe(true);
    expect(isBotCheck({ title: 'Butikk', text: 'Verify you are human', challenge: false })).toBe(
      true,
    );
    expect(isBotCheck({ title: 'Butikk', text: '', challenge: true })).toBe(true);
    expect(isBotCheck({ title: 'Logg inn', text: 'Passord', challenge: false })).toBe(false);
  });
});

/**
 * `fetchTrumf` and `fetchOda` run inside the shop's page, with the owner's session: only their
 * source is sent there, so they use nothing from this module.
 */
import type { Attempt } from './run.ts';

export type PageResult = {
  data: unknown[];
  feil: string[];
  blocked?: true;
  /** The unrecognised category values of the recent transactions that were not read. */
  skipped?: string[];
};

export async function fetchTrumf(days: number): Promise<PageResult> {
  const from = Date.now() - days * 864e5;
  /** Statuses after which the shop is left alone for the rest of the run. */
  const stops = /^(IKKE INNLOGGET|HTTP (403|429|5\d\d))/;
  const rsc = async (url: string) => {
    const response = await fetch(url, { credentials: 'include' });
    const sentToLogin = response.redirected && /login|logg-?inn|sign-?in/i.test(response.url);
    if (response.status === 401 || sentToLogin) {
      throw new Error('IKKE INNLOGGET');
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const html = await response.text();
    return [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)]
      .map((match) => JSON.parse(match[1]!) as string)
      .join('');
  };
  /** The JSON value that starts at `start`, found by counting brackets outside strings. */
  const balanced = (source: string, start: number) => {
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let at = start; at < source.length; at++) {
      const char = source[at];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{' || char === '[') depth++;
      else if ((char === '}' || char === ']') && --depth === 0) return source.slice(start, at + 1);
    }
    return '';
  };

  const list = await rsc('/trumf-profil/kvitteringer');
  const marker = '"transactionsData":';
  const found = list.indexOf(`${marker}[`);
  if (found < 0) {
    throw new Error('IKKE INNLOGGET ELLER ENDRET SIDE');
  }
  type Transaction = {
    batchId: string;
    filterCategory: string;
    transaksjonKategori: string;
    transaksjonsTidspunkt: string;
    beskrivelse: string;
    kilde: string;
  };
  const all = JSON.parse(balanced(list, found + marker.length)) as Transaction[];
  const time = (entry: Transaction) =>
    Date.parse(String(entry.transaksjonsTidspunkt).replace('$D', ''));
  const isChain = (entry: Transaction) =>
    ['kiwi', 'meny', 'joker', 'spar'].includes(String(entry.filterCategory).toLowerCase());
  const isPurchase = (entry: Transaction) => entry.transaksjonKategori === 'ACCRUAL';
  const known = all.filter((entry) => isChain(entry) && isPurchase(entry));
  const skipped = all
    .filter((entry) => time(entry) > from)
    .flatMap((entry) => [
      ...(isChain(entry) ? [] : [String(entry.filterCategory)]),
      ...(isPurchase(entry) ? [] : [String(entry.transaksjonKategori)]),
    ]);
  const also = skipped.length > 0 ? { skipped } : {};

  const data: unknown[] = [];
  const feil: string[] = [];
  if (all.length > 0 && known.length === 0) {
    feil.push('Siden er endret: ingen kjente transaksjoner');
  }
  if (all.some((entry) => Number.isNaN(time(entry)))) {
    feil.push('Siden er endret: ukjent tidspunkt');
  }
  const transactions = known.filter((entry) => time(entry) > from);
  for (const entry of transactions) {
    const ts = entry.transaksjonsTidspunkt.replace('$D', '');
    try {
      const query = new URLSearchParams({
        transactionType: entry.transaksjonKategori,
        timestamp: ts,
        description: entry.beskrivelse,
        source: entry.kilde,
      });
      const page = await rsc(`/trumf-profil/kvitteringer/${entry.batchId}?${query}`);
      const key = '"purchaseDetails":';
      const at = page.indexOf(`${key}{`);
      if (at < 0) {
        throw new Error('ingen detaljer');
      }
      const details = JSON.parse(balanced(page, at + key.length)) as {
        belop: number;
        varelinjer: {
          produktBeskrivelse: string;
          antall: number;
          belop: number;
          enhetsType: string;
        }[];
      };
      data.push({
        id: entry.batchId,
        ts,
        butikk: entry.beskrivelse,
        belop: details.belop,
        linjer: details.varelinjer.map((line) => ({
          t: line.produktBeskrivelse,
          n: line.antall,
          b: line.belop,
          e: line.enhetsType,
        })),
      });
    } catch (error) {
      const reason = error instanceof SyntaxError ? 'uventet svar' : (error as Error).message;
      feil.push(`${ts.slice(0, 10)}: ${reason}`);
      if (stops.test(reason)) {
        return { data, feil, ...also, ...(reason === 'HTTP 403' && { blocked: true as const }) };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return { data, feil, ...also };
}

export async function fetchOda(): Promise<PageResult> {
  /** Statuses after which the shop is left alone for the rest of the run. */
  const stops = /^(IKKE INNLOGGET|HTTP (403|429|5\d\d))/;
  const get = async <T>(url: string) => {
    const response = await fetch(url, { credentials: 'include' });
    const sentToLogin = response.redirected && /login|logg-?inn|sign-?in/i.test(response.url);
    if (response.status === 401 || sentToLogin) {
      throw new Error('IKKE INNLOGGET');
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  };
  type Order = {
    order_number: string;
    delivery: { delivery_time: string };
    status: { payment_status: string };
  };
  type Item = { description: string; quantity: number; gross_amount: number; type: string };
  type Detail = {
    summary: { gross_amount: number };
    items: { item_groups: { items: Item[] }[]; extra_item_groups: { items: Item[] }[] };
  };

  const list = await get<{ results: { name: string; orders: Order[] }[] }>('/api/v1/orders/');
  const data: unknown[] = [];
  const feil: string[] = [];
  for (const month of list.results.slice(0, 2)) {
    for (const order of month.orders) {
      try {
        const detail = await get<Detail>(`/api/v1/orders/${order.order_number}/`);
        data.push({
          nr: order.order_number,
          mnd: month.name,
          levert: order.delivery.delivery_time,
          status: order.status.payment_status,
          belop: detail.summary.gross_amount,
          varer: detail.items.item_groups.flatMap((group) =>
            group.items.map((i) => ({ t: i.description, n: i.quantity, b: i.gross_amount })),
          ),
          ekstra: detail.items.extra_item_groups.flatMap((group) =>
            group.items.map((i) => ({ t: i.description, b: i.gross_amount, type: i.type })),
          ),
        });
      } catch (error) {
        const reason = error instanceof SyntaxError ? 'uventet svar' : (error as Error).message;
        feil.push(`En ordre fra ${month.name}: ${reason}`);
        if (stops.test(reason)) {
          return { data, feil, ...(reason === 'HTTP 403' && { blocked: true as const }) };
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  return { data, feil };
}

/** The first line of a page error, without anything the page itself may have put in it. */
export function safePageError(description: string): string {
  const line = description.split('\n')[0] ?? '';
  const own = /IKKE INNLOGGET( ELLER ENDRET SIDE)?|HTTP \d+|Failed to fetch/.exec(line);
  if (own) {
    return own[0];
  }
  return `Uventet svar fra butikken (${/^\w*Error/.exec(line)?.[0] ?? 'ukjent feil'})`;
}

const MAX_VALUE_LENGTH = 30;
const MAX_VALUES = 8;

/** The skipped values for the page and the log: they come from the shop, so they are cut down. */
export function skippedNote(values: unknown[] | undefined): string | undefined {
  const counts = new Map<string, number>();
  for (const value of values ?? []) {
    const name = String(value)
      .replace(/\p{C}+/gu, ' ')
      .slice(0, MAX_VALUE_LENGTH);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  if (counts.size === 0) {
    return undefined;
  }
  const shown = [...counts].slice(0, MAX_VALUES).map(([name, count]) => `${name} (${count})`);
  const rest = counts.size - shown.length;
  return `Hoppet over: ${[...shown, ...(rest ? [`${rest} andre`] : [])].join(', ')}`;
}

/** What a failed reading of the shop means for the run. */
export function failedAttempt(message: string): Attempt {
  if (message === 'IKKE INNLOGGET') {
    return { state: 'login' };
  }
  if (message === 'IKKE INNLOGGET ELLER ENDRET SIDE') {
    return { state: 'login', unsure: true };
  }
  if (message === 'HTTP 403') {
    return { state: 'blocked' };
  }
  return /^HTTP \d+$/.test(message)
    ? { state: 'error', message }
    : { state: 'error', message, transient: true };
}

export function isLoginPage(url: string): boolean {
  return /login|logg-?inn|sign-?in/i.test(new URL(url).pathname);
}

/** The tabs on the shop's own site, login pages left out, as one string to compare. */
export function siteAddress(urls: string[], shopUrl: string): string {
  const { origin } = new URL(shopUrl);
  return urls
    .filter((url) => url.startsWith(`${origin}/`) && !isLoginPage(url))
    .sort()
    .join(' ');
}

export type PageSigns = { title: string; text: string; challenge: boolean };

/** Runs in the page; only `isBotCheck`'s answer leaves this process's memory. */
export const READ_PAGE_SIGNS = `({
  title: document.title,
  text: (document.body?.innerText ?? '').slice(0, 400),
  challenge: !!document.querySelector('#challenge-running, #challenge-form, #cf-challenge-running, #px-captcha'),
})`;

/** A full-page interstitial. A captcha widget inside an ordinary login form is the owner's to solve. */
export function isBotCheck({ title, text, challenge }: PageSigns): boolean {
  return (
    challenge ||
    /^(just a moment|attention required|access denied|et øyeblikk)/i.test(title) ||
    /verify (that )?you are (a )?human|bekreft at du (er et menneske|ikke er en robot)/i.test(text)
  );
}

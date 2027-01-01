import type { ShopId } from './run.ts';

export type Line = {
  text: string;
  kind: 'item' | 'discount' | 'deposit' | 'other';
  quantity: number;
  unit: 'stk' | 'kg' | null;
  unitPrice: number | null;
  totalPrice: number;
};

/** The body of the app's `POST /api/receipts/import` (ADR-0026), without the image. */
export type Receipt = {
  source: ShopId;
  ref: string;
  storeName: string;
  purchasedAt: string;
  total: number;
  lines: Line[];
};

export type Converted = { receipts: Receipt[]; errors: string[] };

type TrumfReceipt = {
  id: string | number;
  ts: string;
  butikk: string;
  belop: number;
  linjer: { t: string; n: number; b: number; e: string }[];
};

type OdaOrder = {
  nr: string | number;
  mnd: string;
  levert: string;
  status: string;
  belop: number;
  varer: { t: string; n: number; b: number }[];
  ekstra: { t: string; b: number; type: string }[];
};

const MONTHS = [
  'januar',
  'februar',
  'mars',
  'april',
  'mai',
  'juni',
  'juli',
  'august',
  'september',
  'oktober',
  'november',
  'desember',
];

const PAID = ['Betalt', 'Betaling delvis kreditert'];
const STILL_COMING_MS = 7 * 24 * 60 * 60 * 1000;

/** A fault worth telling the owner about, in words that carry no receipt content. */
class ConvertError extends Error {}

const round = (value: number): number => Math.round(value * 100) / 100;

function text(value: string): string {
  return value.trim().slice(0, 120) || 'Ukjent vare';
}

function sentence(value: string): string {
  const trimmed = value.trim() || 'Ukjent vare';
  return text(trimmed[0]!.toUpperCase() + trimmed.slice(1).toLowerCase());
}

function amount(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new Error('not a number');
  }
  return round(number);
}

/** A line that is no purchase of something: a refund, a fee or a deposit. */
function single(label: string, kind: Line['kind'], price: number): Line {
  return { text: text(label), kind, quantity: 1, unit: null, unitPrice: null, totalPrice: price };
}

function trumfLine(line: TrumfReceipt['linjer'][number]): Line {
  const price = amount(line.b);
  if (!(line.n > 0) || price < 0) {
    return single(sentence(line.t), price < 0 ? 'discount' : 'other', price);
  }
  return {
    text: sentence(line.t),
    kind: /^TAST PANT/.test(line.t) ? 'deposit' : line.t.trim() ? 'item' : 'other',
    quantity: line.n,
    unit: line.e === 'KG' ? 'kg' : 'stk',
    unitPrice: round(price / line.n),
    totalPrice: price,
  };
}

function trumfReceipt(receipt: TrumfReceipt): Receipt | null {
  const lines = receipt.linjer
    .filter((line) => !(line.b === 0 && /AKTIVERT/.test(line.t)))
    .map(trumfLine);
  if (lines.length === 0) {
    return null;
  }
  const purchased = new Date(receipt.ts);
  if (Number.isNaN(purchased.getTime())) {
    throw new Error('not a date');
  }
  return {
    source: 'trumf',
    ref: String(receipt.id),
    storeName: receipt.butikk.replace(/^KIWI/, 'Kiwi').slice(0, 80),
    purchasedAt: purchased.toLocaleDateString('sv-SE', { timeZone: 'Europe/Oslo' }),
    total: amount(receipt.belop),
    lines,
  };
}

function odaDate(order: OdaOrder): string {
  const day = / (\d+)\. (\S+), \d\d:\d\d/.exec(order.levert);
  const year = /(\d{4})$/.exec(order.mnd);
  const month = day ? MONTHS.indexOf(day[2]!) + 1 : 0;
  if (!day || !year || month === 0) {
    throw new Error('not a date');
  }
  if (/^\S+/.exec(order.mnd)?.[0].toLowerCase() !== day[2]) {
    throw new ConvertError('En ordres månedsgruppe stemmer ikke med leveringsdatoen');
  }
  return `${year[1]}-${String(month).padStart(2, '0')}-${day[1]!.padStart(2, '0')}`;
}

function odaReceipt(order: OdaOrder, now: Date): Receipt | null {
  const purchasedAt = odaDate(order);
  if (!PAID.includes(order.status)) {
    const today = now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Oslo' });
    // Not paid for yet: taken in a later week.
    if (Date.parse(today) - Date.parse(purchasedAt) < STILL_COMING_MS) {
      return null;
    }
    const status = String(order.status).slice(0, 60);
    throw new ConvertError(`En ordre har ukjent betalingsstatus: ${status}`);
  }
  const items = order.varer.map((item): Line => {
    const price = amount(item.b);
    if (item.n <= 0 || price < 0) {
      return single(`Kreditert: ${item.t}`, 'discount', price);
    }
    return {
      text: text(item.t),
      kind: 'item',
      quantity: item.n,
      unit: 'stk',
      unitPrice: round(price / item.n),
      totalPrice: price,
    };
  });
  const extras = order.ekstra
    .filter((extra) => extra.type === 'manipulator-line-product' && Number(extra.b) !== 0)
    .map((extra) => {
      const price = amount(extra.b);
      const kind = price < 0 ? 'discount' : extra.t === 'Pant' ? 'deposit' : 'other';
      return single(extra.t, kind, price);
    });
  return {
    source: 'oda',
    ref: String(order.nr),
    storeName: 'Oda',
    purchasedAt,
    total: amount(order.belop),
    lines: [...items, ...extras],
  };
}

function convert<T>(data: unknown[], one: (entry: T) => Receipt | null): Converted {
  const receipts: Receipt[] = [];
  const errors: string[] = [];
  for (const entry of data) {
    try {
      const receipt = one(entry as T);
      if (receipt) {
        receipts.push(receipt);
      }
    } catch (error) {
      errors.push(
        error instanceof ConvertError ? error.message : 'En kvittering har ukjent format',
      );
    }
  }
  receipts.sort((a, b) => a.purchasedAt.localeCompare(b.purchasedAt));
  return { receipts, errors };
}

export const convertTrumf = (data: unknown[]): Converted => convert(data, trumfReceipt);
export const convertOda = (data: unknown[], now = new Date()): Converted =>
  convert<OdaOrder>(data, (order) => odaReceipt(order, now));

import { describe, expect, it } from 'vitest';
import { convertOda, convertTrumf } from '../../fetcher/src/convert.ts';
import { renderReceipt } from '../../fetcher/src/image.ts';
import { importReceiptSchema } from '../../src/shared/schemas.ts';

const trumf = {
  id: 'made-up-1',
  ts: '2030-03-09T23:30:00.000Z',
  butikk: 'KIWI 000 Prøvegata',
  belop: 63.9,
  linjer: [
    { t: 'TESTMELK 1L', n: 2, b: 40, e: 'STK' },
    { t: 'TESTEPLER', n: 0.5, b: 21.9, e: 'KG' },
    { t: 'TAST PANT', n: 1, b: 2, e: 'STK' },
    { t: 'KUPONG AKTIVERT', n: 1, b: 0, e: 'STK' },
  ],
};

const oda = {
  nr: 'made-up-2',
  mnd: 'Mars 2030',
  levert: 'lørdag 9. mars, 10:00',
  status: 'Betalt',
  belop: 137,
  varer: [
    { t: 'Testbrød', n: 2, b: 80 },
    { t: 'Testost', n: 0, b: -10 },
  ],
  ekstra: [
    { t: 'Pant', b: 8, type: 'manipulator-line-product' },
    { t: 'Levering', b: 59, type: 'manipulator-line-product' },
    { t: 'Sum', b: 137, type: 'summary' },
  ],
};

describe('convertTrumf', () => {
  it('gives the app its import format, dated in Oslo', () => {
    const { receipts, errors } = convertTrumf([trumf]);
    expect(errors).toEqual([]);
    expect(receipts).toEqual([
      {
        source: 'trumf',
        ref: 'made-up-1',
        storeName: 'Kiwi 000 Prøvegata',
        purchasedAt: '2030-03-10',
        total: 63.9,
        lines: [
          {
            text: 'Testmelk 1l',
            kind: 'item',
            quantity: 2,
            unit: 'stk',
            unitPrice: 20,
            totalPrice: 40,
          },
          {
            text: 'Testepler',
            kind: 'item',
            quantity: 0.5,
            unit: 'kg',
            unitPrice: 43.8,
            totalPrice: 21.9,
          },
          {
            text: 'Tast pant',
            kind: 'deposit',
            quantity: 1,
            unit: 'stk',
            unitPrice: 2,
            totalPrice: 2,
          },
        ],
      },
    ]);
    expect(importReceiptSchema.safeParse(receipts[0]).success).toBe(true);
  });

  it('keeps a returned line acceptable to the app', () => {
    const returned = {
      ...trumf,
      linjer: [...trumf.linjer, { t: 'RETUR', n: -1, b: -20, e: 'STK' }],
    };
    const [receipt] = convertTrumf([returned]).receipts;
    expect(receipt?.lines.at(-1)).toMatchObject({ kind: 'discount', quantity: 1, totalPrice: -20 });
  });

  it('makes a negative amount a discount, whatever the quantity', () => {
    const credit = { ...trumf, linjer: [...trumf.linjer, { t: 'RABATT', n: 1, b: -5, e: 'STK' }] };
    const [receipt] = convertTrumf([credit]).receipts;
    expect(receipt?.lines.at(-1)).toMatchObject({
      kind: 'discount',
      unitPrice: null,
      totalPrice: -5,
    });
  });

  it('leaves out a broken receipt and reports it without its content', () => {
    const { receipts, errors } = convertTrumf([{ ...trumf, ts: 'tull' }, trumf]);
    expect(receipts).toHaveLength(1);
    expect(errors).toEqual(['En kvittering har ukjent format']);
  });
});

describe('convertOda', () => {
  it('turns credits into discounts and keeps deposit and fees', () => {
    const { receipts, errors } = convertOda([oda]);
    expect(errors).toEqual([]);
    expect(receipts[0]).toMatchObject({ purchasedAt: '2030-03-09', storeName: 'Oda', total: 137 });
    expect(receipts[0]?.lines.map((line) => [line.text, line.kind, line.totalPrice])).toEqual([
      ['Testbrød', 'item', 80],
      ['Kreditert: Testost', 'discount', -10],
      ['Pant', 'deposit', 8],
      ['Levering', 'other', 59],
    ]);
    expect(importReceiptSchema.safeParse(receipts[0]).success).toBe(true);
  });

  const now = new Date('2030-03-20T12:00:00Z');
  const withStatus = (status: string, levert: string, mnd = 'Mars 2030') =>
    convertOda([{ ...oda, status, levert, mnd }], now);

  it.each(['Betalt', 'Betaling delvis kreditert'])('imports «%s»', (status) => {
    expect(withStatus(status, 'lørdag 9. mars, 10:00').receipts).toHaveLength(1);
  });

  it('waits with an order that is coming or was delivered this week', () => {
    for (const levert of ['tirsdag 26. mars, 10:00', 'torsdag 14. mars, 10:00']) {
      expect(withStatus('Reservert', levert)).toEqual({ receipts: [], errors: [] });
    }
  });

  it('is an error when an older order has another status', () => {
    expect(withStatus('Betaling feilet', 'onsdag 13. mars, 10:00')).toEqual({
      receipts: [],
      errors: ['En ordre har ukjent betalingsstatus: Betaling feilet'],
    });
  });

  it('reports an unknown date, and a month group that disagrees with it', () => {
    expect(withStatus('Betalt', 'i morgen').errors).toHaveLength(1);
    expect(withStatus('Betalt', 'lørdag 9. mars, 10:00', 'April 2030')).toEqual({
      receipts: [],
      errors: ['En ordres månedsgruppe stemmer ikke med leveringsdatoen'],
    });
  });
});

describe('renderReceipt', () => {
  it('draws a JPEG, also for text with markup characters', async () => {
    const [receipt] = convertOda([{ ...oda, varer: [{ t: 'A <b> & "c"', n: 1, b: 80 }] }]).receipts;
    const bytes = await renderReceipt(receipt!);
    expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xd8]);
  });
});

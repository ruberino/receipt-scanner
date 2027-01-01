import sharp from 'sharp';
import type { Receipt } from './convert.ts';

function escape(value: string): string {
  return value
    .replace(/\p{Cc}/gu, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;');
}

const kroner = (value: number): string => value.toFixed(2).replace('.', ',').replace('-', '−');

/** A picture of the data, so that the receipt page has something to show. */
export async function renderReceipt(receipt: Receipt): Promise<Buffer> {
  let y = 150;
  const rows = receipt.lines.map((line) => {
    y += 40;
    const amount =
      line.unit === 'kg'
        ? `${String(line.quantity).replace('.', ',')} kg`
        : line.quantity > 1
          ? `${line.quantity} stk`
          : '';
    const label = line.text.length > 58 ? `${line.text.slice(0, 57)}…` : line.text;
    return (
      `<text x="30" y="${y - 12}">${escape(label)}</text>` +
      `<text x="665" y="${y - 12}" text-anchor="end" fill="#666">${amount}</text>` +
      `<text x="770" y="${y - 12}" text-anchor="end">${kroner(line.totalPrice)}</text>`
    );
  });
  const shop = receipt.source === 'oda' ? 'Oda' : 'Trumf';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="${230 + receipt.lines.length * 40}"` +
    ` font-family="Liberation Sans, sans-serif" font-size="20" fill="#111">` +
    `<rect width="100%" height="100%" fill="#fff"/>` +
    `<text x="30" y="50" font-size="30" font-weight="700">${escape(receipt.storeName)}</text>` +
    `<text x="30" y="84">${receipt.purchasedAt.split('-').reverse().join('.')}</text>` +
    `<text x="30" y="114" font-size="16" fill="#666">Hentet fra ${shop}, nr. ${escape(receipt.ref)}</text>` +
    `<line x1="30" x2="770" y1="132" y2="132" stroke="#bbb"/>${rows.join('')}` +
    `<text x="30" y="${y + 46}" font-weight="700" font-size="24">Sum</text>` +
    `<text x="770" y="${y + 46}" text-anchor="end" font-weight="700" font-size="24">${kroner(receipt.total)} kr</text>` +
    `</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

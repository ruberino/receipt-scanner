import { Link } from 'react-router';
import { formatOre } from '../../shared/money.ts';
import type { PriceChange, PricedPurchase } from '../../shared/schemas.ts';
import { formatDate, formatWholeKroner } from '../lib/format.ts';
import { loadErrorText } from '../api/client.ts';

function perUnit(unit: PriceChange['unit']): string {
  return unit === 'stk' ? '' : `/${unit}`;
}

/** `10,00 → 16,90 kr (+69 %)`, with `/kg` or `/l` when the price is not per item. */
function riseLabel({ beforeOre, nowOre, percent, unit }: PriceChange): string {
  const before = formatOre(beforeOre).replace(/\s?kr$/, '');
  return `${before} → ${formatOre(nowOre)}${perUnit(unit)} (+${percent}\u00A0%)`;
}

function Purchases({
  title,
  unit,
  purchases,
}: {
  title: string;
  unit: PriceChange['unit'];
  purchases: PricedPurchase[];
}) {
  return (
    <div>
      <p className="meta">{title}</p>
      <ul aria-label={title}>
        {purchases.map(({ receiptId, date, priceOre }) => (
          <li key={`${receiptId}-${priceOre}`}>
            <Link to={`/receipts/${receiptId}`} className="link inline-flex min-h-11 items-center">
              {formatDate(date)}
            </Link>
            <span className="sep whitespace-nowrap">
              {formatOre(priceOre)}
              {perUnit(unit)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function DearerSection({
  changes,
  isPending,
  isError,
  error,
}: {
  changes: PriceChange[] | undefined;
  isPending: boolean;
  isError: boolean;
  error: unknown;
}) {
  return (
    <section className="stack">
      <h3 className="eyebrow">Dette har blitt dyrere</h3>
      {isPending && <p className="text-ink-muted">Laster …</p>}
      {isError && <p>{loadErrorText(error, 'Noe gikk galt')}</p>}
      {changes?.length === 0 && (
        <p className="text-ink-muted">Ingen faste varer har blitt tydelig dyrere.</p>
      )}
      {changes !== undefined && changes.length > 0 && (
        <ul className="flex flex-col gap-3">
          {changes.map((change) => (
            <li key={`${change.productId}-${change.unit}`} className="flex flex-col">
              <Link to={`/products/${change.productId}`} className="link break-words">
                {change.name}
              </Link>
              <span>
                <span className="whitespace-nowrap">{riseLabel(change)}</span>
                <span className="sep text-ink-muted">{change.chain}</span>
              </span>
              <span className="meta">
                ca. {formatWholeKroner(change.extraPerYearOre)} mer i året
              </span>
              <details>
                <summary className="disclosure">Se mer</summary>
                <div className="flex flex-col gap-2 pb-2">
                  <p className="text-ink-muted">
                    Hver pris er den midterste fra tre handledager hos {change.chain}. Trykk på en
                    dato for å se kvitteringen.
                  </p>
                  <Purchases title="Før" unit={change.unit} purchases={change.beforePurchases} />
                  <Purchases title="Nå" unit={change.unit} purchases={change.nowPurchases} />
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

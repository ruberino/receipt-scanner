import { useEffect, useState } from 'react';
import { PRICE_STORES, type PriceCheck as PriceCheckResult } from '../../shared/priceCheck.ts';
import { formatOre } from '../../shared/money.ts';
import { formatShortDate } from '../lib/format.ts';
import type { ShoppingListItem } from '../../shared/schemas.ts';
import { fetchJson } from '../api/client.ts';
import { apiErrorMessage } from '../lib/errorMessage.ts';
import { useToast } from './Toast.tsx';

/** A check takes up to 45 s (ADR-0022), so the label counts the seconds. */
function FetchingLabel() {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setSeconds((current) => current + 1), 1000);
    return () => clearInterval(id);
  }, []);

  return <>Henter priser … ({seconds} s)</>;
}

type Item = PriceCheckResult['items'][number];

function ItemPrices({ item }: { item: Item }) {
  const { match, quantity } = item;
  const online = PRICE_STORES.flatMap((store) => {
    const price = match?.prices[store] ?? null;
    return price === null ? [] : [`${store} ${formatOre(price)}`];
  });
  const paid = (item.receiptPrices ?? []).map(({ store, ore, date, approximate }) => {
    const when = formatShortDate(date);
    return `${store} ${formatOre(ore)} (${approximate ? `omtrent, ${when}` : when})`;
  });
  const prices = [...online, ...paid];
  const note = [match?.approximate ? 'omtrent' : null, match?.byWeight ? 'vektvare' : null]
    .filter((part) => part !== null)
    .join(', ');

  return (
    <li className="py-2 break-words">
      <p>
        {item.name}
        {quantity > 1 && !match?.byWeight && <span className="meta sep">{quantity} stk</span>}
      </p>
      {match && <p className="meta">{note === '' ? match.name : `${note}: ${match.name}`}</p>}
      <p className="meta">{prices.length > 0 ? prices.join(' · ') : 'Ingen pris'}</p>
    </li>
  );
}

function fromReceipts({ from, to }: { from: string; to: string }): string {
  const first = formatShortDate(from);
  const span = from === to ? first : `${first} – ${formatShortDate(to)}`;
  return `Fra kvitteringene, kjøpt ${span}`;
}

function Result({ result }: { result: PriceCheckResult }) {
  const unmatched = result.items.filter((item) => item.match === null && !item.receiptPrices);
  const byWeight = result.items.filter((item) => item.match?.byWeight);
  const byPiece = result.items.filter(
    (item) => !unmatched.includes(item) && !byWeight.includes(item),
  );
  const cheapest = result.stores[0]?.comparableOre;
  const comparedStores = result.stores.filter((store) => store.comparableOre !== null).length;

  return (
    <div className="stack">
      <h2 className="eyebrow">Priser</h2>
      {result.stores.length === 0 ? (
        <p className="text-ink-muted">Fant ingen priser å summere.</p>
      ) : (
        <>
          <p className="meta">
            {result.comparableCount > 0
              ? `Gjelder ${result.comparableCount} av ${result.itemCount} varer`
              : 'Butikkene har ingen felles varer å sammenligne.'}
          </p>
          <ul>
            {result.stores.map((store) => (
              <li key={store.store} className="py-1">
                <p className="flex justify-between gap-3">
                  <span className="font-semibold">
                    {store.store}
                    {result.comparableCount > 0 &&
                      comparedStores > 1 &&
                      store.comparableOre === cheapest && (
                        <span className="chip sep">Billigst</span>
                      )}
                  </span>
                  {result.comparableCount > 0 && store.comparableOre !== null && (
                    <span>{formatOre(store.comparableOre)}</span>
                  )}
                </p>
                <p className="meta">
                  Alt butikken har: {formatOre(store.totalOre)} for {store.itemCount}{' '}
                  {store.itemCount === 1 ? 'vare' : 'varer'}
                  {store.comparableOre === null && ', for få til å sammenligne'}
                </p>
                {store.bought && <p className="meta">{fromReceipts(store.bought)}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
      {result.incomplete && (
        <p className="meta">Noen priser kunne ikke hentes. Prøv igjen senere.</p>
      )}
      {byWeight.length > 0 && (
        <div>
          <h3 className="label">Vektvarer, ikke med i summene</h3>
          <ul>
            {byWeight.map((item) => (
              <ItemPrices key={item.itemId} item={item} />
            ))}
          </ul>
        </div>
      )}
      {unmatched.length > 0 && (
        <p className="meta">
          {`Fant ingen pris: ${unmatched.map((item) => item.name).join(', ')}`}
        </p>
      )}
      {byPiece.length > 0 && (
        <details>
          <summary className="disclosure">Vare for vare</summary>
          <ul>
            {byPiece.map((item) => (
              <ItemPrices key={item.itemId} item={item} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** What the prices depend on: a result is only right for the unchecked items it was asked for. */
function priceKey(items: ShoppingListItem[]): string {
  return JSON.stringify(
    items.filter((item) => !item.checked).map((item) => [item.id, item.name, item.quantityText]),
  );
}

/** `Sjekk pris` (ADR-0022): hidden unless the server has a price service configured. */
export default function PriceCheck({
  listId,
  items,
}: {
  listId: number;
  items: ShoppingListItem[];
}) {
  const [enabled, setEnabled] = useState(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{ prices: PriceCheckResult; key: string } | null>(null);
  const { showToast } = useToast();

  useEffect(() => {
    let mounted = true;
    fetchJson<{ priceCheck?: string }>('/api/health')
      .then((health) => {
        if (mounted) {
          setEnabled(health.priceCheck === 'on');
        }
      })
      // Without an answer the button stays hidden; the list itself reports a broken connection.
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, []);

  function handleCheck() {
    const key = priceKey(items);
    setPending(true);
    fetchJson<PriceCheckResult>(`/api/shopping-lists/${listId}/prices`)
      .then((prices) => setResult({ prices, key }))
      .catch((error: unknown) => showToast(apiErrorMessage(error)))
      .finally(() => setPending(false));
  }

  if (!enabled) {
    return null;
  }

  return (
    <>
      {result !== null && result.key !== priceKey(items) && (
        <p className="meta">Listen er endret siden prisene ble hentet.</p>
      )}
      {result !== null && <Result result={result.prices} />}
      <button
        type="button"
        onClick={handleCheck}
        data-usage="price-check"
        disabled={pending}
        className="btn btn-secondary"
      >
        {pending ? <FetchingLabel /> : 'Sjekk pris'}
      </button>
    </>
  );
}

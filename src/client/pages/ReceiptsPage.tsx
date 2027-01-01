import { useState } from 'react';
import { Link } from 'react-router';
import type {
  AiProposalsStats,
  MonthlyStats,
  Product,
  ReceiptSummary,
  ShoppingListSummary,
  TripsStats,
} from '../../shared/schemas.ts';
import { formatOre } from '../../shared/money.ts';
import { apiErrorMessage } from '../lib/errorMessage.ts';
import { todayInOslo } from '../../shared/dates.ts';
import {
  formatDateWithRelative,
  formatLongMonth,
  formatMonth,
  formatWeek,
  formatWholeKroner,
} from '../lib/format.ts';
import {
  useReceiptsList,
  usePriceChanges,
  useScanReceipt,
  useShoppingListHistory,
  useStatsSummary,
} from '../api/queries.ts';
import ReceiptStatusBadge from '../components/ReceiptStatusBadge.tsx';
import { useToast } from '../components/Toast.tsx';
import DearerSection from '../components/DearerSection.tsx';
import { loadErrorText } from '../api/client.ts';

function warningCountLabel(count: number): string | null {
  if (count === 0) {
    return null;
  }
  return count === 1 ? '1 varsel' : `${count} varsler`;
}

function storeNameLabel(receipt: ReceiptSummary): string {
  if (receipt.storeName !== null) {
    return receipt.storeName;
  }
  if (receipt.status === 'uploaded') {
    return 'Ikke skannet ennå';
  }
  if (receipt.status === 'failed') {
    return 'Lesing feilet';
  }
  return 'Ukjent butikk';
}

function dateLabel(receipt: ReceiptSummary): string {
  if (receipt.purchasedAt !== null) {
    return formatDateWithRelative(receipt.purchasedAt);
  }
  // createdAt is a UTC timestamp; converting through the Oslo civil date (rather than slicing the
  // UTC one) avoids reading an upload just after midnight Oslo time as "i går" (T33, deferred T19 F1).
  const createdAtOsloDate = todayInOslo(new Date(receipt.createdAt));
  return `Lastet opp ${formatDateWithRelative(createdAtOsloDate)}`;
}

/** The month a receipt is listed under: the purchase date, else the upload date in Oslo. */
function receiptMonth(receipt: ReceiptSummary): string {
  return (receipt.purchasedAt ?? todayInOslo(new Date(receipt.createdAt))).slice(0, 7);
}

/** In the server's order; a `Map` so a month never gets two headings. */
function groupByMonth(receipts: ReceiptSummary[]): [string, ReceiptSummary[]][] {
  const groups = new Map<string, ReceiptSummary[]>();
  for (const receipt of receipts) {
    const month = receiptMonth(receipt);
    const group = groups.get(month);
    if (group) {
      group.push(receipt);
    } else {
      groups.set(month, [receipt]);
    }
  }
  return [...groups];
}

function shoppingListStatusLabel(status: ShoppingListSummary['status']): string {
  return status === 'open' ? 'Åpen' : 'Fullført';
}

/** `12 av 14 kjøpt · 5 utenom` (T39); `null` when the list is `open` or has no linked receipt yet. */
function tripCountsLabel(tripCounts: ShoppingListSummary['tripCounts']): string | null {
  if (tripCounts === null) {
    return null;
  }
  const bought = `${tripCounts.bought} av ${tripCounts.planned} kjøpt`;
  return tripCounts.unplanned > 0 ? `${bought} · ${tripCounts.unplanned} utenom` : bought;
}

function MonthlyBarsSection({ months }: { months: MonthlyStats[] }) {
  const maxOre = Math.max(0, ...months.map((month) => month.totalOre));

  return (
    <section className="stack">
      <h3 className="eyebrow">Per måned</h3>
      <ul className="flex flex-col gap-1">
        {months.map((month) => (
          <li key={month.month} className="flex items-center gap-3">
            <span className="meta w-20 flex-shrink-0 whitespace-nowrap">
              {formatMonth(month.month)}
            </span>
            <div className="bg-shell/60 h-3 min-w-0 flex-1 rounded-full">
              <div
                className="bg-accent h-3 rounded-full"
                style={{ width: `${maxOre === 0 ? 0 : (month.totalOre / maxOre) * 100}%` }}
              />
            </div>
            <span className="w-24 flex-shrink-0 text-right whitespace-nowrap">
              {formatWholeKroner(month.totalOre)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TopProductsSection({ products }: { products: Product[] }) {
  return (
    <section className="stack">
      <h3 className="eyebrow">Mest kjøpt, alle kvitteringer</h3>
      <ol className="flex flex-col">
        {products.map((product) => (
          <li key={product.id} className="flex justify-between gap-3">
            <span className="truncate">{product.name}</span>
            <span className="flex-shrink-0 text-ink-muted">{product.timesBought}×</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function ShoppingListHistorySection({ lists }: { lists: ShoppingListSummary[] }) {
  return (
    <section className="stack">
      <h3 className="eyebrow">Handlelistehistorikk</h3>
      <ul className="flex flex-col">
        {lists.map((list) => {
          const tripLabel = tripCountsLabel(list.tripCounts);
          return (
            <li key={list.id}>
              <Link
                to={`/shopping-lists/${list.id}`}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1"
              >
                <span>{formatWeek(list.weekStart)}</span>
                {tripLabel !== null && <span className="text-ink-muted">{tripLabel}</span>}
                <span className="flex-shrink-0 text-ink-muted">
                  {list.itemCount} {list.itemCount === 1 ? 'vare' : 'varer'}
                </span>
                <span className="flex-shrink-0">{shoppingListStatusLabel(list.status)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** `Handleturer` (T39): completed lists, of which with a receipt, share of planned items bought,
 * and unplanned items per trip — the outcome side of both engines, next to `AI-forslag` below. */
function TripsSection({ trips }: { trips: TripsStats }) {
  const boughtShare =
    trips.plannedItems > 0
      ? `${Math.round((trips.boughtItems / trips.plannedItems) * 100)} %`
      : '–';
  const unplannedPerTrip =
    trips.listsWithReceipt > 0
      ? (trips.unplannedItems / trips.listsWithReceipt).toFixed(1).replace('.', ',')
      : '0';

  return (
    <section className="stack">
      <h3 className="eyebrow">Handleturer</h3>
      <ul className="flex flex-col">
        <li className="flex justify-between">
          <span>Fullførte lister</span>
          <span>{trips.completedLists}</span>
        </li>
        <li className="flex justify-between">
          <span>Med kvittering</span>
          <span>{trips.listsWithReceipt}</span>
        </li>
        <li className="flex justify-between">
          <span>Andel planlagt kjøpt</span>
          <span>{boughtShare}</span>
        </li>
        <li className="flex justify-between">
          <span>Utenom lista per tur</span>
          <span>{unplannedPerTrip}</span>
        </li>
      </ul>
    </section>
  );
}

/** `aiProposals` has been in the API since T37 but was not rendered anywhere until this task
 * (T39): the T37 acceptance criterion for the statistics section is closed here, with `bought`
 * (from the linked trip) added next to proposed and accepted. */
function AiProposalsSection({ aiProposals }: { aiProposals: AiProposalsStats }) {
  return (
    <section className="stack">
      <h3 className="eyebrow">AI-forslag</h3>
      <ul className="flex flex-col">
        <li className="flex justify-between">
          <span>Forslag</span>
          <span>{aiProposals.proposals}</span>
        </li>
        <li className="flex justify-between">
          <span>Foreslåtte varer</span>
          <span>{aiProposals.proposedItems}</span>
        </li>
        <li className="flex justify-between">
          <span>Godtatte varer</span>
          <span>{aiProposals.acceptedItems}</span>
        </li>
        <li className="flex justify-between">
          <span>Kjøpte varer</span>
          <span>{aiProposals.boughtItems}</span>
        </li>
      </ul>
    </section>
  );
}

function StatsAndHistory() {
  const [isOpen, setIsOpen] = useState(false);
  const stats = useStatsSummary(isOpen);
  const priceChanges = usePriceChanges(isOpen);
  const history = useShoppingListHistory(isOpen);

  return (
    <details onToggle={(event) => setIsOpen(event.currentTarget.open)}>
      <summary className="disclosure">Statistikk og historikk</summary>
      {isOpen && (
        <div className="flex flex-col gap-8 pt-4 pb-2">
          <DearerSection
            changes={priceChanges.data}
            isPending={priceChanges.isPending}
            isError={priceChanges.isError && priceChanges.data === undefined}
            error={priceChanges.error}
          />

          {stats.isPending && <p className="text-ink-muted">Laster …</p>}
          {stats.isError && stats.data === undefined && (
            <p>{loadErrorText(stats.error, 'Noe gikk galt')}</p>
          )}
          {stats.data !== undefined && (
            <>
              <MonthlyBarsSection months={stats.data.months} />
              <TopProductsSection products={stats.data.topProducts} />
              <TripsSection trips={stats.data.trips} />
              <AiProposalsSection aiProposals={stats.data.aiProposals} />
            </>
          )}

          {history.isPending && <p className="text-ink-muted">Laster …</p>}
          {history.isError && history.data === undefined && (
            <p>{loadErrorText(history.error, 'Noe gikk galt')}</p>
          )}
          {history.data !== undefined && <ShoppingListHistorySection lists={history.data} />}
        </div>
      )}
    </details>
  );
}

function ReceiptRow({ receipt }: { receipt: ReceiptSummary }) {
  const { showToast } = useToast();
  const scan = useScanReceipt();
  const warningLabel = warningCountLabel(receipt.warnings.length);

  function handleScan() {
    scan.mutate(receipt.id, {
      onError: (mutationError) => showToast(apiErrorMessage(mutationError)),
    });
  }

  return (
    <li className="flex items-center justify-between gap-3 py-3">
      <Link to={`/receipts/${receipt.id}`} className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{storeNameLabel(receipt)}</span>
        <span className="meta">
          {dateLabel(receipt)}
          {warningLabel !== null && <span className="sep text-danger">{warningLabel}</span>}
        </span>
      </Link>
      <div className="flex flex-shrink-0 flex-col items-end">
        <span className="whitespace-nowrap">
          {receipt.totalOre !== null ? formatOre(receipt.totalOre) : '–'}
        </span>
        {receipt.status !== 'done' && <ReceiptStatusBadge status={receipt.status} />}

        {receipt.status === 'uploaded' && (
          <button
            type="button"
            onClick={handleScan}
            data-usage="scan"
            disabled={scan.isPending}
            className="btn btn-primary px-3"
          >
            Skann
          </button>
        )}
      </div>
    </li>
  );
}

export default function ReceiptsPage() {
  const {
    data,
    isPending,
    error,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
  } = useReceiptsList();
  const scanAll = useScanReceipt();
  const { showToast } = useToast();

  const receipts = data?.pages.flat() ?? [];
  const uploadedIds = receipts
    .filter((receipt) => receipt.status === 'uploaded')
    .map((receipt) => receipt.id);

  async function handleScanAll() {
    for (const id of uploadedIds) {
      try {
        await scanAll.mutateAsync(id);
      } catch (caught) {
        showToast(apiErrorMessage(caught));
      }
    }
  }

  if (isPending) {
    return <p className="page text-ink-muted">Laster …</p>;
  }

  if (!data) {
    return <p className="page">{loadErrorText(error, 'Noe gikk galt')}</p>;
  }

  return (
    <div className="page">
      <h1 className="page-title">Kvitteringer</h1>

      {uploadedIds.length > 0 && (
        <button
          type="button"
          onClick={() => void handleScanAll()}
          data-usage="scan"
          disabled={scanAll.isPending}
          className="btn btn-primary"
        >
          {uploadedIds.length === 1 ? 'Skann (1)' : `Skann alle (${uploadedIds.length})`}
        </button>
      )}

      <StatsAndHistory />

      {receipts.length === 0 ? (
        <p className="text-ink-muted">Ingen kvitteringer ennå.</p>
      ) : (
        groupByMonth(receipts).map(([month, monthReceipts]) => (
          <section key={month} className="stack gap-0">
            <h2 className="eyebrow">{formatLongMonth(month)}</h2>
            <ul className="flex flex-col">
              {monthReceipts.map((receipt) => (
                <ReceiptRow key={receipt.id} receipt={receipt} />
              ))}
            </ul>
          </section>
        ))
      )}

      {isFetchNextPageError && <p>{loadErrorText(error, 'Noe gikk galt')}</p>}

      {hasNextPage && (
        <button
          type="button"
          onClick={() => void fetchNextPage()}
          disabled={isFetchingNextPage}
          className="btn btn-secondary"
        >
          Last flere
        </button>
      )}
    </div>
  );
}

import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { ShoppingList, ShoppingListItem } from '../../shared/schemas.ts';
import { isoWeekKey, todayInOslo } from '../../shared/dates.ts';
import { NETWORK_MESSAGE } from '../../shared/usage.ts';
import { isUnreachable, loadErrorText } from '../api/client.ts';
import { sendPendingChecks } from '../lib/checkSync.ts';
import { pendingChecks, subscribePendingChecks } from '../lib/offlineStore.ts';
import { SHOPPING_CATEGORY_ORDER } from '../../shared/categories.ts';
import { apiErrorMessage } from '../lib/errorMessage.ts';
import { formatShortDate, formatTimeInOslo } from '../lib/format.ts';
import { findExactProduct, searchResults } from '../lib/productSearch.ts';
import { useDebouncedValue } from '../lib/useDebouncedValue.ts';
import { logUsage } from '../lib/usage.ts';
import { useSearchMiss } from '../lib/useSearchMiss.ts';
import {
  useCompleteShoppingList,
  useCreateShoppingList,
  useCreateShoppingListItem,
  useCurrentShoppingList,
  useDeleteShoppingList,
  useDeleteShoppingListItem,
  useLatestShoppingList,
  useProductSearch,
  useRefreshShoppingList,
  useReopenShoppingList,
  useSuggestions,
  useToggleShoppingListItem,
} from '../api/queries.ts';
import PriceCheck from '../components/PriceCheck.tsx';
import ProposalPanel from '../components/ProposalPanel.tsx';
import ShoppingListItemRow from '../components/ShoppingListItemRow.tsx';
import SuggestionCard from '../components/SuggestionCard.tsx';
import { useToast } from '../components/Toast.tsx';

const DEBOUNCE_MS = 200;
const REMOVE_UNDO_MS = 6000;

function completedTodayInOslo(completedAt: string | null): boolean {
  return completedAt !== null && todayInOslo(new Date(completedAt)) === todayInOslo();
}

/** `isoWeekKey` works for any date within a week, not only its Monday (T32). */
function isoWeekNumber(date: string): number {
  return Number(isoWeekKey(date).split('-W')[1]);
}

function savedAtLabel(savedAt: number): string {
  const saved = new Date(savedAt);
  const day = todayInOslo(saved);
  const time = `kl. ${formatTimeInOslo(saved.toISOString())}`;
  return day === todayInOslo() ? time : `${formatShortDate(day)} ${time}`;
}

function SuggestionsPreview({ offline }: { offline: boolean }) {
  const { data: suggestions, isPending, isError, error } = useSuggestions();
  const { data: latestList } = useLatestShoppingList();
  const createList = useCreateShoppingList();
  // Only rendered/enabled through handleReopen, gated on completedToday below; the list id is
  // fixed once latestList loads, same as any other per-resource mutation hook in this file.
  const reopen = useReopenShoppingList(latestList?.id ?? -1);
  const { showToast } = useToast();

  function handleCreate() {
    createList.mutate(undefined, {
      onError: (mutationError) => showToast(apiErrorMessage(mutationError)),
    });
  }

  function handleReopen() {
    reopen.mutate(undefined, {
      onError: (mutationError) => showToast(apiErrorMessage(mutationError)),
    });
  }

  const completedToday =
    latestList != null &&
    latestList.status === 'done' &&
    completedTodayInOslo(latestList.completedAt);

  return (
    <div className="page">
      <div className="stack">
        <h1 className="page-title">Forslag til uke {isoWeekNumber(todayInOslo())}</h1>
        {completedToday && latestList.completedAt !== null && (
          <p className="text-ink-muted">
            <span>Handleturen ble fullført kl. {formatTimeInOslo(latestList.completedAt)}</span>
            <Link to={`/shopping-lists/${latestList.id}`} className="link sep">
              Se handleturen
            </Link>
          </p>
        )}
      </div>

      {offline && <p role="status">Uten nett. Det var ingen åpen handleliste sist.</p>}

      <div className="stack">
        <button
          type="button"
          onClick={handleCreate}
          data-usage="create-list"
          disabled={createList.isPending}
          className="btn btn-primary"
        >
          Lag handleliste
        </button>
        {completedToday && (
          <button
            type="button"
            onClick={handleReopen}
            data-usage="reopen-list"
            disabled={reopen.isPending}
            className="btn btn-secondary"
          >
            Gjenåpne listen
          </button>
        )}
      </div>

      {isPending && <p className="text-ink-muted">Laster …</p>}
      {isError && suggestions === undefined && <p>{loadErrorText(error, 'Noe gikk galt')}</p>}
      {suggestions?.length === 0 && <p className="text-ink-muted">Ingen forslag ennå.</p>}
      {suggestions !== undefined && suggestions.length > 0 && (
        <ul className="flex flex-col">
          {suggestions.map((suggestion) => (
            <SuggestionCard key={suggestion.productId} suggestion={suggestion} />
          ))}
        </ul>
      )}
    </div>
  );
}

function AddItemField({ listId, offline }: { listId: number; offline: boolean }) {
  const [query, setQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const debouncedQuery = useDebouncedValue(query, DEBOUNCE_MS);
  const { data: results } = useProductSearch(debouncedQuery, isOpen);
  const createItem = useCreateShoppingListItem(listId);
  const { showToast } = useToast();
  const recordMiss = useSearchMiss(query, debouncedQuery, results);

  function addItem(name: string, productId?: number) {
    const trimmed = name.trim();
    if (trimmed === '') {
      return;
    }
    recordMiss();
    setQuery('');
    setIsOpen(false);
    createItem.mutate(
      { name: trimmed, productId },
      { onError: (mutationError) => showToast(apiErrorMessage(mutationError)) },
    );
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      setIsOpen(false);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      // The click listener never sees an item added with Enter.
      if (query.trim() !== '') {
        logUsage('action', 'add-item');
      }
      const exactMatch = findExactProduct(results ?? [], query);
      if (exactMatch) {
        addItem(exactMatch.name, exactMatch.id);
      } else {
        addItem(query);
      }
    }
  }

  const trimmedQuery = query.trim();
  const { shown, hint } = searchResults(results ?? [], trimmedQuery);

  return (
    <div className="relative">
      <input
        type="text"
        role="combobox"
        aria-expanded={isOpen}
        aria-autocomplete="list"
        aria-label="Legg til vare"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setIsOpen(true);
        }}
        onFocus={() => setIsOpen(true)}
        onBlur={() => setIsOpen(false)}
        onKeyDown={handleKeyDown}
        placeholder={offline ? 'Å legge til varer krever nett' : 'Legg til vare …'}
        disabled={offline}
        className="field"
      />
      {isOpen && !offline && (
        // Keeps focus in the input while the list's own scrollbar is used.
        <ul role="listbox" className="popover" onMouseDown={(event) => event.preventDefault()}>
          {shown.map((product) => (
            <li key={product.id} role="option">
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => addItem(product.name, product.id)}
                data-usage="add-item"
                className="option"
              >
                {product.name}
              </button>
            </li>
          ))}
          {hint !== null && <li className="meta px-4 py-2">{hint}</li>}
          {trimmedQuery.length > 0 && (
            <li role="option">
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => addItem(trimmedQuery)}
                data-usage="add-item"
                className="option font-semibold text-accent"
              >
                Legg til «{trimmedQuery}»
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function boughtLabel(count: number): string {
  return count === 1 ? 'Kjøpt (1)' : `Kjøpt (${count})`;
}

/** T34: the toast after "Oppdater forslag". */
function addedItemsLabel(count: number): string {
  if (count === 0) {
    return 'Ingen nye forslag';
  }
  return count === 1 ? '1 vare lagt til' : `${count} varer lagt til`;
}

type PendingRemoval = { item: ShoppingListItem; timeoutId: ReturnType<typeof setTimeout> };

type OpenListViewProps = {
  list: ShoppingList;
  /** When the list was fetched, if the server cannot be reached now; otherwise null. */
  staleSince: number | null;
};

function OpenListView({ list, staleSince }: OpenListViewProps) {
  const queryClient = useQueryClient();
  const completeList = useCompleteShoppingList(list.id);
  const reopen = useReopenShoppingList(list.id);
  const deleteList = useDeleteShoppingList(list.id);
  const refresh = useRefreshShoppingList(list.id);
  const deleteItem = useDeleteShoppingListItem();
  const { showToast } = useToast();
  // A stored queue read synchronously, so a tap shows in the same tick (T17), offline too.
  const pending = useSyncExternalStore(subscribePendingChecks, pendingChecks);
  const toggle = useToggleShoppingListItem({
    onError: (error) => showToast(apiErrorMessage(error)),
  });
  // The ref stops a second tap in the same tick; the state is what the button shows.
  const finishingRef = useRef(false);
  const [isFinishing, setFinishingState] = useState(false);
  function setFinishing(finishing: boolean) {
    finishingRef.current = finishing;
    setFinishingState(finishing);
  }

  // Deferred removal (T31): tapping "Fjern" hides the row and offers "Angre" for 6s before the
  // DELETE is actually sent. Only one removal is pending at a time, so a ref (not state) holds it
  // — the timeout callback and the "second removal" and "unmount" flush paths all need the current
  // value synchronously, not a stale render's closure.
  const pendingRemovalRef = useRef<PendingRemoval | null>(null);
  const [removedItemId, setRemovedItemId] = useState<number | null>(null);

  const items = list.items
    .filter((item) => item.id !== removedItemId)
    .map((item) => ({
      ...item,
      checked: pending[item.id] ?? item.checked,
    }));
  const uncheckedItems = items.filter((item) => !item.checked);
  const checkedItems = items.filter((item) => item.checked);

  // Grouped in store-walk order (T32); a group with no items in it is not rendered. `position` is
  // kept on the item but no longer drives the on-screen order.
  const groupedUncheckedItems = SHOPPING_CATEGORY_ORDER.map((category) => ({
    category,
    items: uncheckedItems
      .filter((item) => (item.category ?? 'Annet') === category)
      .sort((a, b) => a.name.localeCompare(b.name, 'nb')),
  })).filter((group) => group.items.length > 0);

  function sendPendingRemoval() {
    const pending = pendingRemovalRef.current;
    if (pending === null) {
      return;
    }
    clearTimeout(pending.timeoutId);
    pendingRemovalRef.current = null;
    deleteItem.mutate(pending.item.id, {
      onError: (mutationError) => {
        setRemovedItemId((current) => (current === pending.item.id ? null : current));
        showToast(apiErrorMessage(mutationError));
      },
    });
  }

  // Flush whatever is pending when this view goes away (T31), and only then: the closure is fixed
  // at mount, but it reads pendingRemovalRef.current at call time, which is always current, and
  // calls deleteItem.mutate/showToast from that same render, functionally equivalent to any other
  // render's since both close over the same stable queryClient and toast context.
  useEffect(() => {
    return () => {
      sendPendingRemoval();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flush-on-unmount only, see comment above
  }, []);

  function handleToggle(item: ShoppingListItem) {
    toggle.mutate({ id: item.id, checked: !(pendingChecks()[item.id] ?? item.checked) });
  }

  function handleRemove(item: ShoppingListItem) {
    sendPendingRemoval(); // only one removal pending at a time
    const timeoutId = setTimeout(sendPendingRemoval, REMOVE_UNDO_MS);
    pendingRemovalRef.current = { item, timeoutId };
    setRemovedItemId(item.id);
    showToast(`«${item.name}» fjernet`, {
      actionLabel: 'Angre',
      onAction: () => {
        if (pendingRemovalRef.current?.item.id === item.id) {
          clearTimeout(pendingRemovalRef.current.timeoutId);
          pendingRemovalRef.current = null;
          setRemovedItemId(null);
        }
      },
    });
  }

  function handleComplete() {
    if (finishingRef.current) {
      return;
    }
    setFinishing(true);
    // A pending removal must not outlive the list it belongs to (T31 review F1): flushed here,
    // while the list is still open, instead of possibly racing the completion via the unmount
    // flush and hitting a 409 on a now-done list, which would replace this toast with the error.
    sendPendingRemoval();
    const unsent = () => list.items.some((item) => pendingChecks()[item.id] !== undefined);
    if (!unsent()) {
      complete();
      return;
    }
    // Completed first, the server would refuse the check-offs that have not reached it.
    void sendPendingChecks(queryClient).then(() => {
      if (unsent()) {
        setFinishing(false);
        showToast(NETWORK_MESSAGE);
        return;
      }
      complete();
    });
  }

  function complete() {
    completeList.mutate(undefined, {
      onSuccess: () => {
        showToast('Handleturen er fullført', {
          actionLabel: 'Angre',
          onAction: () => {
            reopen.mutate(undefined, {
              onError: (mutationError) => showToast(apiErrorMessage(mutationError)),
            });
          },
        });
      },
      onError: (mutationError) => showToast(apiErrorMessage(mutationError)),
      onSettled: () => setFinishing(false),
    });
  }

  function handleDeleteList() {
    if (!window.confirm('Slette handlelisten? Dette kan ikke angres.')) {
      return;
    }
    // The list's own delete cascades its items, so a pending removal is cancelled, not flushed
    // (T31 review F1): sending it separately would race a list that is about to stop existing.
    if (pendingRemovalRef.current !== null) {
      clearTimeout(pendingRemovalRef.current.timeoutId);
      pendingRemovalRef.current = null;
    }
    deleteList.mutate(undefined, {
      onError: (mutationError) => showToast(apiErrorMessage(mutationError)),
    });
  }

  function handleRefresh() {
    const previousItemIds = new Set(list.items.map((item) => item.id));
    refresh.mutate(undefined, {
      onSuccess: (updated) => {
        const addedCount = updated.items.filter((item) => !previousItemIds.has(item.id)).length;
        showToast(addedItemsLabel(addedCount));
      },
      onError: (mutationError) => showToast(apiErrorMessage(mutationError)),
    });
  }

  return (
    <div className="page">
      <div className="stack">
        <h1 className="page-title">Handleliste uke {isoWeekNumber(list.weekStart)}</h1>
        <p className="text-ink-muted">
          {checkedItems.length} av {items.length} kjøpt
        </p>
        {staleSince !== null && (
          <p role="status">Uten nett. Viser lista fra {savedAtLabel(staleSince)}.</p>
        )}
      </div>

      {/* Sticky, so adding is at hand wherever the list is scrolled to; the popover opens
          downwards and the z-index keeps it above the rows and the bottom bar (T53). */}
      <div className="sticky top-0 z-10 -mx-5 -my-2 bg-paper px-5 py-2">
        <AddItemField listId={list.id} offline={staleSince !== null} />
      </div>

      {uncheckedItems.length === 0 && checkedItems.length === 0 ? (
        <p className="text-ink-muted">Handlelisten er tom.</p>
      ) : (
        groupedUncheckedItems.map(({ category, items: categoryItems }) => (
          <div key={category} className="stack gap-0">
            <h2 className="eyebrow">{category}</h2>
            <ul>
              {categoryItems.map((item) => (
                <ShoppingListItemRow
                  key={item.id}
                  item={item}
                  onToggle={() => handleToggle(item)}
                  onRemove={() => handleRemove(item)}
                />
              ))}
            </ul>
          </div>
        ))
      )}

      {checkedItems.length > 0 && (
        <div className="stack gap-0">
          <p className="eyebrow">{boughtLabel(checkedItems.length)}</p>
          <ul>
            {checkedItems.map((item) => (
              <ShoppingListItemRow
                key={item.id}
                item={item}
                onToggle={() => handleToggle(item)}
                onRemove={() => handleRemove(item)}
              />
            ))}
          </ul>
        </div>
      )}

      <div className="stack">
        <ProposalPanel listId={list.id} />
        <PriceCheck key={list.id} listId={list.id} items={list.items} />
        <button
          type="button"
          onClick={handleRefresh}
          data-usage="refresh-suggestions"
          disabled={refresh.isPending}
          className="btn btn-secondary"
        >
          Oppdater forslag
        </button>
        <button
          type="button"
          onClick={handleComplete}
          data-usage="finish-trip"
          disabled={isFinishing || completeList.isPending}
          className="btn btn-primary"
        >
          {isFinishing ? 'Fullfører …' : 'Ferdig handlet'}
        </button>
        <button
          type="button"
          onClick={handleDeleteList}
          data-usage="delete-list"
          disabled={deleteList.isPending}
          className="btn btn-danger"
        >
          Slett listen
        </button>
      </div>
    </div>
  );
}

export default function ShoppingListPage() {
  const { data: list, isPending, isError, error, dataUpdatedAt } = useCurrentShoppingList();

  if (isPending) {
    return <p className="page text-ink-muted">Laster …</p>;
  }

  // A failed poll keeps the list that is already on screen (T52).
  if (isError && list === undefined) {
    return <p className="page">{loadErrorText(error, 'Noe gikk galt')}</p>;
  }

  const offline = isError && isUnreachable(error);

  return list === null ? (
    <SuggestionsPreview offline={offline} />
  ) : (
    <OpenListView list={list as ShoppingList} staleSince={offline ? dataUpdatedAt : null} />
  );
}

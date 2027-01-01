import type { QueryClient } from '@tanstack/react-query';
import type { ShoppingList, ShoppingListItem } from '../../shared/schemas.ts';
import { ApiRequestError, fetchJson, isUnreachable, REQUEST_TIMEOUT_MS } from '../api/client.ts';
import { dropCheck, pendingChecks, queueCheck, saveListItem, settleCheck } from './offlineStore.ts';

export const CURRENT_SHOPPING_LIST_KEY = ['shopping-list', 'current'];

/** One request per item at a time, so the server gets an item's taps in order. */
const inFlight = new Map<number, Promise<void>>();

type Rejection = (error: Error) => void;
const rejectionListeners = new Set<Rejection>();

export function subscribeRejectedChecks(listener: Rejection): () => void {
  rejectionListeners.add(listener);
  return () => rejectionListeners.delete(listener);
}

/** No verdict from our server: keep the check-off and try again later. A 401 waits for login. */
function isWorthRetrying(error: unknown): boolean {
  return (
    !(error instanceof ApiRequestError) ||
    isUnreachable(error) ||
    error.requestId === '' ||
    [401, 408, 429].includes(error.status)
  );
}

async function storeSavedItem(queryClient: QueryClient, saved: ShoppingListItem): Promise<void> {
  // A poll that was already on its way would show the state from before the save.
  await queryClient.cancelQueries({ queryKey: CURRENT_SHOPPING_LIST_KEY });
  const updatedAt = queryClient.getQueryState(CURRENT_SHOPPING_LIST_KEY)?.dataUpdatedAt;
  queryClient.setQueryData<ShoppingList | null>(
    CURRENT_SHOPPING_LIST_KEY,
    (list) =>
      list && {
        ...list,
        items: list.items.map((item) => (item.id === saved.id ? saved : item)),
      },
    // One saved item does not make the rest of the list any newer.
    { updatedAt },
  );
}

async function sendItem(queryClient: QueryClient, id: number): Promise<void> {
  for (let checked = pendingChecks()[id]; checked !== undefined; checked = pendingChecks()[id]) {
    try {
      const saved = await fetchJson<ShoppingListItem>(
        `/api/shopping-list-items/${id}`,
        { method: 'PATCH', body: JSON.stringify({ checked }) },
        { timeoutMs: REQUEST_TIMEOUT_MS },
      );
      await storeSavedItem(queryClient, saved);
      saveListItem(saved);
      settleCheck(id, checked);
    } catch (error) {
      if (isWorthRetrying(error)) {
        return;
      }
      // Deleted item, deleted list or completed list: nothing left to check off.
      if (error instanceof ApiRequestError && [404, 409].includes(error.status)) {
        dropCheck(id);
      } else {
        settleCheck(id, checked);
        rejectionListeners.forEach((listener) => listener(error as Error));
      }
    }
    void queryClient.invalidateQueries({ queryKey: CURRENT_SHOPPING_LIST_KEY });
  }
}

/** Resolves when every queued check-off has been sent or has failed for now. */
export function sendPendingChecks(queryClient: QueryClient): Promise<unknown> {
  return Promise.all(
    Object.keys(pendingChecks()).map((key) => {
      const id = Number(key);
      let sending = inFlight.get(id);
      if (sending === undefined) {
        sending = sendItem(queryClient, id).finally(() => inFlight.delete(id));
        inFlight.set(id, sending);
      }
      return sending;
    }),
  );
}

export function checkOff(queryClient: QueryClient, id: number, checked: boolean): void {
  queueCheck(id, checked);
  void sendPendingChecks(queryClient);
}

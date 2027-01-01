import {
  shoppingListSchema,
  type ShoppingList,
  type ShoppingListItem,
} from '../../shared/schemas.ts';

/** What survives closing the app without network (ADR-0027). Everything here is cleared at
 * logout, since other people may use the phone. */
const LIST_KEY = 'kvitteringer.openList';
const CHECKS_KEY = 'kvitteringer.pendingChecks';
const SESSION_KEY = 'kvitteringer.session';

/** The choice not yet sent, per item id: the last one wins. */
export type PendingChecks = Readonly<Record<number, boolean>>;

/** Used when the browser refuses storage (private mode, full quota): the app then works until it
 * is closed, as it did before. */
const memory = new Map<string, string>();

function read(key: string): string | null {
  try {
    return memory.get(key) ?? window.localStorage.getItem(key);
  } catch {
    return memory.get(key) ?? null;
  }
}

function write(key: string, value: string | null): void {
  memory.delete(key);
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    if (value !== null) {
      memory.set(key, value);
    }
  }
}

function parse(raw: string | null): unknown {
  try {
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

export type StoredList = { list: ShoppingList | null; savedAt: number };

export function loadStoredList(): StoredList | null {
  const stored = parse(read(LIST_KEY)) as Partial<StoredList> | null;
  if (typeof stored?.savedAt !== 'number') {
    return null;
  }
  // A list stored by an older build that no longer fits the schema is dropped.
  const list = shoppingListSchema.nullable().safeParse(stored.list);
  return list.success ? { list: list.data, savedAt: stored.savedAt } : null;
}

export function saveList(list: ShoppingList | null, savedAt: number): void {
  write(LIST_KEY, JSON.stringify({ list, savedAt }));
}

/** For a saved check-off, whether or not the list page is there to store it. The list is no newer
 * for it, so `savedAt` stands. */
export function saveListItem(item: ShoppingListItem): void {
  const stored = loadStoredList();
  if (stored?.list) {
    const items = stored.list.items.map((row) => (row.id === item.id ? item : row));
    saveList({ ...stored.list, items }, stored.savedAt);
  }
}

export function hasSession(): boolean {
  return read(SESSION_KEY) !== null;
}

export function setSession(active: boolean): void {
  write(SESSION_KEY, active ? '1' : null);
}

const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cachedChecks: PendingChecks = {};

/** The same object until the stored queue changes, as `useSyncExternalStore` requires. */
export function pendingChecks(): PendingChecks {
  const raw = read(CHECKS_KEY);
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedChecks = (parse(raw) as PendingChecks | null) ?? {};
  }
  return cachedChecks;
}

export function subscribePendingChecks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setCheck(id: number, checked: boolean | null): void {
  const next: Record<number, boolean> = { ...pendingChecks() };
  if (checked === null) {
    delete next[id];
  } else {
    next[id] = checked;
  }
  write(CHECKS_KEY, Object.keys(next).length === 0 ? null : JSON.stringify(next));
  listeners.forEach((listener) => listener());
}

export function queueCheck(id: number, checked: boolean): void {
  setCheck(id, checked);
}

/** The server answered for `sentChecked`; a later, different choice stays queued. */
export function settleCheck(id: number, sentChecked: boolean): void {
  if (pendingChecks()[id] === sentChecked) {
    setCheck(id, null);
  }
}

export function dropCheck(id: number): void {
  setCheck(id, null);
}

export function clearOfflineData(): void {
  write(LIST_KEY, null);
  write(SESSION_KEY, null);
  write(CHECKS_KEY, null);
  listeners.forEach((listener) => listener());
}

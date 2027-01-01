# ADR-0027: The shopping list works without network

- Status: Accepted
- Date: 2027-01-01

## Context

The list is used in the store, where there is often no coverage or poor coverage.
The page showed an error when the network dropped, and a check-off was lost.
Two phones share the open list.

## Decision

### What is kept on the phone

- A service worker written in this repository (`src/client/serviceWorker.js`) keeps the app shell: `index.html`, the hashed assets, the manifest and the icons. It never caches or answers anything under `/api/`.
- `localStorage` keeps the last answer of `GET /api/shopping-lists/current`, the queue of unsent check-offs, and a note that the phone has been logged in. No new dependency.
- Logging out clears all three. An expired session (401) keeps the list and the queue for the next login, but the stored list can no longer be opened without one.

### Check-offs

- A check-off is shown at once and queued per item; the last choice wins.
- The queue is sent at once, when the app opens or comes to the front, on the `online` event, and every 15 s while something is waiting. A request gives up after 8 s.
- `PATCH /api/shopping-list-items/:id` with `{ checked }` sets a value, so sending it twice has the same effect as once.
- No verdict from the server (no network, timeout, 502, 503, 504, an answer that is not ours, 401, 408, 429) keeps the check-off. 404 and 409 mean the item or list was deleted or completed, and it is dropped silently. Any other error drops it and shows the message.
- `Ferdig handlet` first sends what is queued, and does not complete the list if that fails, since the server refuses check-offs on a completed list.

### Two phones

The server keeps no time per item, and a check-off is only true or false, so neither side can tell which of two choices is newer.
The simplest honest rule: the phone shows the server's list with its own unsent check-offs on top, and an unsent check-off wins when it arrives.

The known gap: phone A checks or unchecks an item without network, and phone B later changes the same item. When A reconnects, A's older choice wins, however old it is.
It stops at a list that is completed or deleted when A reconnects, where the check-off is dropped.
A list that was completed and reopened in between is open again, so the check-off is applied there too.
Closing the gap takes a time per check-off on the server, which means a new column and a migration. That is worth doing if the household sees it happen.

### Everything else

Adding, editing, deleting, completing, suggestions, price check, scanning and the other pages need network and say so.
Adding is not queued: posting the same item twice makes two items.

### A new deploy

- The build writes `sw.js` with a hash of every built file, so any change installs a new worker. It fetches the whole new build into its own cache, takes over and deletes the old cache. A build that cannot be fetched whole is not installed.
- A page load takes `index.html` from the network, and the cached one only when the network fails, answers 5xx or takes more than 4 s. The cache is only written by an install, so the cached page and its assets are always from the same build.
- The server sends `index.html` and `sw.js` with `Cache-Control: no-cache`.

### Switching the worker off

Ship a release where `src/client/serviceWorker.js` is the following and `main.tsx` no longer registers it. The file must stay at `/sw.js`, because that is where installed phones look.

```js
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) =>
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.map((name) => caches.delete(name))))
      .then(() => self.registration.unregister()),
  ),
);
```

Keep it for a few releases, so that a phone that is rarely opened gets it too.

## Consequences

- Where service workers are unavailable (a context that is not secure), the app cannot be opened without network, and otherwise works the same.
- A server that takes more than 4 s to wake shows the previous build for that one load when a deploy happened meanwhile.
- A period without network is one `api_error` note in the usage log (ADR-0023), and queued events are now kept, up to the queue's cap, until the server answers again.
- The list is readable on a phone by whoever holds it until someone logs out, as the logged-in app already is. The app has no logout button.

## Alternatives considered

- Workbox or `vite-plugin-pwa`: rejected — a dependency and its configuration for one cache and one page rule.
- React Query's persisted cache and paused mutations: rejected — it takes more packages, and persisting every query would keep more on the phone than the list.
- IndexedDB: rejected — one list and a few booleans, and a check-off has to be readable in the same tick as the tap.
- Background Sync: rejected — Safari does not have it, and the phone is opened again anyway.
- Sending the age of each check-off and storing a time per item: the fix for the gap above; left out to avoid a schema change for a case that takes both phones on the same item within one offline period.
- Sending nothing when the taps on an item end where they began: rejected — a request that hung may have reached the server, and the phone cannot know, so the last choice could be lost.
- Cache-first for the page: rejected — a new deploy would show one open late.

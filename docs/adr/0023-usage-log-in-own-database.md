# ADR-0023: A usage log in the app's own database

- Status: Accepted
- Date: 2027-01-01

## Context

After some shopping trips the household wants to know what works and what is annoying in the app, without doing anything to collect it.
The app has request logs, but they do not say what someone searched for in vain, which buttons are never pressed, or what felt wrong.
The logs also disappear with the container.

## Decision

- One table, `usage_events`, in the app's SQLite database. Nothing is sent to a third party.
- The client records searches without hits, error messages and errors, failed and slow calls, and presses on a fixed list of buttons (`ACTION_SLUGS`). The server records its own 5xx errors. `Dette irriterte meg`, on every logged-in page, stores a sentence in the household's own words.
- A row holds a kind, the route pattern of the page (`/receipts/:id`, never the id), a capped detail and, for a slow call, its duration. A detail is feedback text, a search text, an error message, a method and route pattern, or an action slug; never a button's text or a picked product's name.
- Rows older than 180 days are deleted at startup, except feedback, which stays.
- There is no page for the numbers. An agent reads `GET /api/usage-events/summary` when asked.
- The log never gets in the way: it does not block, show errors or retry. Only feedback, which someone chose to send, says when it failed.

## Consequences

- Search texts and error messages are stored with the rest of the household data and replicated with it. An error message can quote data the app was handling.
- Events still queued when the network or the session is gone are lost. The numbers show tendencies, not an exact count.
- A new main button is added to `ACTION_SLUGS` and marked with `data-usage`, or it is not counted.
- A failed load is retried by the query library, and each attempt counts as its own `api_error`, and `server_error` when the server answered. Counting loads instead would mean tying `fetchJson` to the query cache.
- Without a switch, turning the log off means changing code.

## Alternatives considered

- A hosted analytics or error tracking service: rejected — it sends what the household buys and searches for to a third party, and adds an account and a dependency for two users.
- A page or dashboard in the app: rejected — the household would have to look at it; the point is that they do nothing.
- Reading the server log: rejected — it knows nothing about searches, buttons or messages on screen, and is not kept.
- Recording every click with its text: rejected — it stores product names for no question anyone asked.

# ADR-0022: Price check through an optional external price service

- Status: Accepted
- Date: 2027-01-01

## Context

The household wants to see what the open shopping list costs at Oda, Meny, Spar and Joker.
Price comparison was out of scope for the MVP, and the app has no price data of its own beyond what the household paid.
A small price service that the household runs already searches the chains' public product data: `GET /sok?q=` for products and `GET /kurv?v=<ean>,…` for their prices.
Receipts from one of the grocery groups print exactly the product names the service uses: searching the receipt text and taking the hit whose normalised name equals it identified 26 of 29 list items in 9 s.

## Decision

- The service stays a separate program. The app only knows its base URL, `PRICE_API_URL`; unset, the feature is off: `GET /api/health` reports `priceCheck: 'off'`, the button is hidden and the endpoint answers `404`.
- `GET /api/shopping-lists/:id/prices` computes the answer on demand and stores nothing.
- A product is identified from the receipt text it has most often been bought as (ties by the latest purchase; a group counts its variants). An exact hit on that text is the match.
  Without one, or for an item without a product, the top hit for the item's own name is used and marked `approximate`.
  Without one, its second and third most common texts are tried before the item name, and such a match is marked approximate: for a broad group ("sausages") another variant the household buys is a better guess than the service's top hit for the word.
- Comparable sums cover only the items every compared store has; each store's sum over everything it has is given beside it.
  A store with fewer than half as many of the items as the best store is shown but not compared: in a trial on a 31-item list one store had 6 items, and comparing all four left 5.
- Goods the service marks as sold by weight are listed apart and are in no sum. Their price is per kg for some and per piece for others, and the answer does not say which, so the app names no unit.
- Kiwi is left out: the service has only a few of its prices. ADR-0024 shows it with prices from the household's receipts instead.
- At most four searches run at once, searches stop after 30 s and the whole check after 45 s. Searches are cached in memory for 6 hours, at most 500 of them.
- Every answer from the service is validated with zod. A failed search marks the result `incomplete`; when no search works, or the price lookup fails, the endpoint answers `502`.

## Consequences

- The names and receipt texts of unchecked items leave the app, go to the price service and from there to the chains' public APIs. Nothing else about the household is sent.
- The prices are what the chains publish online, which need not be the price in the local shop.
- In production on Render the feature stays off unless a reachable service is configured; the service has no authentication, so it must not be exposed to the internet as it is.
- From a container the host is `host.docker.internal`; `docker-compose.yml` adds that name for Linux, where the service must also listen on an address the container can reach.

## Alternatives considered

- Fetch the chains' APIs from the app: rejected — it moves scraping, rate limiting and product matching across chains into this app, for a feature that already works as a separate program.
- Store EAN codes on products: rejected for now — searching by receipt text finds most items without a schema change.
- Estimate from the household's own receipts: rejected — it only knows the stores the household shops in.

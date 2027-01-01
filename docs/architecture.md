# Kvitteringer — architecture

Status: accepted design, not yet implemented.
Date: 2026-09-05.
Decisions referenced as `ADR-NNNN` live in `docs/adr/`.

## 1. Purpose

Kvitteringer keeps track of what a household buys at the grocery store and how often.
A household member photographs the paper receipt after each weekly shop.
An LLM (Kimi, Moonshot AI) reads the photo and returns the lines.
The app maps each line to a canonical product, keeps purchase history per product, and uses that history to suggest a shopping list for the next weekly trip.

The household shops about once a week, so all frequency logic is built around weekly trips.

### In scope (MVP)

- Log in with the shared household password.
- Upload one or more receipt photos from the camera or the photo library, start the scan as a separate step, and follow processing status.
- Automatic extraction of store, date, total and lines, with sanity warnings.
- Automatic mapping of lines to canonical products; deterministic for lines seen before, LLM-assisted for new ones.
- Review a receipt: correct store, date, total, and the product mapping of any line.
  Corrections teach the mapping so the same receipt text maps correctly next time.
- Product list with purchase count, last purchase and typical interval; rename, categorise, merge, and mark "do not suggest".
- Suggested shopping list for the coming trip based on purchase history, editable, with check-off in the store.
- Installable on a phone home screen (PWA manifest), mobile-first layout.

### Out of scope (MVP)

- Store price history or recipe features (the `shopper` app does those). Comparing what the open list costs per store is the optional price check (ADR-0022).
- Offline scanning and background sync.
- Multiple households or per-person data.
- Spending statistics beyond a simple per-month total (planned phase 2, task T23).
- Learning quantities per recipe or meal plan.

## 2. Usage scenarios

1. After shopping.
   Open the app, tap "Skann", take a photo; it uploads at once. Tap "Skann (1)".
   The app shows "Leser kvittering…" for 10–40 seconds, then the review screen with 23 lines, 21 mapped to known products and 2 new products created.
   The total matches the sum of the lines, so there is no warning.
   Tap "Ferdig".
2. Fixing a mapping.
   A line "TINE YT REST 330ML" was mapped to "Yoghurt" but is a protein drink.
   Tap the line, search "protein", pick "Proteindrikk", or type a new product name.
   Next time the same text appears it maps to "Proteindrikk" without asking the LLM.
3. Before shopping.
   Open the app on Friday, tap "Lag handleliste".
   The list contains 18 items such as "Lettmelk 1 l, 2 stk, kjøpes ca. hver 7. dag" and "Kaffe, sist for 20 dager siden".
   Remove two items, add "Bursdagskake", and check items off in the store.
4. Catching up.
   Pick six receipt photos from the library; they upload one after the other.
   Tap "Skann alle (6)" and open the receipts list, where the six move from "Lastet opp" through "Leser…" to "Klar".

## 3. Stack

Identical to the sibling `training-log` app, plus the pieces needed for images and the LLM.

| Layer | Choice | Version floor | Decision |
| --- | --- | --- | --- |
| Language | TypeScript, strict mode | 5.x | ADR-0002 |
| Runtime | Node.js | 22 LTS | ADR-0002 |
| Frontend | React, Vite, React Router, TanStack Query, Tailwind CSS | React 19, Vite 7, Router 7, Query 5, Tailwind 4 | ADR-0002 |
| Backend | Fastify with `@fastify/cookie`, `@fastify/static`, `@fastify/rate-limit`, `@fastify/multipart` | Fastify 5 | ADR-0002 |
| Images | `sharp` for validation, EXIF rotation, resize and JPEG re-encode | 0.33+ | ADR-0005 |
| LLM | Kimi K3 or Grok via the OpenAI SDK, JSON mode, provider selectable per purpose (extraction/matching, and separately the list proposal) | openai 5.x | ADR-0003, ADR-0015, ADR-0016, ADR-0017, ADR-0021 |
| Validation | zod, schemas shared between client and server | 4.x | ADR-0013 |
| Database | SQLite via `better-sqlite3`, Drizzle ORM, `drizzle-kit` migrations | Drizzle 0.4x | ADR-0010 |
| Backup | Litestream replication to S3-compatible storage | 0.3.x | ADR-0011 |
| Logging | pino | 9.x | ADR-0012 |
| Tests | Vitest, React Testing Library, Fastify `inject`, fake LLM client, extraction eval set | Vitest 3 | ADR-0014 |
| Deploy | Docker image on Render (free plan) | — | ADR-0011 |

The versions in the table above are floors, not targets.
Pin exact versions in `package.json` and take the newest stable release on npm for every dependency, including a newer major, unless one of these stops it:

- a peer dependency range of another pinned package excludes it;
- it needs a different Node.js major than the Dockerfile uses, which is an ADR decision, so ask;
- `lint`, `typecheck`, `test` and `build` cannot pass with configuration changes only, or the upgrade contradicts a task or an ADR, so ask;
- the release is a pre-release, or its release notes call it unstable.

In those cases take the newest release that does work and record the reason in the commit body, one line per package.
Dependencies shared with the sibling app `training-log` are pinned to the same version in both repositories.
Confirmed with Ruben 2026-09-06, superseding the narrower reading of "version floor" used for T01–T03.

## 4. System overview

```
Phone browser (PWA)
   |  1. photo -> canvas downscale -> JPEG upload (multipart)
   v
Render web service (one Docker container)
   Fastify process
     /                 -> static SPA from dist/client
     /api/*            -> JSON API (auth cookie)
     POST /api/receipts -> store image + receipt(status=uploaded) -> 201
     POST /api/receipts/:id/scan -> status=pending -> 202 -> enqueue
     Job runner (in-process, one at a time)          ADR-0006
        2. extraction  --image + prompt-->  Kimi (api.moonshot.ai)   ADR-0003
        3. alias lookup (deterministic)                              ADR-0004
        4. matching    --unknown texts + known products--> Kimi (only if needed)
        5. save lines, products, aliases; status=done
     GET /api/receipts/:id  <- client polls every 2 s while pending/processing
     better-sqlite3 -> /data/receipt-scanner.db (WAL) incl. receipt images as BLOBs   ADR-0005
   Litestream process -> S3 bucket
```

The only required external dependency at runtime is the Kimi API; the price check (ADR-0022) uses an optional price service at `PRICE_API_URL`.
Everything else is one container and one SQLite file.

## 5. Repository layout

```
receipt-scanner/
  docs/
    architecture.md
    adr/
    tasks.md
  src/
    shared/
      schemas.ts             zod schemas for API payloads and inferred types
      dates.ts               civil date helpers: isIsoDate, diffDays, mondayOf, isoWeekKey, todayInOslo
      money.ts               formatOre(ore) -> "43,80 kr", parseNok(string|number) -> ore
      categories.ts          PRODUCT_CATEGORIES constant, SHOPPING_CATEGORY_ORDER (store-walk order, T32)
      normalize.ts           normalizeText(), shared with the client for ProductPicker's exact-match check
      priceCheck.ts          PRICE_STORES and the zod schema of the price check answer (T55)
      calendar.ts            calendarEvents(today, horizonDays): pure, no I/O; public holidays, Oslo school holidays, Halloween, advent, fellesferie (T37)
    server/
      index.ts
      app.ts                 buildApp(options)
      config.ts
      db/
        schema.ts
        client.ts
        migrate.ts
      plugins/
        auth.ts
      lib/
        errors.ts
        priceService.ts      createPriceService(): zod-validated, cached client for the price service (T55)
        images.ts            normaliseImage(buffer): validate, rotate, resize, encode JPEG, sha256; segmentImage(bytes): tile a tall image
      llm/
        LlmClient.ts         interface + request/result types
        OpenAiCompatibleClient.ts   Kimi and Grok, provider-aware; createLlmClient(config, logger) routes per purpose (ADR-0017)
        PurposeRoutingLlmClient.ts  routes completeJson(request) to the LlmClient registered for request.purpose, or a fallback (ADR-0017)
        FakeLlmClient.ts     scripted test double
        extractReceipt.ts    buildExtractionRequest(), parseExtraction()
        matchProducts.ts     buildMatchRequest(), parseMatches()
        proposeList.ts       runProposal(llm, context): builds the request, parses and filters the model's items (T37)
        prompts/
          extractReceipt.prompt.ts   EXTRACT_PROMPT_VERSION and the system prompt text
          matchProducts.prompt.ts    MATCH_PROMPT_VERSION and the system prompt text
          proposeList.prompt.ts      PROPOSE_PROMPT_VERSION and the system prompt text (T37)
      domain/
        extraction.ts        applyExtraction(): decimals -> øre, warnings, line kinds
        matching.ts          matchLines(): alias lookup, LLM matching, product and alias upserts
        autoGroup.ts         buildGroupFinder(products): pure; the existing group a new product clearly belongs to (T62, ADR-0025)
        suggestions.ts       computeSuggestions(histories, today): pure function
        merge.ts             mergeProducts()
        priceCheck.ts        checkPrices(): matches unchecked list items to store products and sums per store (T55, ADR-0022)
        receiptPrices.ts     receiptPrices(): what the household last paid per chain the price service cannot price (T60, ADR-0024)
        receiptWarnings.ts   computeLineSum(), hasUnmatchedItemLine(): shared by receipts.ts and receiptLines.ts
        proposalContext.ts   buildProposalContext(...): pure given its inputs; serialises history, calendar and list state for the propose call (T37)
        tripLink.ts          findTripList(purchaseDate, candidates): pure; the automatic receipt-to-list linking rule (T39, ADR-0018)
        importReceipt.ts     findImportedReceipt(db, purchase): whether an imported purchase is already there (T63, ADR-0026)
        trip.ts              computeTrip({ items, lines, productNames, parentOf }): pure; planned/bought/notBought/unplanned, computed on read (T39, ADR-0018; parentOf added T40, ADR-0019)
        productGroups.ts     foldHistories(histories, parentOf, parents), findGroupCandidates(products): pure; a parent product folds its variants (T40, ADR-0019)
      jobs/
        receiptProcessor.ts  queue, processReceipt(), requeueUnfinished()
      routes/
        health.ts
        receipts.ts
        receiptLines.ts
        receiptImport.ts     POST /api/receipts/import (T63, ADR-0026)
        products.ts
        suggestions.ts
        shoppingLists.ts
        priceCheck.ts
        stats.ts
    client/
      index.html
      main.tsx
      App.tsx
      api/
        client.ts
        queries.ts
      lib/
        downscaleImage.ts    File -> Blob (JPEG, short edge capped at 1600 px, no long-edge cap)
        format.ts
      pages/
        LoginPage.tsx
        ShoppingListPage.tsx   route /
        ShoppingListDetailPage.tsx   route /shopping-lists/:id, read-only, Handleturen (T39)
        ScanPage.tsx           route /scan
        ReceiptsPage.tsx       route /receipts
        ReceiptPage.tsx        route /receipts/:id
        ProductsPage.tsx       route /products
        ProductPage.tsx        route /products/:id
      components/
        AppShell.tsx
        ReceiptStatusBadge.tsx
        ReceiptLineRow.tsx
        ProductPicker.tsx
        SuggestionCard.tsx
        PriceCheck.tsx       "Sjekk pris" and its result (T55)
        ShoppingListItemRow.tsx
        Toast.tsx
      styles.css
      public/
        manifest.webmanifest
        icons/                 icon-192.png, icon-512.png, apple-touch-icon.png
  drizzle/
  eval/
    receipts/                real receipt photos and expected JSON (private repo)
    run.ts                   npm run eval:extraction
    grouping.ts              npm run eval:grouping -- <database>: leave-one-out for the group finder, no model call (T62)
    results/                 one JSON per run, committed
  test/
    server/
    client/
    fixtures/
      llm/                   scripted Kimi responses as JSON
      images/                small test images
    helpers/
  Dockerfile, docker-compose.yml, litestream.yml, render.yaml, start.sh
  drizzle.config.ts, vite.config.ts, vitest.config.ts, tsconfig.json, tsconfig.server.json, eslint.config.js
  .env.example, package.json, README.md
```

Rules for the layout:

- `src/shared` has no Node or DOM imports.
- `src/server/domain/*` contains pure functions or functions that take a Drizzle `db` handle; it never imports Fastify.
- Only `src/server/llm/OpenAiCompatibleClient.ts` imports the `openai` package.
  Everything else depends on the `LlmClient` interface.

## 6. Domain model

Money is integer øre (ADR-0007).
Dates are `YYYY-MM-DD` strings, timestamps are ISO 8601 UTC strings.

```sql
CREATE TABLE receipts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  status          TEXT NOT NULL CHECK (status IN ('uploaded','pending','processing','done','failed')),
  store_name      TEXT,
  purchased_at    TEXT,
  total_ore       INTEGER,
  currency        TEXT NOT NULL DEFAULT 'NOK',
  warnings_json   TEXT NOT NULL DEFAULT '[]',
  extraction_json TEXT,
  raw_response    TEXT,
  prompt_version  INTEGER,
  model           TEXT,
  error_message   TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  possible_duplicate_of INTEGER REFERENCES receipts(id) ON DELETE SET NULL,
  reviewed_at     TEXT,
  shopping_list_id INTEGER REFERENCES shopping_lists(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX receipts_shopping_list ON receipts (shopping_list_id);

CREATE TABLE receipt_images (
  receipt_id  INTEGER PRIMARY KEY REFERENCES receipts(id) ON DELETE CASCADE,
  mime_type   TEXT NOT NULL,
  bytes       BLOB NOT NULL,
  width       INTEGER NOT NULL,
  height      INTEGER NOT NULL,
  sha256      TEXT NOT NULL UNIQUE
);

CREATE TABLE products (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,
  name_normalized TEXT NOT NULL UNIQUE,
  category        TEXT,
  suppressed      INTEGER NOT NULL DEFAULT 0,
  parent_id       INTEGER REFERENCES products(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX products_parent ON products (parent_id);

CREATE TABLE product_aliases (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  alias_normalized TEXT NOT NULL UNIQUE,
  product_id       INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  source           TEXT NOT NULL CHECK (source IN ('llm','user')),
  created_at       TEXT NOT NULL
);

CREATE TABLE receipt_lines (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_id     INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  line_no        INTEGER NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('item','discount','deposit','other')),
  raw_text       TEXT NOT NULL,
  quantity       REAL NOT NULL DEFAULT 1,
  unit           TEXT CHECK (unit IS NULL OR unit IN ('stk','kg','l')),
  unit_price_ore INTEGER,
  total_ore      INTEGER NOT NULL,
  product_id     INTEGER REFERENCES products(id) ON DELETE SET NULL,
  match_source   TEXT CHECK (match_source IS NULL OR match_source IN ('alias','llm','user')),
  created_at     TEXT NOT NULL
);
CREATE INDEX receipt_lines_receipt ON receipt_lines (receipt_id, line_no);
CREATE INDEX receipt_lines_product ON receipt_lines (product_id);

CREATE TABLE shopping_lists (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  week_start   TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('open','done')),
  created_at   TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE shopping_list_items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id       INTEGER NOT NULL REFERENCES shopping_lists(id) ON DELETE CASCADE,
  product_id    INTEGER REFERENCES products(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  quantity_text TEXT,
  source        TEXT NOT NULL CHECK (source IN ('suggested','manual','ai')),
  reason        TEXT,
  checked       INTEGER NOT NULL DEFAULT 0,
  position      INTEGER NOT NULL,
  category      TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX shopping_list_items_list ON shopping_list_items (list_id, position);

CREATE TABLE shopping_list_dismissals (
  list_id    INTEGER NOT NULL REFERENCES shopping_lists(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (list_id, product_id)
);

CREATE TABLE shopping_list_proposals (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id            INTEGER NOT NULL REFERENCES shopping_lists(id) ON DELETE CASCADE,
  model              TEXT NOT NULL,
  prompt_version     INTEGER NOT NULL,
  items_json         TEXT NOT NULL,
  raw_response       TEXT NOT NULL,
  prompt_tokens      INTEGER NOT NULL,
  completion_tokens  INTEGER NOT NULL,
  duration_ms        INTEGER NOT NULL,
  accepted_json      TEXT,
  created_at         TEXT NOT NULL
);
CREATE INDEX shopping_list_proposals_list ON shopping_list_proposals (list_id);
```

Definitions:

- `normalizeText(s)`: Unicode NFKC, upper-case, every character that is not a Unicode letter or digit (`\p{L}`, `\p{N}`) becomes a space, whitespace collapsed, trimmed.
  Examples: `Tine® Lettmelk 1L` → `TINE LETTMELK 1L`, `Grünerløkka` → `GRÜNERLØKKA`, `Kaffe, filtermalt (250g)` → `KAFFE FILTERMALT 250G`.
  Used for `products.name_normalized` and `product_aliases.alias_normalized`.
- A product is the canonical thing the household buys ("Lettmelk 1 l"); an alias is a receipt text that maps to it ("TINE LETTMELK 1L").
  One alias maps to exactly one product; a product can have many aliases.
- `suppressed = 1` means "never suggest this product"; it still counts in history.
- Only lines with `kind = 'item'` are matched to products and counted in statistics.
  Discounts, deposits ("pant") and other lines are kept for the total check and for display.
- `warnings_json` is a JSON array of codes from the set `TOTAL_MISMATCH`, `MISSING_DATE`, `MISSING_STORE`, `FUTURE_DATE`, `OLD_DATE`, `UNMATCHED_LINES`, `MATCHING_FAILED`, `POSSIBLE_DUPLICATE`.
  `possible_duplicate_of` points at the receipt a `POSSIBLE_DUPLICATE` warning refers to.
  The pointer is the warning: an API response leaves `POSSIBLE_DUPLICATE` out when `possible_duplicate_of` is null, because the column is `ON DELETE SET NULL` and deleting the other receipt — what the household does when the warning is right — would otherwise leave a warning naming nothing.
  `DELETE /api/receipts/:id` also clears the code from the rows that pointed at the deleted receipt, so the stored state matches what is served (T41).
- `other` is for lines that are printed on the receipt but are neither a purchase, a discount nor a deposit and that the model could not leave out; it is excluded from the total check and from statistics.
- `extraction_json` is the validated extraction result, `raw_response` the exact LLM text; both exist for debugging and for growing the eval set.
- At most one shopping list has `status = 'open'` at a time; enforced in code.
- A product dismissed from a list (removed while it had a `product_id`) is never re-added to that same list by a refresh; `shopping_list_dismissals` records it, `(list_id, product_id)`. T34.
- A proposal (`shopping_list_proposals`) is applied only through `POST .../accept`; the model's answer never inserts rows on its own, and `accepted_json` (once set) makes a second accept on the same proposal a `409`. T37.
- `shopping_list_items.category` is set from the AI proposal, otherwise null (T37); a matched product's own category still wins on read, so this is only the display fallback for a proposal-accepted item with no product.
- `receipts.shopping_list_id` links a receipt to the list it was bought for (T39, ADR-0018); several receipts can belong to one list, a receipt to at most one list. Set automatically by `findTripList` (`src/server/domain/tripLink.ts`) when a receipt reaches `done` or a list is completed, and overridable on the receipt page. The outcome (`Trip`, `src/server/domain/trip.ts`) is computed from the list's items and the linked receipts' lines on every read, never stored.
- `products.parent_id` groups a product's variants under it (T40, ADR-0019), depth exactly one: a product with a parent cannot itself be a parent, and a product with children cannot get a parent, both enforced in the route handlers.
  A parent is an ordinary product and may have receipt lines of its own.
  `foldHistories` (`src/server/domain/productGroups.ts`) sums children's purchases into the parent's `ProductHistory` before the suggestion engine, refresh, dismissals or the AI proposal context see it; a receipt, its lines, aliases and `ProductDetail.purchases` always keep the variant.
  A parent's summary stats (`timesBought`, `lastBought`, `medianIntervalDays` on `Product`, in the products list and `topProducts`) are the group's folded total, not the parent's own lines, so the group ranks by its combined habit instead of under its own variants and a habit is not counted twice; a child keeps its own summary stats (T40 review F2).
  Groups are made and changed through `POST`/`DELETE /api/products/:id/parent` and `POST /api/product-groups`; the one automatic step is that matching may put a product it has just created in an existing group (7.5, ADR-0025); merging a parent into another product moves its children there (section 7.6).
- `PRODUCT_CATEGORIES` is the fixed list: `Frukt og grønt`, `Meieri`, `Kjøtt og fisk`, `Brød og bakevarer`, `Tørrvarer`, `Frossen`, `Drikke`, `Snacks`, `Husholdning`, `Hygiene`, `Annet`.
- Migrations run with `foreign_keys` off and `PRAGMA foreign_key_check` after, because drizzle's SQLite table recreates would otherwise cascade-delete child rows.

### Usage log (T59, ADR-0023)

`usage_events` stands alone, with no relation to the domain tables: `id`, `kind` (`feedback`, `search_miss`, `client_error`, `slow`, `api_error`, `action`, `server_error`), `page`, `detail`, `duration_ms` (only `slow`), `created_at`.
`page` is a route pattern; for `server_error` it is the API route, or `unknown` when none matched.
`detail` is at most 500 characters, feedback 1000.
Rows older than 180 days are deleted at startup, except `feedback`.

## 7. Extraction pipeline

### 7.1 Upload

1. The client converts the chosen photo with `downscaleImage`: draw to a canvas with the **short** edge capped at 1600 px (never the long edge, never enlarging), export JPEG quality 0.85.
   This also converts HEIC from iPhones to JPEG, because the browser decodes it.
   If the target size would exceed 16 777 216 px (WebKit's canvas area limit on iOS), the file is uploaded unscaled instead of drawing to canvas; `normaliseImage` on the server does the resize either way.
2. `POST /api/receipts` (multipart field `image`) accepts `image/jpeg`, `image/png`, `image/webp`, at most `MAX_UPLOAD_BYTES`.
3. The server runs `normaliseImage`: `sharp` reads metadata, rejects unknown formats with `400 VALIDATION_ERROR`, applies EXIF rotation, resizes so the **short** edge is at most 1600 px (there is no long-edge cap, and it never enlarges), encodes JPEG quality 85, and computes `sha256` of the result.
   A tall receipt strip therefore stays wide enough that the printed digits are legible, at the cost of a taller stored image; see the T28 amendment to ADR-0005 for why the long-edge cap was replaced (a 149×2000 px receipt was unreadable).
4. If a `receipt_images.sha256` already exists, reply `409 CONFLICT` with `details: { existingReceiptId }`.
5. Insert `receipts` (`status = 'uploaded'`) and `receipt_images` in one transaction, reply `201 { id }`; nothing is enqueued.
6. At extraction time (7.3), `segmentImage` (`src/server/lib/images.ts`) cuts a stored image taller than 2000 px into consecutive vertical segments of at most 2000 px, each overlapping the previous one by 120 px, top to bottom; a shorter image is a single segment. The stored bytes themselves are never modified — only the request built from them. Every segment is sent as its own `image_url` part, in order, in the one extraction request (T28).

### 7.2 Job runner (ADR-0006)

- In-memory FIFO queue, concurrency 1, in the same process.
- `processReceipt(id)`: set `status = 'processing'`, `attempts += 1`; run extraction; run matching; set `status = 'done'`.
  Saving the extraction first deletes any lines left by an earlier attempt, in the same transaction as the insert, so a job that is retried after a crash replaces its data instead of duplicating it.
  Any thrown error sets `status = 'failed'`, stores a short Norwegian `error_message`, and logs the full error with `receiptId`.
- On startup, `requeueUnfinished()` enqueues every receipt with status `pending` or `processing`, so a crash mid-job is retried after restart; `uploaded` receipts wait for the user.
- `POST /api/receipts/:id/scan` sets `pending` and enqueues; allowed when `uploaded`, `failed` or `done` (a `done` one only with a stored image, and never an imported one, ADR-0026), else `409`.
- Scanning a `done` receipt reads it again with the current prompt and model (T57). `extraction_json` is first written when a reading finishes, so a receipt that has it is a re-read, and a retry of an interrupted first reading is not:
  - The lines are replaced by the new reading, hand-edited quantities, prices and kinds included; a product chosen by hand comes back through its `source = 'user'` alias when the line text is unchanged. `reviewed_at` is cleared.
  - `store_name`, `purchased_at` and `total_ore` are kept where they differ from the previous reading in `extraction_json`, which means the household changed them; the store name and date are also kept when the new reading finds none (`domain/reread.ts`).
  - The automatic shopping list link is not run again, so a manual unlink stays.
  - A failed re-read leaves the receipt `done` with its old lines and fields, still counted in statistics, and sets `error_message`. The receipt is not counted while it is `pending` or `processing`. If matching breaks after the new lines are saved, the receipt is `done` with the new lines and `MATCHING_FAILED`.

### 7.3 Extraction call (ADR-0003, ADR-0015, ADR-0017, ADR-0021)

Request to the extraction provider (`LLM_PROVIDER`); matching (7.5) uses the same provider, since it runs in the same pipeline on the same receipt:

- `model`: the extraction provider's model (`config.kimiModel`, default `kimi-k3.1-pro`, or `config.xaiModel`, default `grok-4.6`).
- `messages`: one `system` message with the prompt from `extractReceipt.prompt.ts`; one `user` message with one `{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,...' } }` content part per image segment (one for a receipt at most 2000 px tall, several for a taller one, T28), in order, followed by a short text instruction.
- `response_format: { type: 'json_object' }`.
- `max_tokens: 6000`, plus 14,000 reasoning headroom for Kimi only, because K3's thinking tokens count against it (ADR-0021). The same headroom is added to the matching and proposal budgets below.
- `reasoning_effort: config.kimiReasoningEffort`, default `low`, sent only when the provider is Kimi; never sent for Grok. K3 models always think and do not support the `thinking` field.
- No `temperature`; the model's fixed default is used.
- Timeout `config.kimiTimeoutMs` (default 120 000) for whichever provider is active; retries `config.llmMaxRetries` (default 0, explicit rather than the OpenAI SDK's own default of 2, ADR-0015).

Assumption to verify before any code depends on it: that `response_format: { type: 'json_object' }` is accepted on the same request as an `image_url` part.
The Moonshot documentation describes the two features separately.
T05 starts with one manual request that checks this.
If the combination is rejected, the fallback is to omit `response_format`, keep the JSON instructions in the prompt, and rely on `parseJsonObject`, which already strips code fences; ADR-0003 records the assumption.

The system prompt must:

- Explain Norwegian receipt conventions: decimal comma, `kr`, "PANT" deposit lines, "RABATT" or negative lines as discounts, weight-priced items printed as `1,135 kg x 24,90`, multi-quantity lines printed as `2 x 21,90`, store name in the header, date often at the bottom.
- Give one complete example output and describe every field.
- Require exactly one JSON object with the keys below and nothing else; arrays only inside the object.
- Require `text` to be the item text as printed, not a cleaned-up name.
- Require that subtotal, total, VAT, payment, change, card and loyalty-programme lines are left out of `lines`; the receipt total goes only in `total`.

Expected output, validated with zod after `JSON.parse`, numbers in NOK with decimals, strings with a decimal comma accepted through a preprocess step:

```json
{
  "storeName": "REMA 1000 Grünerløkka",
  "purchasedAt": "2026-09-03",
  "total": 458.90,
  "lines": [
    { "text": "TINE LETTMELK 1L", "kind": "item", "quantity": 2, "unit": "stk", "unitPrice": 21.90, "totalPrice": 43.80 },
    { "text": "BANAN", "kind": "item", "quantity": 1.135, "unit": "kg", "unitPrice": 24.90, "totalPrice": 28.26 },
    { "text": "PANT", "kind": "deposit", "quantity": 4, "unit": "stk", "unitPrice": 3.00, "totalPrice": 12.00 },
    { "text": "RABATT LETTMELK", "kind": "discount", "quantity": 1, "unit": null, "unitPrice": null, "totalPrice": -5.00 }
  ]
}
```

Constraints after normalisation: `storeName` max 80 chars or null; `purchasedAt` ISO date or null; `total` number or null; `lines` at most 200; `text` 1–120 chars; `kind` one of the four values; `quantity` positive, default 1; `unit` `stk`, `kg`, `l` or null; `unitPrice` number or null; `totalPrice` number.

The schema is lenient on purpose, so one odd value never fails a whole receipt.
A zod `preprocess` step normalises before validation:

- `kind` outside the four values becomes `other`.
- `quantity` missing, non-numeric or not positive becomes `1`.
- `unit` `g` and `hg` convert the quantity to kilograms (`÷ 1000`, `÷ 10`) with unit `kg`; `ml`, `cl` and `dl` convert to litres (`÷ 1000`, `÷ 100`, `÷ 10`) with unit `l`; `stk`, `kg` and `l` are kept; any other value becomes `unit = null` and `quantity = 1`.
- Amounts accept numbers or decimal-comma strings through `parseNok`.

Only a missing or empty `text`, a `totalPrice` that is not a number after preprocessing, or a `lines` value that is not an array fail validation.

Failure handling:

- `finish_reason === 'length'` → error "Kvitteringen var for lang til å leses"; the job fails.
- JSON parse or zod failure → error "Kunne ikke tolke svaret fra lesingen"; the raw text is stored in `raw_response`; the job fails.
- HTTP 429 or 5xx after SDK retries → error "Lesetjenesten er utilgjengelig, prøv igjen senere"; the job fails.

### 7.4 Applying the extraction (`domain/extraction.ts`)

Pure function `applyExtraction(result, scanDate, uploadDate)` returning receipt fields, lines and warnings:

- Convert every NOK amount to øre with `Math.round(x * 100)`.
- `purchasedAt` null → use `scanDate`, add `MISSING_DATE`; later than `scanDate` → keep, add `FUTURE_DATE`; more than 180 days before `uploadDate` → keep, add `OLD_DATE`, since a date that old is usually a misread year.
- `storeName` null → add `MISSING_STORE`.
- `lineSum` is the sum of `totalPrice` over lines with `kind` `item`, `discount` or `deposit`; `other` lines are excluded.
- `total` null → set `total_ore` to `lineSum`, add `TOTAL_MISMATCH`.
- `|lineSum − total| > 100 øre` → add `TOTAL_MISMATCH`.
- No lines with `kind = 'item'` → throw; the job fails with "Fant ingen varelinjer".
- `line_no` is the 1-based index in the returned order.

After `applyExtraction`, the job runs the duplicate check `findPossibleDuplicate(db, receiptId, storeName, purchasedAt, totalOre)`, which needs the database and therefore lives outside the pure function.
It looks for another receipt with `status = 'done'`, the same `purchased_at`, the same `total_ore`, and the same `normalizeText(store_name)` (two `null` stores also count as equal).
A hit sets `possible_duplicate_of` and adds `POSSIBLE_DUPLICATE`.
This catches a receipt photographed twice with two different photos, which the `sha256` check in 7.1 cannot see.
A long receipt split over two photos is not detected; the halves have different totals and stay separate receipts.
`PATCH /api/receipts/:id` re-runs the same check when store, date or total change.

### 7.5 Matching (`domain/matching.ts`, ADR-0004)

1. For every `item` line compute `key = normalizeText(raw_text)` and look up `product_aliases`.
   Hit → set `product_id`, `match_source = 'alias'`.
2. Collect distinct unmatched keys.
   If none, matching is complete.
3. Otherwise the distinct unmatched texts are split into batches of at most 20, one Kimi call per batch with the `matchProducts` prompt: input is that batch's texts and the list of known product names (non-suppressed, ordered by purchase count descending, at most 3 000; the cap only guards the request size and has to stay above the household's catalogue, because a product left out cannot be named by the model and comes back as a duplicate), plus `PRODUCT_CATEGORIES`; `maxTokens` is 150 per text in the batch plus 200.
   Output, validated with zod:

```json
{
  "matches": [
    { "text": "TINE LETTMELK 1L", "existingProduct": "Lettmelk 1 l", "newProductName": "Lettmelk 1 l", "category": "Meieri" },
    { "text": "GROVBRØD 750G", "existingProduct": null, "newProductName": "Grovbrød", "category": "Brød og bakevarer" }
  ]
}
```

4. Apply each match in a transaction.
   The household can correct things while the call is in flight, so the transaction first reads the aliases again: a text that has one by now takes it (`match_source = 'alias'`) and the model's answer for it is ignored.
   Only lines that still have `product_id IS NULL` are written, and a text with none left is skipped.
   For the rest:
   - `existingProduct` non-null and `normalizeText(existingProduct)` equals a product `name_normalized` → link that product.
   - Otherwise `normalizeText(newProductName)` equals an existing product → link it.
   - Otherwise create the product with `name = newProductName.trim()` and the category (must be in `PRODUCT_CATEGORIES`, else `Annet`).
   - Insert the alias `key → product_id` with `source = 'llm'`.
   - Set `match_source = 'llm'` on the lines.
5. Texts the LLM did not return keep `product_id = null`; add `UNMATCHED_LINES`.
6. An answer cut off at the token budget (`finishReason: 'length'`) counts as a failed batch, the same as a call that errors outright: its texts stay unmatched, the other batches' matches are kept, and the receipt still becomes `done` with `MATCHING_FAILED`; `POST /api/receipts/:id/rematch` re-runs steps 1–5 for lines with `product_id IS NULL`, and answers `409` unless the receipt is `done`.

Naming guidance in the prompt: Norwegian, singular, generic but specific enough to be useful on a shopping list ("Lettmelk 1 l", "Banan", "Grovbrød", "Kaffe filtermalt 250 g"), brand only when it distinguishes what to buy.
A parent product (T40, ADR-0019) is an ordinary row among the known product names, so a line whose text is the bare group name ("SKYR MINI") matches the parent directly, with no change to this algorithm.

A product created in step 4 may get the `parent_id` of an existing group from `buildGroupFinder` (`src/server/domain/autoGroup.ts`, ADR-0025), in the same transaction and without a model call.
Existing products are never regrouped and no group is ever created, and a finder that throws is logged and leaves the product ungrouped.

### 7.6 User corrections

- `PATCH /api/receipt-lines/:id` with `{ productId }` or `{ newProductName, category? }` sets `product_id`, `match_source = 'user'`, and upserts the alias `normalizeText(raw_text) → product_id` with `source = 'user'`, replacing any LLM alias.
- `PATCH /api/receipt-lines/:id` with `{ totalOre?, quantity?, unitPriceOre?, kind? }` (T29) corrects what the model got wrong on a line, and `DELETE /api/receipt-lines/:id` removes a line entirely; both recompute `TOTAL_MISMATCH` and `UNMATCHED_LINES` in the same transaction, only when the receipt is `done`.
- A `PATCH` that changes `totalOre` without `unitPriceOre` sets the unit price to `round(totalOre / quantity)` when the quantity is a whole number over 0, otherwise `null` (T60).
- `POST /api/products/:id/merge { intoProductId }` moves all lines, aliases, shopping list items and dismissals from the source to the target, adds the source name as an alias of the target, and deletes the source. The source's variants move to the target, or to the target's parent when the target is itself a variant; a target that was a variant of the source loses its parent.
- `PATCH /api/products/:id` renames (uniqueness on `name_normalized`), sets category, or toggles `suppressed`.

### 7.7 Proposal call (ADR-0016, ADR-0017)

Request to the proposal provider (`LLM_PROVIDER_PROPOSE`, default `LLM_PROVIDER`), text only, no image:

- `model`: the proposal provider's model; equals the extraction provider's model unless `LLM_PROVIDER_PROPOSE` is set to a different provider.
- `messages`: one `system` message with the prompt from `proposeList.prompt.ts`; one `user` message with the serialised context from `buildProposalContext` (`src/server/domain/proposalContext.ts`) as JSON text.
- `response_format: { type: 'json_object' }`.
- `max_tokens: 4000`.
- Same timeout and retry configuration as extraction and matching; `reasoning_effort` and the headroom sent only for Kimi, as elsewhere.

The context (`buildProposalContext({ histories, list, dismissedProductIds, previousProposals, today })`):

- `today`, the weekday in Norwegian, the ISO week, and `calendarEvents(today)` (`src/shared/calendar.ts`) for the next three weeks.
- `products`: every non-suppressed product with at least one purchase in the last 26 weeks — the recent scope; anything older is not sent at all — as `{ id, name, category, purchases: [...] }`, dates descending, at most the last 12 purchases per product; flags `onList`, `dismissed` (T34 dismissals for this list) and `rejected` (proposed by an earlier proposal on this list and not accepted); `variants` (T40, ADR-0019), the names of a group's children, omitted from the JSON when the product is ungrouped, to spend no tokens on the common case.
- `listItems`: the names on the list now, checked or not, so manual items without a product are visible too.
- A size guard: a serialised context over 120,000 characters walks a narrowing ladder — the 12-week scope, then 250 products by most recent purchase (ties by id), then 6, 3 and 1 purchases per product, then 150 and 75 products — and stops at the first rung that brings it under, logging one `info` line with the rung, the guard and the serialised length before and after. If no rung brings it under, the context is sent anyway, because a proposal that costs more is better than no proposal, and that is the only case that logs a `warn`. The 120,000 is provisional: it is roughly 30k prompt tokens at four characters per token, a prose ratio applied to JSON full of date strings, so the real figure may be nearer 55k; the logged length and the call's own `promptTokens` settle it on the first real proposal (T45, issue #15).

The prompt asks for 5 to 15 additions for one weekly trip covering the coming seven days (the same frame as T36), weighing the last 8 weeks most, varying dinner items against the last 2 weeks of dinner-bearing purchases, and using the date and calendar events for seasonal and calendar-driven goods; season itself (grilling, strawberries, fårikål, lutefisk and the like) is left to the model's own knowledge of the date, not enumerated in the prompt.
It must never propose something `onList`, `dismissed`, `rejected`, or bought today or yesterday (the same rule as the engine's step 3, T36).
`PROPOSE_PROMPT_VERSION` is 2 as of T40 (ADR-0019), which adds one rule: a product may list variants, and proposing a variant of a product that is on the list, dismissed, rejected or recently bought is not variation and must not be proposed — the model should name the product, not the variant, and the household chooses in the shop.

Expected output, one JSON object:

```json
{
  "items": [
    { "productId": 42, "name": "Lettmelk 1 l", "category": "Meieri", "quantityText": "2 stk", "reason": "Ikke kjøpt på 9 dager, kjøpes normalt hver uke", "kind": "vane" },
    { "productId": null, "name": "Appelsin", "category": "Frukt og grønt", "quantityText": "1 kg", "reason": "Sesongvare i september", "kind": "sesong" },
    { "productId": null, "name": "Godteri", "category": "Snacks", "quantityText": "1 pose", "reason": "Halloween 31. oktober", "kind": "merkedag" }
  ]
}
```

`runProposal(llm, context)` (`src/server/llm/proposeList.ts`) parses this with zod, then: a `productId` that resolves to a child whose parent is `onList`, `dismissed` or `rejected` is filtered like the parent would be; a `productId` that resolves to a child otherwise is rewritten to the parent's id, so the list always gets the group (T40); drops an item whose `productId` is not in the context or whose `category` is not in `PRODUCT_CATEGORIES` (one `warn` log naming the count, never the text), de-duplicates by normalised name, filters out anything `onList`, `dismissed`, `rejected` or bought today or yesterday (the same rule as the engine's step 3, T36) as a defence against the model ignoring the prompt's own rule, and returns at most 15 items.
Suppressed products are not in the context, so the model can return one as a new item; anything whose normalised name is a suppressed product's, or a variant's in a suppressed group, is dropped too.
`OpenAiCompatibleClient`'s `stageFor` maps the `propose` purpose to a new `ExtractionStage` value, `'proposal'`; a failure surfaces as an `AppError` with the Norwegian message "Kunne ikke lage forslag, prøv igjen".

### 7.8 Import (`routes/receiptImport.ts`, `domain/importReceipt.ts`, ADR-0026)

`POST /api/receipts/import` takes one receipt that is already data, from a script outside the repository.

```ts
{ source: string,        // slug, at most 40 characters
  ref: string,           // the source's id for the purchase
  storeName: string, purchasedAt: 'YYYY-MM-DD', total: number,
  lines: { text: string, kind: 'item'|'discount'|'deposit'|'other', quantity: number,
           unit: 'stk'|'kg'|null, unitPrice: number|null, totalPrice: number }[],  // at most 200, one item at least
  imageBase64?: string } // JPEG (or PNG, WebP), normalised as an upload is (7.1)
```

Amounts are kroner with at most two decimals, as in the extraction result.
The lines must add up to `total` within 1 øre, and `purchasedAt` may not be after `todayInOslo()`.

- The receipt is stored `done` with `reviewed_at` set, `model = 'import-<source>'`, `raw_response = {"kilde":"<source>","ref":"<ref>"}` and the request as `extraction_json`. Which purchases count as already imported is in ADR-0026.
- `TOTAL_MISMATCH` counts every line kind of an imported receipt, and `OLD_DATE` is never set, both on import and when the receipt is edited later; the other rules of 7.4 apply unchanged.
- Matching (7.5) runs before the answer is sent; a failure leaves `MATCHING_FAILED`.
- The shopping list is linked with `findTripList`, among the lists completed around the purchase date rather than around today.
- A receipt without an image has `hasImage: false`: the receipt page shows no picture.
- A receipt whose `model` starts with `import-` has `imported: true`: scanning answers `409` and the page has no `Les på nytt`.

## 8. Suggestion engine (`domain/suggestions.ts`, ADR-0008)

Pure function `computeSuggestions(histories, today)`.

Input per product: `{ productId, name, category, suppressed, purchases: { date, quantity, unit }[] }` where purchases are aggregated per receipt date and unit (quantities summed, a missing unit counting as `stk`, so kg and stk are never added together) from `receipt_lines` with `kind = 'item'` joined to receipts with `status = 'done'`.
`loadProductHistories` (`src/server/domain/productStats.ts`) folds a variant's purchases into its parent's history before this function ever sees it (T40, ADR-0019), so a grouped product is one row here like any other, named after the parent and carrying the group's combined purchases; this function is unchanged and unaware of grouping.

The list is the household's basic shopping list, so it holds staples, ranked by how much of a staple each one is (T50).

Before the products are evaluated, once for the whole input:

- `historyWeeks` = the number of ISO weeks from the week of the earliest purchase in `histories` to the week of `today`, both included.
- `requiredWeeks = min(6, max(2, ceil(historyWeeks / 6)))`: 2 up to 12 weeks of history, then one more per 6 weeks, and 6 from 31 weeks on.

Algorithm, evaluated per product:

1. Skip if `suppressed`.
2. `weeks` = distinct `isoWeekKey(date)` over the purchase dates, ascending.
   `stapleWeeks` = the number of distinct `isoWeekKey(date)` among dates within the last 182 days (26 weeks); skip if `stapleWeeks < requiredWeeks`.
3. `daysSinceLast = diffDays(lastPurchaseDate, today)`; skip if `daysSinceLast <= 1` (bought today or yesterday).
4. `medianGap = 7 × median(gaps in whole weeks between consecutive purchase weeks)`, so the smallest possible gap is 7 days.
5. Skip if `daysSinceLast > max(21, 2.5 × medianGap)` (lapsed product).
6. `dueIn = medianGap − daysSinceLast`; `dueRule = dueIn < 7` — due strictly before the next weekly trip (T36: the list is a week's shopping, ADR-0008 amendment).
7. `weeksBought` = number of distinct `isoWeekKey(date)` among dates within the last 84 days; `freqRule = weeksBought / 12 >= 0.5`.
8. Skip unless `dueRule || freqRule`.
9. `score = stapleWeeks`.
10. `reason` = when `dueRule`: `Kjøpes ca. hver {medianGap}. dag, sist for {daysSinceLast} dager siden`; otherwise `Kjøpt {weeksBought} av de siste 12 ukene`.
11. `quantityText`: take only the purchases in the most recently used unit, group them by `isoWeekKey(date)`, sum the quantities within each purchase week, take the median over those weekly sums (T36) — two purchases in the same week count as one week's worth; unit `kg` → one decimal plus ` kg`; otherwise `max(1, round(median))` plus ` stk`.

Output sorted by `score` descending, then `name` (`nb`), and cut at 40.
Each suggestion is `{ productId, name, category, reason, quantityText, score }`; `score` is the number of purchase weeks in the last 26 weeks, which `GET /api/suggestions` exposes and no client computes with.

Worked example with `today = 2026-09-04` and the earliest purchase on 06-01 → `historyWeeks 14`, `requiredWeeks 3`.
Milk bought 08-07, 08-14, 08-21, 08-28 → `stapleWeeks 4`, `medianGap 7`, `daysSinceLast 7`, `dueIn 0` → suggested with score 4.
Bananas bought 08-19, 08-26, 09-02 → `medianGap 7`, `daysSinceLast 2`, `dueIn 5 < 7` → suggested with score 3.
Coffee bought 07-03, 07-24, 08-14 → `medianGap 21`, `daysSinceLast 21`, `dueIn 0` → suggested with score 3.
The order is milk, bananas, coffee.
Flour bought 06-01, 06-15, 06-29 → `daysSinceLast 67 > max(21, 35)` → skipped as lapsed.
Chips bought 08-21, 08-28 → `stapleWeeks 2 < 3` → skipped.
Eggs bought 08-20, 08-27, 09-03 → `daysSinceLast 1` → skipped, bought yesterday.
A household whose whole history is milk bought 08-17 (2), 08-20 (2), 08-24 (2) and 08-27 (2) → `requiredWeeks 2`, purchase weeks 34 and 35 with weekly sums 4 and 4, `daysSinceLast 8` → suggested with `quantityText 4 stk`.

This engine fills every new list and stays the deterministic baseline; it cannot know season, calendar events or variation, which is what `Foreslå med AI` (section 7.7, ADR-0016) adds on top, explicitly and only when the user asks for it.

The routes pass the histories through `dropFuturePurchases` first: a purchase dated after `today` is a misread receipt and does not count as the last time something was bought.

### Price changes (`domain/priceChanges.ts`, T61)

`GET /api/stats/price-changes` returns `200 { productId, name, unit, chain, beforeOre, nowOre, percent, extraPerYearOre, beforePurchases, nowPurchases }[]`, at most 10, sorted by `extraPerYearOre` and then name.
It reads `item` lines with a positive `unit_price_ore` on `done` receipts, not future-dated, per product (the variant, never the group) and unit, a missing unit counting as `stk`.

1. Only lines with the same package size as the latest one are kept, as stated in the receipt text (`400g`, `250GR`, `1,5 ltr`, `4x125 g`, `125GX4`, `12pk`), a pack count belonging to the size; lines by `kg` or `l` have none.
2. At least 6 purchase dates, the last within 90 days.
3. Both prices come from one chain, the first word of the normalised store name, or for Coop the banner too (`Coop Extra`, `Mega`, `Obs`, `Prix`, `Marked`): of the chains whose last 3 dates within 365 days all come after their first 3, the one with the most dates.
4. `beforeOre` is the median of the first 3 dates and `nowOre` of the last 3; a date with several lines counts as their median.
5. No rise is reported when one of the first 3 dates already had `nowOre`, which is a price moving back and forth.
6. Shown when `nowOre`, and also the price on the latest date, is at least 10 % and at least 200 øre above `beforeOre`.

`extraPerYearOre` is the rise times the units bought, in any store, in the last 365 days.
`beforePurchases` and `nowPurchases` are the lines the two medians come from, `{ receiptId, date, priceOre }` oldest first, a receipt once per price.
The prices are shelf prices: a `discount` line is not linked to the item it lowers.

On `/receipts` the rows are the section `Dette har blitt dyrere`, first in `Statistikk og historikk`, fetched only when that is opened. `Se mer` on a row lists those purchases with a link to each receipt (T67).

## 9. API contract

All endpoints under `/api`, JSON, camelCase.
Auth cookie required except `POST /api/auth/login` and `GET /api/health` (ADR-0009).
Error body is `{ error: { code, message, details?, requestId } }` with codes `VALIDATION_ERROR`, `UNAUTHORIZED`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`, `PAYLOAD_TOO_LARGE`, `INTERNAL` (ADR-0012).

### Shapes

```ts
type ReceiptStatus = 'uploaded' | 'pending' | 'processing' | 'done' | 'failed';

type ReceiptSummary = {
  id: number; status: ReceiptStatus; storeName: string | null; purchasedAt: string | null;
  totalOre: number | null; lineCount: number; warnings: string[]; errorMessage: string | null;
  possibleDuplicateOf: number | null; reviewedAt: string | null; createdAt: string;
  updatedAt: string; shoppingListId: number | null;
};

type ReceiptLine = {
  id: number; lineNo: number; kind: 'item' | 'discount' | 'deposit' | 'other'; rawText: string;
  quantity: number; unit: 'stk' | 'kg' | 'l' | null; unitPriceOre: number | null; totalOre: number;
  product: { id: number; name: string; category: string | null } | null;
  matchSource: 'alias' | 'llm' | 'user' | null;
};

type ReceiptDetail = ReceiptSummary & {
  lines: ReceiptLine[]; imageUrl: string; hasImage: boolean; imported: boolean; shoppingList: { id: number; weekStart: string } | null;
};

type Product = {
  id: number; name: string; category: string | null; suppressed: boolean;
  // For a parent (variantCount > 0), these three are the group's folded stats, not the parent's
  // own lines; a child (parentId set) reports its own, same as an ungrouped product (T40 review F2).
  timesBought: number; lastBought: string | null; medianIntervalDays: number | null;
  parentId: number | null; variantCount: number;
};

type ProductDetail = Product & {
  aliases: { id: number; alias: string; source: 'llm' | 'user' }[];
  purchases: { receiptId: number; date: string; storeName: string | null; quantity: number; unit: string | null; totalOre: number }[];
  parent: { id: number; name: string } | null;
  variants: { id: number; name: string; timesBought: number; lastBought: string | null }[];
  groupStats: { timesBought: number; lastBought: string | null; medianIntervalDays: number | null } | null;
};

type GroupCandidate = { suggestedName: string; productIds: number[] };

type Suggestion = { productId: number; name: string; category: string | null; reason: string; quantityText: string; score: number };

type Trip = {
  planned: { itemId: number; name: string; quantityText: string | null;
             source: 'suggested' | 'manual' | 'ai'; checked: boolean;
             status: 'bought' | 'notBought' }[];
  unplanned: { productId: number | null; name: string; quantity: number; unit: string | null }[];
  counts: { planned: number; bought: number; notBought: number; unplanned: number };
  receiptIds: number[];
};

type ShoppingList = {
  id: number; weekStart: string; status: 'open' | 'done'; createdAt: string; completedAt: string | null;
  items: { id: number; productId: number | null; name: string; quantityText: string | null;
           source: 'suggested' | 'manual' | 'ai'; reason: string | null; checked: boolean; position: number;
           category: string | null }[];
  receipts: ReceiptSummary[]; trip: Trip | null;
};

type ShoppingListProposal = {
  id: number; createdAt: string; model: string;
  items: { index: number; productId: number | null; name: string; category: string | null;
           quantityText: string | null; reason: string; kind: 'sesong' | 'merkedag' | 'variasjon' | 'vane' }[];
};
```

### Endpoints

| Method and path | Body | Response | Notes |
| --- | --- | --- | --- |
| `GET /api/health` | — | `200 { status: 'ok', version, queueLength, replication: 'on' \| 'off', priceCheck: 'on' \| 'off', model, proposalModel }` | No auth. Never calls the LLM. `replication` reflects whether `LITESTREAM_BUCKET` is configured, not actual replication lag (ADR-0011). `model` is the extraction/matching provider's model name, `proposalModel` the proposal provider's (equal unless `LLM_PROVIDER_PROPOSE` is set), so an operator can see both without reading logs (ADR-0015, ADR-0017). |
| `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` | as in ADR-0009 | | Cookie `kvitteringer_auth`. |
| `POST /api/receipts` | multipart `image` | `201 { id }` | `400` bad image, `413 PAYLOAD_TOO_LARGE`, `409` duplicate with `details.existingReceiptId`. |
| `POST /api/receipts/import` | JSON, section 7.8 | `201 { id }`, or `200 { status: 'exists', id }` | `400` invalid, `413 PAYLOAD_TOO_LARGE` image over `MAX_UPLOAD_BYTES`, `409` image already on another receipt with `details.existingReceiptId`. |
| `GET /api/receipts?limit=50&offset=0` | — | `200 ReceiptSummary[]` | Ordered by the receipt's own date, newest first: `purchased_at`, falling back to the upload date while the receipt has none, with `id` breaking ties. Offset pagination, because the id no longer says where the next page starts. |
| `GET /api/receipts/:id` | — | `200 ReceiptDetail` | Client polls this every 2 s while `pending` or `processing`. |
| `GET /api/receipts/:id/image` | — | `200 image/jpeg` | `Cache-Control: private, max-age=86400`. |
| `PATCH /api/receipts/:id` | `{ storeName?, purchasedAt?, totalOre?, reviewed?, shoppingListId? }` | `200 ReceiptDetail` | `reviewed: true` sets `reviewedAt`. Recomputes `TOTAL_MISMATCH` and `POSSIBLE_DUPLICATE`; when `storeName` is patched, `MISSING_STORE` is set only if it is null; when `purchasedAt` is patched, `MISSING_DATE` is removed, `FUTURE_DATE` is set only if the date is after `todayInOslo()`, and `OLD_DATE` only if it is more than 180 days before the upload date. Only when `done`. `shoppingListId` links or unlinks the receipt by hand (`null` unlinks); `404 Handlelisten finnes ikke` for an unknown list id (T39). |
| `POST /api/receipts/:id/scan` | — | `202 ReceiptSummary` | Only when `uploaded`, `failed` or `done` (a re-read, section 7.2), else `409`; also `409` for a `done` receipt with no stored image and for an imported receipt. |
| `POST /api/receipts/:id/rematch` | — | `200 ReceiptDetail` | Runs matching for unmatched lines synchronously; may call Kimi. Only when `done`, else `409`. |
| `DELETE /api/receipts/:id` | — | `204` | Cascades lines and image. Removes `POSSIBLE_DUPLICATE` from the `warnings_json` of every receipt pointing at this one, in the same transaction and before the delete, since `ON DELETE SET NULL` would otherwise make those rows unfindable (T41). |
| `PATCH /api/receipt-lines/:id` | `{ productId }`, `{ newProductName, category? }` or `{ totalOre?, quantity?, unitPriceOre?, kind? }` (at least one field) | `200 ReceiptLine` | The product bodies upsert a user alias and remove `UNMATCHED_LINES` from the receipt when no item line has `product_id IS NULL`; `MATCHING_FAILED` is left alone. The fields body recomputes both `TOTAL_MISMATCH` and `UNMATCHED_LINES` the same way, leaves every other warning alone, and is only accepted when the receipt is `done` (else `409`); `totalOre` must be at most 0 for a `discount` and at least 0 otherwise, checked against the resulting kind; changing `kind` away from `item` clears `product_id` and `match_source`, changing it to `item` leaves `product_id` null. |
| `DELETE /api/receipt-lines/:id` | — | `204` | Only when the receipt is `done`, else `409`. `line_no` of the remaining lines is left as is. Recomputes `TOTAL_MISMATCH` and `UNMATCHED_LINES` the same way the fields `PATCH` does. |
| `GET /api/products?q=&includeSuppressed=` | — | `200 Product[]` | `q` filters on `name_normalized` contains `normalizeText(q)`. Ordered by `lastBought` desc, a product never bought last, ties by name; a child sorts directly after its parent when both are in the result (T40). |
| `GET /api/products/:id` | — | `200 ProductDetail` | `parent`/`variants`/`groupStats` T40; `groupStats` is `null` unless the product is a parent. Unlike the products list and `topProducts`, `ProductDetail`'s own top-level `timesBought`/`lastBought`/`medianIntervalDays` stay the product's own lines even for a parent — `groupStats` carries the folded total instead, so a parent's page can show both (T40 review F2). |
| `POST /api/products` | `{ name, category? }` | `201 Product` | `409` on duplicate normalized name. |
| `PATCH /api/products/:id` | `{ name?, category?, suppressed? }` | `200 Product` | |
| `POST /api/products/:id/merge` | `{ intoProductId }` | `200 Product` | Returns the target. `400` when ids are equal. Variants, shopping list items and dismissals follow to the target (section 7.6). |
| `DELETE /api/product-aliases/:id` | — | `204` | Lines keep their product; only future matching changes. |
| `POST /api/products/:id/parent` | `{ parentId }` | `200 Product` | Attaches; returns the child. `400` when `parentId === id`; `404` when either product is missing; `409 Produktet er allerede en varegruppe` when the product itself has children; `409 Varegruppen kan ikke ligge i en annen gruppe` when the target already has a parent — depth stays exactly one. T40. |
| `DELETE /api/products/:id/parent` | — | `204` | Detaches. `404` when the product has no parent. T40. |
| `POST /api/product-groups` | `{ name, category?, memberIds: number[] }` | `201 ProductDetail` | Creates the parent product (`category` defaults to the first member's) and attaches every member in one transaction, with the same depth checks as `POST .../parent`. `409` on a duplicate normalised name. T40. |
| `GET /api/products/group-candidates` | — | `200 GroupCandidate[]` | `findGroupCandidates` over every product: unsuppressed, without a parent and without children, grouped by category and the first two tokens of the normalised name; at least two members; capped at 10, sorted by member count then name. T40. |
| `GET /api/suggestions` | — | `200 Suggestion[]` | Computed on demand; no caching. |
| `GET /api/shopping-lists/current` | — | `200 ShoppingList` | `404` when no open list. |
| `GET /api/shopping-lists/:id` | — | `200 ShoppingList` | `404` when missing. `trip` is `null` while the list is `open` or has no linked receipt; `receipts` is the linked receipts, newest first. T39. |
| `POST /api/shopping-lists` | — | `201 ShoppingList` or `200` existing open list | Populated from suggestions. `weekStart = mondayOf(today)`. |
| `POST /api/shopping-lists/:id/items` | `{ name, productId?, quantityText? }` | `201 item` | `source = 'manual'`, appended last. `category` is the product's when `productId` is set, else the item's own stored `category` (null for a manual add). T32, T37. |
| `PATCH /api/shopping-list-items/:id` | `{ checked?, name?, quantityText?, position? }` | `200 item` | `category` is unaffected: editing never changes `productId` or the item's own `category`. T32. |
| `DELETE /api/shopping-list-items/:id` | — | `204` | |
| `POST /api/shopping-lists/:id/complete` | — | `200 ShoppingList` | Sets `done` and `completedAt`, then links every unlinked `done` receipt whose `purchasedAt` equals the completion day (Oslo) — no one-day tolerance here, unlike the processor's own linking (T39). The response's `receipts`/`trip` reflect anything linked by this call. |
| `POST /api/shopping-lists/:id/refresh` | — | `200 ShoppingList` | Only when `open`, else `409 Listen er ikke åpen`; `404` when missing. Adds every suggestion whose product is on neither the list's items nor its dismissals, `source = 'suggested'`, `position` after the current maximum; existing items are untouched. T34. |
| `POST /api/shopping-lists/:id/reopen` | — | `200 ShoppingList` | Only when `done`, `completedAt` falls on today's date in Europe/Oslo (`todayInOslo`), and no list is `open`; sets `open` and clears `completedAt`. `409 Listen kan ikke gjenåpnes` otherwise. T31. Any receipt linked before reopening stays linked, but `trip` reads `null` again while the list is `open` (T39). |
| `DELETE /api/shopping-lists/:id` | — | `204` | Only when `open`; items cascade. `409 En fullført liste kan ikke slettes` when `done`. History is never deleted. T31. |
| `GET /api/shopping-lists?limit=20` | — | `200 ShoppingListSummary[]` | History, `weekStart` descending, `id` descending tiebreak. `ShoppingListSummary` is `ShoppingList` without `items` or `receipts`, plus `itemCount` (the same relationship `ReceiptSummary` has to `ReceiptDetail`) and `tripCounts: { planned, bought, notBought, unplanned } \| null` (`null` on the same terms as `trip`). Phase 2 (T23); `tripCounts` T39. |
| `POST /api/shopping-lists/:id/proposals` | — | `201 ShoppingListProposal` | Only when `open`, else `409 Listen er ikke åpen`; `404` when missing. Builds the context, calls the LLM, stores the row (filtered items, raw response, tokens, duration); logs one `info` line with usage. Synchronous, like `rematch`; may take 20–60 s. T37. |
| `POST /api/shopping-lists/:id/proposals/:proposalId/accept` | `{ indexes: number[] }` | `200 ShoppingList` | Inserts the chosen items, `source = 'ai'`, `category` from the proposal item on every insert (a product's own still wins on read); records `accepted_json`, possibly empty. `409` when the proposal already has `accepted_json` or the list is not `open`; `404` when the proposal does not belong to the list; an index whose product is meanwhile on the list is skipped. T37. |
| `GET /api/shopping-lists/:id/prices` | — | `200 PriceCheck` | What the unchecked items cost per store: `{ itemCount, comparableCount, incomplete, stores: { store, comparableOre, totalOre, itemCount }[], items: { itemId, name, quantity, match: { name, approximate, byWeight, prices: { Oda, Meny, Spar, Joker } } \| null }[] }`, amounts in øre, `stores` cheapest comparable sum first. May take up to 45 s. `404` when `PRICE_API_URL` is unset or the list is missing; `502` when the price service cannot be used. T55, ADR-0022. |
| `GET /api/stats/summary?months=6` | — | `200 { months: { month, totalOre, receipts }[], topProducts: Product[], aiProposals: { proposals, proposedItems, acceptedItems, boughtItems }, trips: { completedLists, listsWithReceipt, plannedItems, boughtItems, unplannedItems } }` | `months` is the `months` most recent calendar months ending with today, oldest first, every month present even at zero; a `done` receipt with no `purchasedAt` is excluded from every month. `topProducts` is the all-time top 10 by `timesBought` (not scoped to `months`, same fields as `GET /api/products`), suppressed included. `aiProposals` is all-time counts over `shopping_list_proposals`, the acceptance-rate inputs (ADR-0016); `boughtItems` is the subset of accepted items whose list item is `bought` in its list's trip (T39). `trips` is over every `done` list, all-time: `listsWithReceipt` of `completedLists` has at least one linked receipt, `plannedItems`/`boughtItems`/`unplannedItems` sum each trip's counts (T39). Phase 2 (T23); `aiProposals` T37; `boughtItems`, `trips` T39. |

### Usage events (T59, ADR-0023)

Both need the cookie.

- `POST /api/usage-events` takes `{ events: { kind, page, detail, durationMs? }[] }`, 1 to 50 of them, and answers `204`. `server_error` is not accepted, an `action` detail must be one of `ACTION_SLUGS` (`src/shared/usage.ts`), and ids and query strings are removed from `page`. One invalid event rejects the batch. `created_at` is the server's clock.
- `GET /api/usage-events/summary?days=30` (1 to 365) answers `{ days, feedback: { text, page, createdAt }[], searchMisses, clientErrors, apiErrors, serverErrors: { page, detail, count, lastAt }[], slow: { page, detail, count, lastAt, maxMs, medianMs }[], actions: { action, count }[] }`. Feedback is newest first, groups are most frequent first, and `actions` includes those with count 0.

The error handler also stores a `server_error` for every 5xx, with method, route pattern and error name and message. A failed write is logged and changes nothing in the response.

## 10. Frontend

### Routes

| Route | Page | Content |
| --- | --- | --- |
| `/login` | LoginPage | Password field. |
| `/` | ShoppingListPage | Header with the ISO week and progress; a sticky `Legg til vare` field under the header; unchecked items grouped by category in store-walk order, one line per item with name and quantity; the row (checkbox and text) toggles checked, and a pencil button on each item edits name and quantity in place and shows the item's reason (T53); check-off, a visible `Kjøpt (n)` section, add item, remove item (a quiet `×` icon) with a 6 s `Angre` (the delete is sent when the toast expires, so an item removed just before the app is closed stays), `Ferdig handlet` with `Angre` that reopens and a `Se handleturen` link to the detail page, `Oppdater forslag` (adds today's new suggestions without touching the user's own edits, and reports `x varer lagt til` or `Ingen nye forslag`), `Foreslå med AI` (reads `Tenker… (x s)` while pending, since a call may take 20–60 s; the answer renders as a panel above the buttons with every item pre-checked, its reason and a kind chip, `Legg til valgte (n)` and `Avbryt`), `Slett listen` behind a confirmation; when there is no open list, a preview of suggestions, `Lag handleliste`, and `Gjenåpne listen` when the latest list was completed today. Desktop caps at `max-w-2xl` centred. T31, T32, T34, T37, T39. |
| `/shopping-lists/:id` | ShoppingListDetailPage | Read-only. Header `Handleliste uke N` with `Fullført <date>` and the linked receipts as links (`Kiwi, 7. sep, 412 kr`); an `open` list redirects to `/`. When `trip` is not `null`: `Handleturen` in three groups with counts in the headings — `Kjøpt som planlagt (n)`, `Ikke kjøpt (n)`, `Utenom lista (n)`; planned rows show name, quantity and a source chip (`Forslag`, `Manuell`, `AI`), a checked-but-not-bought row shows `Avkrysset` in grey; unplanned rows show name and quantity and link to `/products/:id` when `productId` is set. When `trip` is `null`: `Ingen kvittering er knyttet til denne listen ennå` and how to link one. T39. |
| `/scan` | ScanPage | Heading `Skann`. "Ta bilde" (`<input type="file" accept="image/*" capture="environment">`, one photo) and "Velg fra bilder" (same input without `capture`, `multiple`). Images can also be dropped anywhere on the page: the drop carries the same `File` objects the input gives, so they enter the same queue and there is no second upload path, and a drop containing anything that is not an image uploads only the images and says `Bare bilder kan lastes opp` once. While a file is over the window the page shows a full-screen `Slipp bildene her`, which is in the DOM only while the drag lasts (T42). An image on the clipboard is uploaded by pasting it on the page, through the same queue and with the same rule about non-images; a pasted file with no name shows as `Limt inn bilde`. Pasting works where the browser delivers a clipboard image to the page — desktop browsers, and an iPad with a keyboard; on an iPhone the route is the share sheet, not the clipboard (T44). Every selected file is downscaled and uploaded at once, one after the other in selection order, in a list with per-file state: "Laster opp … 45 %", "Lastet opp", "Allerede skannet" with a link to the existing receipt, or "Feilet: {message}". Below the list, "Skann (1)" or "Skann alle (n)" for every receipt with status `uploaded`; it calls scan for each and navigates to `/receipts/:id` when n is 1, else to `/receipts`. |
| `/receipts` | ReceiptsPage | List grouped under month headings (`desember 2026`) with store, date as `4. sep. · 3 dager siden`, total, status badge when the receipt is not done, and warning count; tap opens the receipt. "Skann" on each `uploaded` row and "Skann alle (n)" above the list. Between the "Skann alle" button and the list, a collapsed `<details>` "Statistikk og historikk" (Phase 2, T23): opened, it fetches `GET /api/stats/summary` and `GET /api/shopping-lists` and shows the last 12 months' totals in whole kroner as a plain bar list, "Mest kjøpt, alle kvitteringer" (all-time top 10 products), the shopping list history (week, item count, status, each row linking to its detail page and showing `12 av 14 kjøpt · 5 utenom` when `tripCounts` is set, T39) and, since T37, `AI-forslag` (proposals, proposed, accepted, bought) and `Handleturer` (completed lists, of which with receipt, share of planned items bought, unplanned items per trip, T39) — `aiProposals` has been in the API since T37 but was not rendered anywhere until this task; closed, neither request fires, so the everyday visit costs nothing extra. |
| `/receipts/:id` | ReceiptPage | While `uploaded`: image thumbnail, "Skann" and "Slett kvittering". While `pending`/`processing`: image thumbnail and `I kø…`/`Leser kvittering…` with the seconds since `updatedAt` (not since the component mounted, T30), ticking, with polling. When `failed`: error, "Prøv igjen" (calls scan) and "Slett kvittering" (T30). When `done`: store, date and total as text, with a quiet `Rediger` that reveals the form (`Lagre`, `Avbryt`), a `Handleliste` select under it (`Ingen` and the eight most recent `done` lists as `Uke 37, fullført 7. sep`, saved through `PATCH`, with a note `Knyttes automatisk når datoene stemmer`; when linked, a `Handleliste uke 37` link instead), warning chips (the `POSSIBLE_DUPLICATE` chip links to the other receipt), the receipt image in a sticky, scrollable panel: toggled with `Vis bilde` on a phone, always beside the lines on desktop, tap opens the full image (T35), lines with product picker per item line; each line's amount and kind can be corrected and a line deleted, warnings recompute; "Ferdig" that sets `reviewed`; `Les på nytt` (only when `hasImage` and not `imported`) behind `window.confirm`, which says that the lines are replaced, and after a failed re-read a message that the old lines are kept (T57). `Slett kvittering` (`uploaded`/`failed`/`done`) is one shared component: `window.confirm`, toast "Kvitteringen er slettet", navigate to `/receipts`. T39: the select. |
| `/products` | ProductsPage | Search field, list ordered by last bought (newest first, never-bought last, ties by name) with times bought, last bought, interval; toggle to show suppressed; a parent additionally shows `n varianter` under its name, and its times-bought line is the group's folded total (T40 review F2); a child is folded under its parent when both are in the result, shown indented by the parent's `n varianter` toggle and always while a search is on (T53), otherwise with a `variant av …` line under its name; a collapsed `Kan være samme vare (n)` block above the list when `GET /api/products/group-candidates` has candidates, each row naming its members and a suggested group name (editable) with `Grupper` to create the group and `Ikke nå` to hide it (remembered per candidate in `localStorage`, no server state). T40. |
| `/products/:id` | ProductPage | Rename, category select, "Ikke foreslå" toggle, merge into another product (confirm text now also says `Er det varianter av samme vare, bruk Varegruppe i stedet.`), aliases with delete, purchase history. A `Varegruppe` section between "Ikke foreslå" and "Alias": ungrouped shows `Legg i gruppe…`, a page-local search-and-pick component (`GroupPicker`, styled like the existing `MergeSearch` on this page rather than reusing `ProductPicker`, which is tied to receipt-line matching) — choosing a parent attaches directly; choosing another ungrouped product opens a `Navn på varegruppen` dialog and calls `POST /api/product-groups`; typing a name with no match offers `Opprett «…»`, creating a new parent with this product as its only member. A variant shows `Variant av «<parent>»` as a link and `Fjern fra gruppen`; a parent shows `Varianter (n)` as links with each variant's own count and last-bought date, and the group's folded `groupStats` line, with no `Legg i gruppe`. T40. |

With a price service configured (ADR-0022), an open list also has `Sjekk pris`.
It reads `Henter priser … (x s)` while pending, then lists the stores cheapest first with the comparable sum, `Billigst` in text and `Gjelder n av m varer`; a store with too few of the items is listed last without that sum.
Goods sold by weight and unmatched items are listed apart, and a collapsed `Vare for vare` has the matched name, `omtrent` when approximate, and each price.

Kiwi is one more store in that list, priced from the household's own receipts (T60, ADR-0024): its row reads `Fra kvitteringene, kjøpt 3. nov. – 28. des.` and each of its prices has the purchase date, with `omtrent` for another variant.
In `PriceCheck` this adds `'Kiwi'` to `stores[].store`, `stores[].bought?: { from, to }` on that row and `items[].receiptPrices?: { store, ore, date, approximate }[]`; all are absent when the receipts have no price.

Bottom navigation: Handleliste (`/`), Skann (`/scan`), Kvitteringer (`/receipts`), Varer (`/products`).

### Behaviour rules

- UI text in Norwegian bokmål; code in English.
- Amounts render with `formatOre`: `43,80 kr`; negative amounts with a leading minus.
- `ProductPicker` is a combobox that searches `/api/products?q=` with 200 ms debounce and offers "Opprett «…»" when there is no exact match.
- A product search popover ranks the exact match first, then prefix matches, then the rest in the server's order, shows at most 20 with a hint, and scrolls. Enter chooses only an exact normalized match; otherwise it creates or adds the typed text, and it changes nothing in a field holding the line's current product (T52).
- `/products` renders 100 products at a time with `Vis flere`; search covers all of them (T52).
- The open shopping list is refetched every 15 s while the page is visible, and the optimistic check-off gives way to the server's state once the save and its refetch are done (T52).
- Receipt polling uses TanStack Query `refetchInterval` of 2 000 ms only while status is `pending` or `processing`, and stops otherwise.
- Checking an item on the shopping list is optimistic; failure reverts and shows a toast.
  Removing an item is deferred the same way: the row hides at once and a 6 s `Angre` toast can bring it back with nothing sent; otherwise the delete goes out when the toast expires, a second removal starts, or the list view unmounts, so an item removed just before the app is closed simply stays on the list (T31).
- Upload shows progress with `XMLHttpRequest` upload events or a simple indeterminate bar; either is acceptable.
- Uploads run one at a time in selection order; a `409` on one file does not stop the others.
- `ReceiptStatusBadge` shows `uploaded` as "Lastet opp".
- Every mutation invalidates the affected queries: receipts, receipt detail, products, suggestions, current list.
- A `401` clears the query cache and navigates to `/login`.
- Layout is mobile-first at 360 px, tap targets at least 44 px, safe-area padding for the bottom bar.
- Every size and colour comes from the tokens in `src/client/styles.css`, and the `subtractive-design` skill in `.claude/skills/` is normative for how a screen looks; this section decides what it contains (ADR-0020).

### Usage log and feedback (T59, ADR-0023)

- `src/client/lib/usage.ts` is started by `main.tsx` only and records only while the logged-in shell is on screen, never on `/login`. It queues at most 100 events in memory and sends them every 10 s, and on `pagehide` or a hidden page, with `keepalive`. It never retries, shows nothing and does not log its own requests.
- `search_miss`: `Legg til vare`, the search on `/products` and `ProductPicker`, for a text of 2 or more characters without hits, once it has stood for 1.5 s or is added before that.
- `client_error`: window errors, unhandled rejections, failed loads and error messages shown to the user. The date and total checks and the failed reading on the receipt page are not recorded.
- `api_error` (network failure or 5xx) and `slow` (over 1 000 ms, except proposals, price check and rematch) come from `fetchJson`, so image uploads are in neither.
- `action`: one delegated click listener records the `data-usage` slug; `Enter` in `Legg til vare` counts as `add-item`.
- `Dette irriterte meg` sits below the content of every logged-in page. Its dialog is anchored to the top of the screen so the keyboard does not cover it; `Send` answers `Takk, notert`, and on failure the text stays with a message.

## 11. Cross-cutting rules

### Configuration

`src/server/config.ts` parses `process.env` with zod and refuses to start when invalid.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | no | `development` | |
| `PORT` | no | `3000` | Dockerfile sets `8080`. |
| `HOST` | no | `0.0.0.0` | |
| `DATABASE_PATH` | no | `./data/receipt-scanner.db` | Dockerfile sets `/data/receipt-scanner.db`. |
| `APP_PASSWORD` | yes | — | Min 8 chars. |
| `SESSION_SECRET` | yes | — | Min 32 chars. |
| `LLM_PROVIDER` | no | `kimi` | `kimi` or `grok`; provider for extraction and matching (ADR-0015). |
| `LLM_PROVIDER_PROPOSE` | no | `LLM_PROVIDER` | `kimi` or `grok`; provider for the AI list proposal only (ADR-0017). |
| `LLM_MAX_RETRIES` | no | `0` | Retries for a failed call, whichever provider is active; explicit rather than the OpenAI SDK's default of 2, which could block the queue for several times the timeout on one bad call. |
| `MOONSHOT_API_KEY` | if `kimi` is selected by `LLM_PROVIDER` or `LLM_PROVIDER_PROPOSE` | — | Kimi API key. |
| `KIMI_MODEL` | no | `kimi-k3.1-pro` | Must support image input and JSON mode. A `kimi-k2*` value is retired and logs a `warn` at start-up (ADR-0021). |
| `KIMI_BASE_URL` | no | `https://api.moonshot.ai/v1` | |
| `KIMI_REASONING_EFFORT` | no | `low` | `low`, `medium`, `high`, `xhigh` or `max` (`kimi-k3.1-pro` takes `low`, `high`, `max`); sent only when the request's provider is Kimi. |
| `KIMI_TIMEOUT_MS` | no | `120000` | Request timeout for whichever provider is active. |
| `XAI_API_KEY` | if `grok` is selected by `LLM_PROVIDER` or `LLM_PROVIDER_PROPOSE` | — | Grok (xAI) API key. |
| `XAI_MODEL` | no | `grok-4.6` | Must support image input and `response_format: json_object` (ADR-0015). |
| `XAI_BASE_URL` | no | `https://api.x.ai/v1` | |
| `MAX_UPLOAD_BYTES` | no | `10485760` | 10 MB. |
| `PRICE_API_URL` | no | — | Base URL of the price service; unset turns the price check off (ADR-0022). |
| `LOG_LEVEL` | no | `info` | |
| `TZ` | no | `Europe/Oslo` | The server computes `today` with this zone. |
| `LITESTREAM_*` | no | — | Used by `start.sh` and `litestream.yml`. |

### Authentication (ADR-0009)

Same scheme as the sibling app: shared password, `timingSafeEqual`, cookie `kvitteringer_auth` = `hex(HMAC-SHA256(SESSION_SECRET, "kvitteringer-v1"))`, `HttpOnly`, `SameSite=Lax`, one year, `Secure` in production, guard on `/api/*` except login and health, login rate limit 5 per minute per IP, and at most 20 failed logins per 10 minutes across all addresses.
The guard decides from the matched route (`request.routeOptions.url`), never from the raw URL alone: the router percent-decodes before matching, so `/%61pi/receipts` is the same route as `/api/receipts`.
Receipt images are served under `/api`, so they are protected.
Fastify is created with `trustProxy: true` in production, so `request.ip`, and therefore the login rate limit, uses the real client address behind the Render proxy instead of the proxy address shared by everyone.
A client can set `X-Forwarded-For` itself, so the per-address limit is a courtesy and the cap across all addresses is what stops password guessing.
The guard runs before routing, so an unauthenticated request to an unknown `/api` path gets `401`, not `404`.

### Logging and errors (ADR-0012)

- pino through Fastify, `console.*` forbidden, redaction of cookie and authorization headers.
- Every LLM call logs one line at `info` with `purpose`, `receiptId`, `model`, `promptVersion`, `promptTokens`, `completionTokens`, `durationMs`, `finishReason`.
  Never log the image or the full prompt at `info`; the raw response is stored in the database instead.
- Job failures log at `error` with `err`, `receiptId`, `attempts`.
- Error bodies follow the one shape; `500` never leaks stack traces.

### Money, dates, time zone (ADR-0007)

- Amounts are integer øre everywhere in the server and the API; the client formats them.
- Dates are civil `YYYY-MM-DD` strings.
  `today` on the server is computed with `Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Oslo' })`, wrapped in `todayInOslo(now?)` in `src/shared/dates.ts`.
- Week keys use ISO weeks with Monday start; `mondayOf(date)` and `isoWeekKey(date)` live in `src/shared/dates.ts` and are unit tested around year boundaries.

### Privacy

Receipt images and extracted text are sent to the extraction provider for processing (ADR-0003, ADR-0015).
`Foreslå med AI` sends the household's purchase history as text to the proposal provider for one call per tap (ADR-0016); no images.
The two calls can go to different providers (ADR-0017): both are still bound by the same acceptance here, no external service beyond whichever provider each purpose is configured to use.
The price check (ADR-0022) sends the names and receipt texts of unchecked list items to the price service, which searches the chains' public APIs with them.
Receipts can contain store location, loyalty card ids and the last digits of a payment card.
This is accepted for a personal household tool; do not scan documents with full card numbers or national ids.
The database, including images, is replicated to the household S3 bucket only.
The usage log (ADR-0023) stays in that database: search texts, error messages and feedback go to no third party.

## 12. Testing strategy (ADR-0014)

| Level | Tool | What |
| --- | --- | --- |
| Pure domain | Vitest | `normalizeText`, `parseNok`, `applyExtraction` (warnings, øre conversion), `computeSuggestions` (every rule with fixtures and the worked example), dates and ISO weeks. |
| LLM parsing | Vitest | `parseExtraction` and `parseMatches` against fixture responses, including malformed JSON, comma decimals, missing fields, truncated output. |
| Matching | Vitest + in-memory DB + `FakeLlmClient` | Alias hit path, LLM path creating products and aliases, user correction overriding an alias, merge, batching (batch sizes, `maxTokens`, a `finishReason: 'length'` batch failing without losing the others). |
| Job runner | Vitest + in-memory DB + `FakeLlmClient` | Status transitions, failure messages, `requeueUnfinished`, scan. |
| API | Vitest + `app.inject()` | Every endpoint, including multipart upload with a fixture image, duplicate detection, auth. |
| Client | Vitest + RTL | `downscaleImage` (mock canvas), `ProductPicker`, `ReceiptPage` states, `ShoppingListPage` suggestions preview, check-off (optimistic, reverts on failure), add item, complete, ScanPage multi-upload, `ReceiptsPage` rendering and pagination, `ProductsPage` search/filter, `ProductPage` rename/suppress/merge/alias delete, `ReceiptsPage`'s stats/history section (closed by default, both hooks disabled until opened). |
| Extraction eval | `npm run eval:extraction`, real Kimi or Grok per `LLM_PROVIDER` | Real receipt photos under `eval/receipts/` with expected JSON; metrics per receipt and aggregate written to `eval/results/`. A receipt that fails to extract is a failed row and the command exits non-zero (T58). Run before merging any prompt, model or provider change. Costs real money; never runs in CI. |

Unit and API tests never call the network; `OpenAiCompatibleClient` is only exercised by the eval script.
Any wrong extraction or wrong match seen in real use is added to the eval set or to the fixtures before it is fixed.

## 13. Build, run, deploy

Scripts are the same as the sibling app plus `npm run eval:extraction` (`tsx eval/run.ts`).
Everything is built and run through Docker; nothing is started on the host.
The five checks that define "done" — `lint`, `typecheck`, `test`, `build`, `format:check` — run in a `checks` stage built from this repository, through `docker compose -f docker-compose.checks.yml run --build --rm checks`, and CI runs the same command (T46).
The stage sits on `build`, so `npm ci` is cached on `package-lock.json`, and the checks run in the container rather than as a build layer, so a run cannot inherit a cached pass from an older source tree.
Adding a path runs vitest on that file alone.
Docker, `start.sh`, `litestream.yml` and `render.yaml` follow ADR-0011 with the database name `receipt-scanner.db`.
`docker-compose.yml` runs the same image at home (T66): the `app` with a healthcheck and a restart policy, and a `backup` service that copies the database to `./backups` daily at 20:00 Europe/Oslo and at start when today has no copy, checks each copy and keeps 30.
The `tunnel` profile adds ngrok in front of the app. Nothing outside the compose project is needed to keep it running.
`sharp` needs its prebuilt binary for `linuxmusl` in the Alpine image; `npm ci` in the final stage handles it, and the Dockerfile must not copy `node_modules` from the build stage across architectures.

`fetcher/` is a separate image and an optional compose service behind the `fetch` profile (ADR-0028).
It drives a browser to the household's store accounts on a weekly schedule and sends what it finds to `POST /api/receipts/import`.
It is no part of the app image or of the Render deploy; its tests are in `test/fetcher/`.

## 14. Non-functional requirements

- Upload to `202` under 3 seconds on mobile data for a 2000 px JPEG.
- Extraction end to end typically 10–40 seconds; the UI must stay responsive and explain what is happening.
- Cost per receipt is a few US cents or less on the models measured (ADR-0021); the price of `kimi-k3.1-pro` was not readable when it became the default.
- Database growth about 20–30 MB per year including images; Litestream handles this comfortably.
- Suggestions compute in under 200 ms for 500 products and 5 000 lines.

## 15. Future work

- Refresh suggestions into an existing open list without recreating it.
- Spend per category, on top of the per-month total T23 adds.
- Compare the shopping list against the next receipt to learn forgotten items.
- Export products and history as CSV.
- Optional integration with the `shopper` app for prices.

## Shopping list without network (T64, ADR-0027)

This replaces "offline scanning and background sync" in section 1 for the shopping list only; scanning still needs network.
A service worker keeps the app shell, and `localStorage` keeps the last seen open list and the check-offs not yet sent.
The build writes `dist/client/sw.js` (`vite.serviceWorker.ts`), and the server has the browser revalidate it and `index.html`.

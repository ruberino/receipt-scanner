# Kvitteringer — implementation tasks

Ordered tasks for implementing `docs/architecture.md` under the decisions in `docs/adr/`.
Each task is sized for one pull request and written so a smaller model can implement it without further design work.

## Rules for the implementer

The rules and the conventions that apply to every task live in `AGENTS.md` at the repository root.
Read it, then `docs/architecture.md` and every ADR, before starting a task.

## Task overview

| Task | Title | Depends on |
| --- | --- | --- |
| T01 | Scaffold the package, tooling, shared helpers | — |
| T02 | Server skeleton: config, app factory, logging, health, errors, static serving | T01 |
| T03 | Database: Drizzle schema for all tables, migrations, test helper | T02 |
| T04 | Auth: login, logout, me, cookie guard, rate limit | T03 |
| T05 | LLM client: interface, Kimi implementation, fake, JSON parsing | T02 |
| T06 | Image normalisation and receipt upload endpoint | T03, T04 |
| T07 | Extraction prompt, output schema and `applyExtraction` | T05 |
| T08 | Job runner: queue, status transitions, crash recovery, retry endpoint | T06, T07 |
| T09 | Product matching: normalisation, aliases, LLM matching, rematch endpoint | T08 |
| T10 | Receipts and receipt-lines API | T09 |
| T11 | Products API: list with statistics, detail, create, update, merge, alias delete | T09 |
| T12 | Suggestion engine and `GET /api/suggestions` | T11 |
| T13 | Shopping lists API | T12 |
| T14 | Client shell: router, query client, API client, login, auth guard | T01 |
| T15 | Scan flow UI: camera input, downscale, upload, progress, polling | T10, T14 |
| T16 | Receipt review UI | T15 |
| T17 | Products UI | T11, T14 |
| T18 | Shopping list UI | T13, T14 |
| T19 | Receipts list UI, PWA manifest, mobile polish | T16, T17, T18 |
| T20 | Extraction eval harness with real receipts | T07, T05 |
| T21 | Docker, Litestream, Render, restore drill, release checklist | T13, T19 |
| T22 | CI pipeline | T01 |
| T23 | Phase 2: spend statistics and shopping list history | T21 |

T14 can be developed in parallel with T02–T13.
T20 needs real receipt photos from the household; ask for them when starting the task.

---

## T01 — Scaffold the package, tooling, shared helpers

Goal: an empty but fully wired repository where `dev`, `lint`, `typecheck`, `test` and `build` all run, plus the shared pure helpers that many later tasks need.

Files: `package.json`, `tsconfig.json`, `tsconfig.server.json`, `vite.config.ts`, `eslint.config.js`, `.prettierrc`, `.gitignore`, `.env.example`, `README.md`, `src/client/index.html`, `src/client/main.tsx`, `src/client/App.tsx`, `src/client/styles.css`, `src/server/index.ts` (placeholder), `src/shared/dates.ts`, `src/shared/money.ts`, `src/shared/categories.ts`, tests under `test/shared/`.

Steps:

1. Initialise git and `package.json` (`private`, `type: module`, Node `>=22`).
2. Dependencies: `react`, `react-dom`, `react-router`, `@tanstack/react-query`, `fastify`, `@fastify/cookie`, `@fastify/static`, `@fastify/rate-limit`, `@fastify/multipart`, `better-sqlite3`, `drizzle-orm`, `zod`, `pino`, `openai`, `sharp`, `dotenv`, `tsx`.
   `tsx` is a regular dependency, not a dev dependency, because the production image installs with `npm ci --omit=dev` and starts the server with `tsx` (ADR-0002, T21).
   Dev: `typescript`, `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `drizzle-kit`, `vitest`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, `jsdom`, `eslint`, `typescript-eslint`, `eslint-plugin-react-hooks`, `prettier`, `concurrently`, `@types/node`, `@types/react`, `@types/react-dom`, `@types/better-sqlite3`.
3. Scripts as in the sibling app plus `"eval:extraction": "tsx eval/run.ts"`.
4. `vite.config.ts` with `root: 'src/client'`, `build.outDir: '../../dist/client'`, `emptyOutDir: true`, React and Tailwind plugins, proxy `/api` to `http://localhost:3000`.
   `vitest.config.ts` at the repository root, separate from the Vite config so tests are not scoped to `src/client`: React plugin, `environment: 'node'` as the default, `include: ['test/**/*.test.{ts,tsx}']`, and a `setupFiles` entry for `@testing-library/jest-dom`.
   Every file under `test/client/` starts with `/** @vitest-environment jsdom */`.
   Do not use `environmentMatchGlobs`; it was removed in Vitest 4.
5. Two tsconfigs as in `architecture.md` section 5; ESLint with `no-console: error` for `src/**`.
6. `src/shared/dates.ts`: `isIsoDate`, `diffDays(a, b)` (b − a in whole days), `addDays`, `mondayOf(date)`, `isoWeekKey(date)` returning `YYYY-Www`, `todayLocalIso()` for the client, and `todayInOslo(now = new Date())` for the server, which returns the civil date in `Europe/Oslo` using `Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Oslo' })`.
7. `src/shared/money.ts`: `parseNok(value: string | number): number` returning øre (accepts `"43,80"`, `"43.80"`, `"1 234,50"`, `43.8`, negative values; throws on anything else), and `formatOre(ore): string` returning `43,80 kr`.
   Implement `formatOre` with `Intl.NumberFormat('nb-NO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })` followed by a non-breaking space (U+00A0) and `kr`; the negative sign produced by that locale is the Unicode minus U+2212, and tests compare against those exact code points.
8. `src/shared/categories.ts`: `PRODUCT_CATEGORIES` as a readonly tuple and `productCategorySchema = z.enum(PRODUCT_CATEGORIES)`.
9. Minimal `App.tsx` rendering "Kvitteringer"; `.env.example` with every variable from `architecture.md` section 11; README with run instructions and doc links; extend the existing `.gitignore` with `node_modules`, `dist`, `data/` and `.env` while keeping the `.semgrep/` entry.

Acceptance criteria:

- All five scripts exit 0; the dev client shows "Kvitteringer".
- `isoWeekKey('2026-01-01')` is `2026-W01`, `isoWeekKey('2027-01-01')` is `2026-W53`, `mondayOf('2026-09-06')` is `2026-08-31`.
- `parseNok('1 234,50')` is `123450`; `parseNok('-5,00')` is `-500`; `parseNok('abc')` throws.
- `formatOre(4380)` is `'43,80 kr'`; `formatOre(-500)` is `'−5,00 kr'`.
- `todayInOslo(new Date('2026-03-29T23:30:00Z'))` is `2026-03-30` and `todayInOslo(new Date('2026-01-15T23:30:00Z'))` is `2026-01-16`, because Oslo is ahead of UTC in both cases.

Tests: every example above plus year-boundary week cases and `diffDays` across a DST change (dates only, so the result must still be whole days).

---

## T02 — Server skeleton: config, app factory, logging, health, errors, static serving

Goal: Fastify server with validated config, `GET /api/health`, the error format, and static serving in production; identical in structure to the sibling app.

Files: `src/server/config.ts`, `src/server/app.ts`, `src/server/index.ts`, `src/server/lib/errors.ts`, `src/server/routes/health.ts`, `test/server/health.test.ts`, `test/server/errors.test.ts`, `test/server/config.test.ts`, `test/helpers/createTestApp.ts`.

Steps:

1. `config.ts`: zod schema for the table in `architecture.md` section 11 including `MOONSHOT_API_KEY`, `KIMI_MODEL`, `KIMI_BASE_URL`, `KIMI_THINKING`, `KIMI_TIMEOUT_MS`, `MAX_UPLOAD_BYTES`; `loadConfig(env)` throws on failure, `index.ts` logs and exits.
2. `errors.ts`: `AppError`, `NotFoundError`, `ConflictError`, `UnauthorizedError`, `PayloadTooLargeError`, `ExtractionError(userMessage, stage)`, and `toErrorResponse`.
3. `app.ts`: `buildApp(options: { config; databasePath?; llmClient? })`; pino with redaction; `trustProxy: config.nodeEnv === 'production'` so `request.ip` is the real client address behind the Render proxy; `x-request-id` header; `setErrorHandler` per ADR-0012; `setNotFoundHandler` (JSON 404 for `/api/*`, `index.html` otherwise in production); `@fastify/static` for `dist/client` in production.
4. `health.ts`: `GET /api/health` returning `{ status: 'ok', version, queueLength: 0 }` (the queue arrives in T08).
5. `index.ts`: `import 'dotenv/config'` as the first line so a local `.env` is loaded in development (Render supplies real environment variables in production and the import is a no-op without a file); then load config, build, listen, `SIGTERM` handling.
   Only `index.ts` loads dotenv; `app.ts` and tests never read `.env`.
6. `createTestApp.ts`: test config with `MOONSHOT_API_KEY=test-key`, an in-memory database by default (used from T03), an optional `databasePath` so a test can build two apps on the same temporary file, and a `FakeLlmClient` placeholder (used from T05).

Acceptance criteria:

- Health returns 200 without auth.
- Unknown `/api/x` returns the documented 404 body; a thrown `Error` returns `500 INTERNAL` without a stack.
- Missing `MOONSHOT_API_KEY` fails config loading with a message naming the variable.

Tests: health, not-found shape, internal error shape and log, config success and failure.

---

## T03 — Database: Drizzle schema for all tables, migrations, test helper

Goal: all seven tables from `architecture.md` section 6 exist through Drizzle with migrations applied at startup.

Files: `src/server/db/schema.ts`, `src/server/db/client.ts`, `src/server/db/migrate.ts`, `drizzle.config.ts`, `drizzle/0000_initial.sql`, `test/server/db.test.ts`, updates to `app.ts` and `createTestApp.ts`.

Steps:

1. Define `receipts`, `receipt_images`, `products`, `product_aliases`, `receipt_lines`, `shopping_lists`, `shopping_list_items` exactly as in section 6, including check constraints, unique constraints, foreign keys with the stated `ON DELETE` behaviour, and indexes.
2. `openDatabase(path)` with WAL (not for `:memory:`) and `foreign_keys = ON`; `runMigrations(db)` resolving the migrations folder relative to the repository root.
3. Generate and commit the migration; `buildApp` opens, migrates, decorates `db` and `sqlite`, closes on shutdown.

Acceptance criteria:

- Fresh start creates every table; second start is a no-op.
- `receipts.status = 'weird'` is rejected; `receipt_lines.kind = 'x'` is rejected.
- Deleting a receipt removes its image and lines; deleting a product sets `receipt_lines.product_id` to null and removes its aliases.
- Two aliases with the same `alias_normalized` are rejected.

Tests: each bullet above.

---

## T04 — Auth: login, logout, me, cookie guard, rate limit

Goal: the API is closed except login and health, following ADR-0009.

Files: `src/server/plugins/auth.ts`, `src/shared/schemas.ts` (`loginSchema`), `test/server/auth.test.ts`, `test/helpers/login.ts`.

Steps and acceptance criteria are identical to the sibling app with cookie name `kvitteringer_auth` and HMAC message `kvitteringer-v1`:

- Wrong password `401`; sixth attempt in a minute `429`.
- With a production config and `x-forwarded-for` headers, two different forwarded addresses get independent rate-limit counters (proves `trustProxy` is on); with a development config the header is ignored.
- Correct password `204` and cookie with `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=31536000`, `Secure` only in production.
- `me` is `401` without or with a tampered cookie and `200` with the real one; health stays open; rotating the secret invalidates cookies.

Tests: each bullet.

---

## T05 — LLM client: interface, Kimi implementation, fake, JSON parsing

Goal: one seam for all LLM access, a Kimi implementation that follows ADR-0003, and a fake for tests.

Files: `src/server/llm/LlmClient.ts`, `src/server/llm/KimiClient.ts`, `src/server/llm/FakeLlmClient.ts`, `src/server/llm/json.ts`, `test/server/llm/KimiClient.test.ts`, `test/server/llm/json.test.ts`, `test/server/llm/FakeLlmClient.test.ts`.

Steps:

0. Verify the ADR-0003 assumption with one manual request before writing code: send any small JPEG as a base64 `image_url` part together with `response_format: { type: 'json_object' }` and `thinking: { type: 'disabled' }` to `kimi-k2.6` with `curl`, and record the outcome in the PR description.
   If the API rejects the combination, stop and ask; the documented fallback is in `architecture.md` section 7.3.
   This is a one-off manual check that costs a fraction of a krone, not a test.
1. `LlmClient.ts`:

```ts
export type JsonCompletionRequest = {
  purpose: 'extract' | 'match';
  system: string;
  userText: string;
  imageDataUrl?: string;      // data:image/jpeg;base64,...
  maxTokens: number;
  promptVersion: number;
  receiptId?: number;
};
export type JsonCompletionResult = {
  text: string;
  finishReason: string;
  model: string;
  usage: { promptTokens: number; completionTokens: number };
  durationMs: number;
};
export interface LlmClient {
  completeJson(request: JsonCompletionRequest): Promise<JsonCompletionResult>;
}
```

2. `KimiClient`: constructed with `{ apiKey, baseURL, model, thinking, timeoutMs, logger }`; builds the OpenAI SDK client with `maxRetries: 2`; `completeJson` builds messages (system, then user with optional `image_url` part followed by the text part), sets `response_format: { type: 'json_object' }`, `max_tokens`, and the extra body field `thinking: { type }`; does not set `temperature`; logs the one `info` line from ADR-0012; maps SDK errors to `ExtractionError` with the Norwegian messages from `architecture.md` section 7.3.
   Expose a `buildRequestBody(request)` function so the exact body can be unit tested without network.
3. `FakeLlmClient`: constructed with a queue of scripted results or a function `(request) => result`; records every request in `.requests`; throws a clear error when the script is exhausted.
4. `json.ts`: `parseJsonObject(text)` that strips a leading or trailing markdown code fence if present, parses, and throws `ExtractionError('Kunne ikke tolke svaret fra lesingen', stage)` on failure or when the result is not a plain object.
5. `buildApp` accepts `llmClient` in options and otherwise constructs a `KimiClient` from config; `createTestApp` injects a `FakeLlmClient`.

Acceptance criteria:

- `buildRequestBody` output has `model`, `response_format.type === 'json_object'`, `max_tokens`, `thinking.type`, no `temperature`, the image part before the text part, and the system message first.
- `parseJsonObject` handles a plain object, a fenced object, and rejects an array and invalid JSON.
- `FakeLlmClient` returns scripted results in order and records requests.
- The PR description records the result of the manual JSON-mode-with-image check from step 0.

Tests: each bullet; no network in any test.

---

## T06 — Image normalisation and receipt upload endpoint

Goal: `POST /api/receipts` accepts a photo, normalises it, detects duplicates, stores it, and returns `202`.

Files: `src/server/lib/images.ts`, `src/server/routes/receipts.ts` (upload only), `src/shared/schemas.ts` (`receiptSummarySchema`), `test/server/images.test.ts`, `test/server/receiptsUpload.test.ts`, `test/fixtures/images/receipt-small.jpg`, `test/fixtures/images/rotated.jpg` (EXIF orientation 6), `test/fixtures/images/not-an-image.txt`.

Steps:

1. Register `@fastify/multipart` with `limits.fileSize = config.maxUploadBytes` and `files: 1`.
2. `normaliseImage(buffer)`: `sharp(buffer).rotate()`, metadata check (`jpeg`, `png`, `webp` only), resize `{ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }`, `.jpeg({ quality: 85 })`, return `{ bytes, width, height, sha256 }`.
   Throw a `ValidationError`-style `AppError(400)` for unsupported formats.
3. Upload handler: read the single file part, enforce size (a `413 PAYLOAD_TOO_LARGE` when multipart reports truncation), normalise, check `sha256` uniqueness (`409 CONFLICT` with `details.existingReceiptId`), insert `receipts` (`pending`) and `receipt_images` in one transaction, call `enqueue(id)` (a no-op stub until T08), reply `202 { id }`.
4. `GET /api/receipts/:id/image` streaming the stored bytes with `Content-Type` and `Cache-Control: private, max-age=86400`.

Acceptance criteria:

- Uploading `receipt-small.jpg` returns `202` and the image endpoint returns a JPEG with the normalised dimensions.
- Uploading `rotated.jpg` produces an image whose width and height are swapped relative to the raw pixel data (rotation applied).
- Uploading the same file twice returns `409` with the first id.
- Uploading `not-an-image.txt` returns `400`; a file over the limit returns `413`.
- Without auth the upload returns `401`.

Tests: each bullet using `app.inject()` with a multipart body.
Build the body with the global `FormData` and `Blob` from Node 22 and pass the `FormData` object as `payload`; `light-my-request` serialises it.
If the installed version does not accept `FormData`, write a small boundary-based builder in `test/helpers/multipart.ts` instead of adding a dependency.

---

## T07 — Extraction prompt, output schema and `applyExtraction`

Goal: everything between "we have an image" and "we have receipt fields, lines and warnings", without touching the queue yet.

Files: `src/server/llm/prompts/extractReceipt.prompt.ts`, `src/server/llm/extractReceipt.ts`, `src/server/domain/extraction.ts`, `test/server/llm/extractReceipt.test.ts`, `test/server/domain/extraction.test.ts`, `test/fixtures/llm/extract-rema.json`, `test/fixtures/llm/extract-comma-decimals.json`, `test/fixtures/llm/extract-missing-date.json`, `test/fixtures/llm/extract-malformed.txt`, `test/fixtures/llm/extract-odd-units.json`, `test/fixtures/llm/extract-footer-lines.json`.

Steps:

1. Write the system prompt per `architecture.md` section 7.3, with `EXTRACT_PROMPT_VERSION = 1`.
   Include the complete example object and a field-by-field description, the Norwegian conventions list, the rule that `text` is copied as printed, and the rule that subtotal, total, VAT, payment, change, card and loyalty lines are left out of `lines`.
2. `extractReceipt.ts`: `extractionResultSchema` (zod, with `z.preprocess` steps that accept numbers or decimal-comma strings via `parseNok` for `total`, `unitPrice`, `totalPrice` and `quantity`, and that apply the lenient normalisation from `architecture.md` section 7.3: unknown `kind` → `other`, bad `quantity` → `1`, unit conversion for `g`, `hg`, `ml`, `cl`, `dl`, unknown `unit` → `null` with `quantity 1`), `buildExtractionRequest(imageDataUrl, receiptId)`, and `parseExtraction(text)` that uses `parseJsonObject` and the schema, throwing `ExtractionError` with the documented message on failure.
3. `runExtraction(llm, image, receiptId)`: builds the request, calls `completeJson`, throws `ExtractionError('Kvitteringen var for lang til å leses', 'extraction')` when `finishReason === 'length'`, returns `{ result, raw, model, promptVersion, usage }`.
4. `domain/extraction.ts`: `applyExtraction(result, scanDate)` per section 7.4, returning `{ storeName, purchasedAt, totalOre, warnings, lines }` where lines have øre integers and `lineNo`.

Acceptance criteria:

- The REMA fixture parses to 4 lines with `totalOre 45890` and no warnings when the sum matches.
- The comma-decimal fixture (`"total": "458,90"`) parses to the same øre values.
- The missing-date fixture yields `purchasedAt = scanDate` and `MISSING_DATE`.
- A total off by 1,50 kr yields `TOTAL_MISMATCH`; off by 0,50 kr does not.
- The odd-units fixture parses without error: `unit: 'g', quantity: 500` becomes `quantity 0.5, unit 'kg'`; `unit: 'dl', quantity: 5` becomes `quantity 0.5, unit 'l'`; `unit: 'pk'` becomes `unit null, quantity 1`; `kind: 'refund'` becomes `other`.
- The footer-lines fixture, which contains a copied `SUM 458,90` line with `kind: 'other'`, yields no `TOTAL_MISMATCH`, because `other` lines are excluded from the line sum.
- A result without any `item` lines throws `ExtractionError` with "Fant ingen varelinjer".
- The malformed fixture throws with "Kunne ikke tolke svaret fra lesingen".

Tests: each bullet, using `FakeLlmClient` for `runExtraction`.

---

## T08 — Job runner: queue, status transitions, crash recovery, retry endpoint

Goal: uploads get processed in the background with persisted status per ADR-0006; matching is a stub until T09.

Files: `src/server/jobs/receiptProcessor.ts`, `src/server/routes/receipts.ts` (`GET /:id`, `POST /:id/retry`), `test/server/jobs/receiptProcessor.test.ts`, `test/server/receiptsProcessing.test.ts`.

Steps:

1. `createReceiptProcessor({ db, sqlite, llm, logger, now })` returning `{ enqueue(id), requeueUnfinished(), queueLength(), drain(): Promise<void> }`.
   `drain()` resolves when the queue is empty; tests use it instead of timers.
2. `processReceipt(id)`: set `processing` and `attempts + 1`; load image bytes; build the data URL; `runExtraction`; `applyExtraction` with `todayInOslo()`; run `findPossibleDuplicate` from `architecture.md` section 7.4 and, on a hit, add `POSSIBLE_DUPLICATE` and set `possible_duplicate_of`; in one transaction delete any lines left by an earlier attempt, update the receipt (`store_name`, `purchased_at`, `total_ore`, `warnings_json`, `extraction_json`, `raw_response`, `prompt_version`, `model`, `possible_duplicate_of`) and insert the new lines, so a retried job never duplicates data; call `matchLines` (stub returning no changes until T09); set `done`.
   On error: set `failed`, `error_message` = the `ExtractionError` user message or "Ukjent feil under lesing", log at `error` with `receiptId`, `attempts`, `stage`.
3. `requeueUnfinished()` selects `pending` and `processing` ids ordered by id and enqueues them; `buildApp` calls it after migrations.
4. `GET /api/receipts/:id` returns `ReceiptDetail` (lines join products; `imageUrl`).
5. `POST /api/receipts/:id/retry`: `409` unless `failed`; set `pending`, clear `error_message`, enqueue, return `202 ReceiptSummary`.
6. Health reports `queueLength`.

Acceptance criteria:

- Upload then `drain()` leaves the receipt `done` with lines from the fake response and `attempts = 1`.
- A fake that throws leaves the receipt `failed` with the Norwegian message; retry then success leaves it `done` with `attempts = 2`.
- A receipt manually set to `processing` before `buildApp` is processed after startup: build the app on a temporary database file (`fs.mkdtemp`), upload and set the status, close the app, build a second app on the same file with a fake that succeeds, `drain()`, and assert `done`.
- Two uploads process sequentially in id order (assert via the fake request order).
- A receipt that already has lines from an interrupted attempt (insert two lines directly and set `processing`) ends with exactly the lines of the new attempt and no duplicates.
- A second receipt whose extraction has the same store, date and total as a `done` receipt gets `POSSIBLE_DUPLICATE` and `possibleDuplicateOf` pointing at it; a receipt with a different total does not.

Tests: each bullet.

---

## T09 — Product matching: normalisation, aliases, LLM matching, rematch endpoint

Goal: item lines get canonical products per ADR-0004.

Files: `src/server/lib/normalize.ts`, `src/server/llm/prompts/matchProducts.prompt.ts`, `src/server/llm/matchProducts.ts`, `src/server/domain/matching.ts`, `src/server/routes/receipts.ts` (`POST /:id/rematch`), `test/server/normalize.test.ts`, `test/server/domain/matching.test.ts`, `test/fixtures/llm/match-basic.json`, `test/fixtures/llm/match-partial.json`.

Steps:

1. `normalizeText(s)` per `architecture.md` section 6.
2. Prompt with `MATCH_PROMPT_VERSION = 1`: input lists (unmatched texts, known product names, categories), naming guidance from section 7.5, one example output.
3. `matchProducts.ts`: `matchResultSchema`, `buildMatchRequest(texts, knownNames, receiptId)`, `parseMatches(text)`.
4. `domain/matching.ts`: `matchLines({ db, sqlite, llm, logger, receiptId })` implementing steps 1–6 of section 7.5, returning `{ matchedByAlias, matchedByLlm, unmatched, warnings }`.
   Known product names: non-suppressed, ordered by count of item lines descending, at most 1 000.
5. Wire `matchLines` into the processor; append its warnings to the receipt.
6. `POST /api/receipts/:id/rematch`: runs `matchLines` for lines with `product_id IS NULL`, updates warnings, returns `ReceiptDetail`.

Acceptance criteria:

- A text with an existing alias is linked without any LLM request (assert `fake.requests` is empty).
- Two unknown texts trigger exactly one LLM request containing both texts and the known names.
- `existingProduct: "Lettmelk 1 l"` links to the existing product and creates an `llm` alias; `existingProduct: null` creates a new product with the category and an alias.
- A `newProductName` whose normalized form equals an existing product links instead of duplicating.
- A text missing from the LLM response stays unmatched and adds `UNMATCHED_LINES`; an LLM failure leaves the receipt `done` with `MATCHING_FAILED`; rematch fixes it when the fake then succeeds.
- Discount and deposit lines never appear in LLM requests.

Tests: each bullet plus the `normalizeText` examples from `architecture.md` section 6 (registered sign and punctuation to space, `ü` and Norwegian letters preserved, digits kept, whitespace collapsed).

---

## T10 — Receipts and receipt-lines API

Goal: the remaining receipt endpoints from `architecture.md` section 9.

Files: `src/server/routes/receipts.ts`, `src/server/routes/receiptLines.ts`, `src/shared/schemas.ts` (receipt and line schemas), `test/server/receipts.test.ts`, `test/server/receiptLines.test.ts`.

Steps:

1. `GET /api/receipts?limit&before`: newest first, `limit` 1–100 default 50, `before` cursor on id; `lineCount` via a grouped subquery.
2. `PATCH /api/receipts/:id`: only when `done` (`409` otherwise); validate fields; recompute `TOTAL_MISMATCH` against the line sum and re-run `findPossibleDuplicate` when `storeName`, `purchasedAt` or `totalOre` change; `reviewed: true` sets `reviewedAt`.
3. `DELETE /api/receipts/:id`.
4. `PATCH /api/receipt-lines/:id` per section 7.6: `{ productId }` or `{ newProductName, category? }` (exactly one), set `match_source = 'user'`, upsert the `user` alias for `normalizeText(raw_text)`, return the line with its product.

Acceptance criteria:

- Pagination returns disjoint pages in descending id order.
- Patching total to a mismatching value adds `TOTAL_MISMATCH`; patching it back removes it.
- Patching a receipt so that store, date and total equal another `done` receipt adds `POSSIBLE_DUPLICATE` with `possibleDuplicateOf`; changing the total again removes both.
- Correcting a line to a new product creates the product and a `user` alias; a later receipt with the same text maps to it by alias.
- Correcting a line replaces an existing `llm` alias with the `user` alias.

Tests: each bullet plus 404 and validation cases.

---

## T11 — Products API: list with statistics, detail, create, update, merge, alias delete

Goal: manage canonical products and see how often they are bought.

Files: `src/server/routes/products.ts`, `src/server/domain/merge.ts`, `src/server/domain/productStats.ts`, `src/shared/schemas.ts` (product schemas), `test/server/products.test.ts`, `test/server/domain/merge.test.ts`.

Steps:

1. `productStats.ts`: for each product compute `timesBought` (distinct receipt dates with an item line), `lastBought`, `medianIntervalDays` (null with fewer than two dates) using purchases from `done` receipts; expose `loadProductHistories(db)` returning the `ProductHistory[]` shape used by the suggestion engine in T12.
2. `GET /api/products?q&includeSuppressed`: filter with `normalizeText(q)` contains; order by `timesBought` desc, then name.
3. `GET /api/products/:id` with aliases and purchases (newest first).
4. `POST`, `PATCH` with uniqueness on `name_normalized` (`409`).
5. `mergeProducts(sqlite, db, sourceId, targetId)` in one transaction: move lines, move aliases (skip ones that already exist on the target), add `normalizeText(source.name)` as an alias of the target if free, delete the source.
   `400` when ids are equal, `404` when either is missing.
6. `DELETE /api/product-aliases/:id`.

Acceptance criteria:

- Statistics match a hand-computed fixture (three receipts, two products).
- Search is case- and punctuation-insensitive.
- Merge moves everything, leaves no dangling lines, and a subsequent receipt with the source name maps to the target.
- Renaming to an existing name returns `409`.

Tests: each bullet.

---

## T12 — Suggestion engine and `GET /api/suggestions`

Goal: the deterministic algorithm from `architecture.md` section 8 and ADR-0008.

Files: `src/server/domain/suggestions.ts`, `src/server/routes/suggestions.ts`, `test/server/domain/suggestions.test.ts`, `test/fixtures/suggestions/*.json`.

Steps:

1. Implement `computeSuggestions(histories, today)` exactly as specified, with the thresholds as named constants.
2. `GET /api/suggestions` loads histories with `loadProductHistories` and returns the result with `today = todayInOslo()`.

Acceptance criteria:

- The worked example in section 8 produces exactly: milk suggested with score 1.0 and the "Kjøpes ca. hver 7. dag" reason, coffee suggested, flour skipped as stale, bananas skipped as bought this trip.
- One test per rule: fewer than two purchase weeks (including two purchases in the same ISO week), bought within three days, stale, due rule alone, frequency rule alone, suppressed.
- A product bought every week has `medianGap 7`; one bought in weeks 30 and 33 has `medianGap 21`.
- Quantity text: median 2 stk gives `2 stk`; median 1.135 kg gives `1,1 kg`.
- Sorting by score then name is stable.

Tests: each bullet; no database needed for the pure function.

---

## T13 — Shopping lists API

Goal: create a list from suggestions and manage it.

Files: `src/server/routes/shoppingLists.ts`, `src/shared/schemas.ts` (list schemas), `test/server/shoppingLists.test.ts`.

Steps:

1. `POST /api/shopping-lists`: return the open list with `200` if one exists; otherwise create with `weekStart = mondayOf(todayInOslo())`, insert one `suggested` item per suggestion in rank order with `reason` and `quantityText`, return `201`.
2. `GET /api/shopping-lists/current` (`404` when none open).
3. `POST /api/shopping-lists/:id/items` (manual, appended, optional `productId`), `PATCH /api/shopping-list-items/:id`, `DELETE /api/shopping-list-items/:id`, `POST /api/shopping-lists/:id/complete`.
4. Mutations on a `done` list return `409`.

Acceptance criteria:

- Creating twice returns the same list.
- Items are ordered by position; a manual item lands last.
- Completing sets `done` and `completedAt`, after which `current` is `404` and a new list can be created.

Tests: each bullet.

---

## T14 — Client shell: router, query client, API client, login, auth guard

Goal: SPA skeleton ready for pages; same structure as the sibling app.

Files: `src/client/main.tsx`, `src/client/App.tsx`, `src/client/api/client.ts`, `src/client/api/queries.ts`, `src/client/pages/LoginPage.tsx`, `src/client/components/AppShell.tsx`, `src/client/components/Toast.tsx`, `src/client/lib/format.ts`, tests `test/client/LoginPage.test.tsx`, `test/client/apiClient.test.ts`.

Steps:

1. `fetchJson` with `ApiError`, `onUnauthorized` (clear cache, go to `/login`), and `uploadFile(path, file, onProgress)` using `XMLHttpRequest` for progress.
2. Routes from `architecture.md` section 10; `RequireAuth` wrapper; bottom navigation with four tabs.
3. `LoginPage` with "Feil passord" and "Prøv igjen om litt".
4. `format.ts`: `formatDate('2026-09-03')` → `3. sep. 2026`, `formatRelativeDate`, re-export `formatOre`.

Acceptance criteria:

- Unauthenticated visit shows login; after login the shell shows four tabs.
- A `401` anywhere navigates to `/login`.

Tests: `fetchJson` error parsing and `onUnauthorized`; `LoginPage` messages.

---

## T15 — Scan flow UI: camera input, downscale, upload, progress, polling

Goal: the "after shopping" scenario from photo to processing screen.

Files: `src/client/lib/downscaleImage.ts`, `src/client/pages/ScanPage.tsx`, `src/client/pages/ReceiptPage.tsx` (processing and failed states only), `src/client/components/ReceiptStatusBadge.tsx`, `src/client/api/queries.ts` (`useUploadReceipt`, `useReceipt` with conditional `refetchInterval`, `useRetryReceipt`), tests `test/client/downscaleImage.test.ts`, `test/client/ScanPage.test.tsx`, `test/client/ReceiptPageProcessing.test.tsx`.

Steps:

1. `downscaleImage(file, { maxEdge: 2000, quality: 0.85 }): Promise<Blob>` using `createImageBitmap` when available, else an `Image`, drawn to a canvas; returns the original file when it is already a JPEG under 500 KB and within the size limit.
2. `ScanPage`: two buttons bound to hidden file inputs (with and without `capture="environment"`), preview thumbnail, "Bruk" triggers downscale and upload with a progress bar, then navigates to `/receipts/:id`.
   On `409`, navigate to `details.existingReceiptId` with the toast "Denne kvitteringen er allerede skannet".
3. `ReceiptPage` processing state: thumbnail from `imageUrl`, "Leser kvittering…" with a spinner and elapsed seconds; `failed` state with the error message and "Prøv igjen"; polling every 2 s only while `pending` or `processing`.

Acceptance criteria:

- A 4000 × 3000 test image becomes at most 2000 px on the long edge (mock canvas in jsdom or test the size math in isolation).
- Upload progress reaches 100 % and the page navigates to the receipt.
- Polling stops when the status becomes `done` or `failed` (assert with a mocked query hook).

Tests: each bullet with mocked API.

---

## T16 — Receipt review UI

Goal: review and correct a processed receipt.

Files: `src/client/pages/ReceiptPage.tsx` (done state), `src/client/components/ReceiptLineRow.tsx`, `src/client/components/ProductPicker.tsx`, `src/client/api/queries.ts` (`useUpdateReceipt`, `useUpdateReceiptLine`, `useRematch`, `useDeleteReceipt`, `useProductSearch`), tests `test/client/ProductPicker.test.tsx`, `test/client/ReceiptPageDone.test.tsx`.

Steps:

1. Header: store, date and total editable inline; warnings shown as chips with Norwegian texts (`TOTAL_MISMATCH` → "Summen av linjene stemmer ikke med totalen", `POSSIBLE_DUPLICATE` → "Ligner på kvittering #{id}, er den skannet to ganger?" linking to `/receipts/{possibleDuplicateOf}`, and so on for every code in `architecture.md` section 6).
2. Lines: item lines show raw text, quantity and unit, amount, and the product name with a picker; discount and deposit lines are greyed out without a picker.
3. `ProductPicker`: debounced search against `/api/products?q=`, keyboard and touch friendly, "Opprett «…»" option that sends `newProductName`.
4. Actions: "Prøv matching igjen" when there are unmatched lines, "Ferdig" that sets `reviewed`, "Slett kvittering" with confirmation.

Acceptance criteria:

- Changing a product on a line updates the row without reload and shows a toast.
- Warning chips appear for every code present and none otherwise.
- The `POSSIBLE_DUPLICATE` chip links to the other receipt.
- The picker shows the create option only when no exact normalized match exists.

Tests: each bullet with mocked hooks.

---

## T17 — Products UI

Goal: browse and curate products.

Files: `src/client/pages/ProductsPage.tsx`, `src/client/pages/ProductPage.tsx`, `src/client/api/queries.ts` (products hooks), tests `test/client/ProductsPage.test.tsx`, `test/client/ProductPage.test.tsx`.

Steps:

1. `ProductsPage`: search field, list rows with name, category, "kjøpt N ganger", "sist {relative date}", interval "ca. hver N. dag"; toggle "Vis skjulte".
2. `ProductPage`: rename, category select from `PRODUCT_CATEGORIES`, "Ikke foreslå" toggle, "Slå sammen med…" using `ProductPicker` and a confirmation, aliases list with delete, purchase history list linking to receipts.

Acceptance criteria:

- Search filters as you type with a 200 ms debounce.
- Merge navigates to the target product and the source disappears from the list.
- Toggling suppression updates the row badge.

Tests: rendering and actions with mocked hooks.

---

## T18 — Shopping list UI

Goal: the "before shopping" and "in the store" scenarios.

Files: `src/client/pages/ShoppingListPage.tsx`, `src/client/components/SuggestionCard.tsx`, `src/client/components/ShoppingListItemRow.tsx`, `src/client/api/queries.ts` (suggestions and list hooks), tests `test/client/ShoppingListPage.test.tsx`.

Steps:

1. No open list: show suggestions as cards with reason and quantity, and a "Lag handleliste" button.
2. Open list: unchecked items first, checked items below in a collapsed group; tap to toggle (optimistic); swipe or button to remove; add field at the bottom with `ProductPicker` or free text; "Ferdig handlet" with confirmation.
3. Show `reason` as secondary text on suggested items.

Acceptance criteria:

- Creating a list moves from the preview to the list view.
- Checking an item moves it to the checked group immediately and reverts on API failure with a toast.
- Completing returns to the suggestions preview.

Tests: each bullet with mocked hooks.

---

## T19 — Receipts list UI, PWA manifest, mobile polish

Goal: the remaining screen and installability.

Files: `src/client/pages/ReceiptsPage.tsx`, `src/client/public/manifest.webmanifest`, icons, `index.html` meta tags, CSS adjustments.

Steps:

1. `ReceiptsPage`: newest first, store, date, `formatOre(total)`, status badge, warning count; infinite scroll or "Last flere" using the `before` cursor.
2. "Skann" on each `uploaded` row and "Skann alle (n)" above the list, calling `POST /api/receipts/:id/scan` per receipt.
3. Manifest name "Kvitteringer", `display: standalone`, icons 192 and 512 px, apple touch icon, theme colour, `viewport-fit=cover`, safe-area padding.
4. Walk every page at 360 × 780 and 1280 px and fix overflow and tap targets.

Acceptance criteria:

- On the production build served by the server, Chrome DevTools → Application → Manifest shows no errors or warnings.
- Chrome on Android offers "Installer app" for the served build, and iOS Safari "Legg til på Hjem-skjerm" installs an icon that opens standalone without browser chrome; record both checks with screenshots in the PR.
- No horizontal scroll at 360 px; all tap targets at least 44 px.

Tests: `ReceiptsPage` rendering and pagination with mocked hooks; manual checks documented in the PR.

---

## T20 — Extraction eval harness with real receipts

Goal: measure extraction quality on real receipts before any prompt or model change (ADR-0014).

Files: `eval/run.ts`, `eval/README.md`, `eval/receipts/*.jpg`, `eval/receipts/*.expected.json`, `eval/results/.gitkeep`.

Steps:

1. Ask the household for at least ten receipt photos from different stores; downscale them with the same `sharp` pipeline and store them in `eval/receipts/`.
2. Write `*.expected.json` by hand for each: `storeName`, `purchasedAt`, `total` (NOK), `items: [{ text, totalPrice }]`.
3. `eval/run.ts`: for each receipt call `runExtraction` with the real `KimiClient` from config, then compute per receipt: `dateMatch`, `storeMatch` (normalized expected store is contained in the normalized extracted store), `totalWithin1kr`, `itemRecall` (share of expected item texts found by normalized equality), `priceAccuracy` (share of matched items with the same øre total), `lineCountDiff`, tokens and duration.
   Print a table and aggregates, write `eval/results/<date>-v<promptVersion>-<model>.json`.
4. `eval/README.md`: how to run, what the metrics mean, the rule that prompt changes need a run, and the target of at least 90 % on `totalWithin1kr` and `itemRecall`.

Acceptance criteria:

- `npm run eval:extraction` runs end to end against the real API and writes a results file.
- The first results file is committed as the baseline.
- The eval never runs from `npm test` or CI.

Tests: unit test the metric functions with a hand-made expected and extracted pair.

---

## T21 — Docker, Litestream, Render, restore drill, release checklist

Goal: production deployment per ADR-0011.

Files: `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `litestream.yml`, `start.sh`, `render.yaml`, README deploy section, `docs/release-checklist.md`.

Steps:

1. Dockerfile per ADR-0011; verify that the runtime dependencies load in the final image with a build step `RUN node -e "require('sharp'); require.resolve('tsx')"`, so a missing native binary or a `tsx` that slipped into dev dependencies fails the build instead of the container start.
2. `start.sh`, `litestream.yml`, `render.yaml` per ADR-0011 with `MOONSHOT_API_KEY` as a secret.
3. Restore drill: run with compose and a bucket, scan a receipt, stop, delete the volume, start, confirm the receipt and its image are back.
4. `docs/release-checklist.md`: login, scan from a phone camera, review and correct a line, merge two products, create a shopping list, check off items, complete, install on home screen, retry a failed receipt (simulate with an invalid API key).

Acceptance criteria:

- `docker compose up --build` serves the app; health returns 200 with `queueLength`.
- Restore drill recovers receipt data and image bytes.
- Render deploy passes the health check and a real scan completes.

Tests: none automated; paste the drill output in the PR.

---

## T22 — CI pipeline

Goal: every pull request is checked automatically.

Files: `.github/workflows/ci.yml`.

Steps:

1. Trigger on `pull_request` and push to `main`; Node 22; `npm ci`; `lint`, `typecheck`, `test`, `build`.
2. A second job builds the Docker image without pushing.
3. Make sure `MOONSHOT_API_KEY` is not needed by any test; CI must pass without secrets.

Acceptance criteria:

- Green on a docs-only PR; red on a deliberate lint error (verify once, revert).

---

## T23 — Phase 2: spend statistics and shopping list history

Goal: simple insight into spending and past lists.

Files: `src/server/routes/stats.ts`, `src/server/routes/shoppingLists.ts` (`GET /api/shopping-lists`), a `/stats` page or a section on the receipts page, tests.

Steps:

1. `GET /api/stats/summary?months=6`: per month `totalOre` and receipt count from `done` receipts, plus top ten products by `timesBought`.
2. `GET /api/shopping-lists?limit=20` for history.
3. A simple bar list of monthly totals (no chart library needed) and a top-products list.

Acceptance criteria:

- Monthly totals match a fixture with receipts across three months.
- The history shows completed lists with their week and item count.

Tests: API and rendering.

---

## T24 — Upload and scan as two operations, several photos at a time

Goal: upload many receipt photos quickly, then scan them as a separate step.

Files: `src/server/db/schema.ts` and a migration for the `status` check, `src/server/routes/receipts.ts` (`201` on upload, `scan` replaces `retry`), `src/shared/schemas.ts`, `src/client/pages/ScanPage.tsx`, `src/client/pages/ReceiptPage.tsx` (`uploaded` state, `Prøv igjen` calls scan), `src/client/components/ReceiptStatusBadge.tsx`, `src/client/api/queries.ts` (`useScanReceipt`, `useReceipts` if missing), tests for all of it.

Steps:

1. Docs as in `docs/reviews/T24-plan.md`, own commit.
2. Server: status `uploaded`, migration, `POST /api/receipts` replies `201` and does not enqueue, `POST /api/receipts/:id/scan` for `uploaded` and `failed`, `retry` removed.
3. Client: ScanPage list upload with per-file state, `Skann alle (n)`, ReceiptPage `uploaded` state, badge text, `Prøv igjen` through scan.
4. Playwright walk with three photos, screenshots under `docs/reviews/screenshots/T24/`.

Acceptance criteria:

- Picking three photos uploads all three one after the other, each ending as "Lastet opp"; three receipts have status `uploaded` and the processor has not been called.
- A photo that already exists shows "Allerede skannet" with a link and the remaining files still upload.
- "Skann alle (3)" moves the three to `pending` and they reach `done` or `failed` without further input.
- "Prøv igjen" on a `failed` receipt and "Skann" on an `uploaded` one both call `POST /api/receipts/:id/scan`; `done`, `pending` and `processing` answer `409`.
- A server restart does not scan `uploaded` receipts.

Tests: scan route (401, `uploaded` → 202 `pending`, `failed` → 202, `done` → 409), upload returns 201 without enqueue, requeue ignores `uploaded`, ScanPage with three mocked files (order, per-file state, one 409), `Skann alle` calls scan per id and navigates, ReceiptPage `uploaded` state, badge label.

---

## T25 — Recompute `UNMATCHED_LINES` after a manual match

Goal: the unmatched warning disappears once every item line has a product.

Files: `docs/architecture.md` PATCH receipt-lines row, `src/server/routes/receiptLines.ts`, its tests.

Steps:

1. Docs row: `PATCH /api/receipt-lines/:id` removes `UNMATCHED_LINES` from the receipt when no item line has `product_id IS NULL`; `MATCHING_FAILED` is left alone.
2. Implement inside the existing transaction; return the line as before.

Acceptance criteria:

- Matching the last unmatched line removes `UNMATCHED_LINES` from `GET /api/receipts/:id`; matching one of two leaves it.

---

## T26 — Product matching in batches

Goal: a long receipt never loses all its matches to one truncated answer.

Files: `src/server/domain/matching.ts`, `src/server/llm/matchProducts.ts`, `src/server/llm/KimiClient.ts` if the finish reason is not yet surfaced to callers, tests.

Steps: see `docs/reviews/T26-plan.md`.

Acceptance criteria:

- 45 distinct unmatched texts produce three LLM calls of 20, 20 and 5 texts with `maxTokens` 3200, 3200 and 950.
- When the second batch answers with `finishReason: 'length'`, the matches from batches one and three are saved, the receipt gets `MATCHING_FAILED`, and the error log carries `finishReason` and `batchSize`.
- A receipt with 5 unmatched texts behaves exactly as before.

---

## T27 — Grok (xAI) as a selectable LLM provider

Goal: run extraction and matching on Kimi or Grok, chosen per installation, and compare them with the eval harness.

Files: `src/server/config.ts`, `src/server/llm/OpenAiCompatibleClient.ts` (renamed from `KimiClient.ts`), `src/server/app.ts`, `eval/run.ts`, `src/server/routes/health.ts`, `.env.example`, `render.yaml`, `docs/adr/0015-*.md`, tests.

Steps:

1. Docs as in `docs/reviews/T27-plan.md`, own commit.
2. Config: `LLM_PROVIDER`, `XAI_API_KEY`, `XAI_MODEL`, `XAI_BASE_URL`; the provider's key is required, the other's optional.
3. Client: provider-aware request body (`thinking` only for Kimi), one factory used by `app.ts` and `eval/run.ts`.
4. Health reports `model`.

Acceptance criteria:

- With `LLM_PROVIDER=kimi` the request body is unchanged from today, including `thinking`.
- With `LLM_PROVIDER=grok` the request body has no `thinking` field, goes to `XAI_BASE_URL` with `XAI_MODEL`, and `GET /api/health` reports that model.
- Starting with `LLM_PROVIDER=grok` and no `XAI_API_KEY` refuses to start with a clear message; the same for `kimi` without `MOONSHOT_API_KEY`.
- The default is `kimi` and `npm test` passes without either key.

Tests: config validation for both providers, request-body building for both, health `model`, eval client factory picking the provider.

---

## T28 — Keep long receipt images legible

Goal: a 56-line receipt is read from an image where the digits are legible, not from a 149 px wide strip.

Files: `src/server/lib/images.ts`, `src/client/lib/downscaleImage.ts`, `src/server/llm/extractReceipt.ts`, `src/server/llm/prompts/extractReceipt.prompt.ts`, tests.

Steps: see `docs/reviews/T28-plan.md`.

Acceptance criteria:

- A 600×8000 image is stored as 600×8000; a 3000×20000 image is stored as 1600×10667; neither is enlarged.
- A stored 1600×10667 image is sent as six consecutive segments with 120 px overlap; a 1200×1600 image is sent as one.
- The Kiwi receipts already in `eval/receipts/` are 149×2000 px copies of what the pre-fix pipeline stored, so no bootstrap on this branch can recover them: they are re-uploaded from their originals once this task is deployed, get expected JSON through `eval:bootstrap`, and are run through the eval in a follow-up task. The three MENY receipts (8, 11, 12) are the baseline committed here, with `totalWithin1krRate` and `meanItemRecall` recorded in the results files committed with the PR.

---

## T29 — Correct a line's amount and kind, delete a line

Goal: a wrong line from the model can be fixed or removed in the review, and the false warning goes away.

Files: `src/shared/schemas.ts`, `src/server/routes/receiptLines.ts`, `src/client/components/ReceiptLineRow.tsx`, `src/client/api/queries.ts`, tests.

Steps: see `docs/reviews/T29-plan.md`.

Acceptance criteria:

- Deleting the wrong discount line on a receipt whose lines then sum to the total removes `TOTAL_MISMATCH` without a rescan.
- Changing an item line to `other` clears its product and, if it was the last unmatched item line, removes `UNMATCHED_LINES`.
- Editing an amount to a value that breaks the sum adds `TOTAL_MISMATCH`.
- A discount with a positive amount, or an item with a negative one, is rejected with a Norwegian message.
- Every action is possible with 44 px targets at 360 px width; Playwright walk with screenshots under `docs/reviews/screenshots/T29/`.

Tests: route tests for the three bodies, delete, both warning recomputes, the kind and sign rules, 409 when not done, 401; client tests for edit, invalid amount, delete after confirmation, error toast.

---

## T30 — The receipt page's failed and processing states

Goal: a receipt that keeps failing can be removed where the user sees the failure, and the processing view shows how long the receipt has really been waiting or being read.

Files: `src/client/pages/ReceiptPage.tsx`, `src/shared/schemas.ts`, `src/server/routes/receipts.ts`, tests.

Acceptance criteria:

- The `failed` view shows `Slett kvittering`; confirming deletes the receipt, shows `Kvitteringen er slettet` and navigates to `/receipts`; dismissing the confirmation deletes nothing.
- The `uploaded` and `done` views behave as before; one shared delete button component, no third copy of the handler.
- `ReceiptSummary` carries `updatedAt`; the processing view shows `I kø… (x s)` while `pending` and `Leser kvittering… (x s)` while `processing`, with `x` counted from `updatedAt`, so leaving and reopening the page shows the same elapsed time.
- Screenshots of the failed view and the processing view at 360 px under `docs/reviews/screenshots/T30/`.

Tests: client tests for the failed view's delete after confirmation and after dismissal, the elapsed time from `updatedAt` against a faked clock, the same time after a remount, the two labels; the existing uploaded and done delete tests keep passing; `toReceiptSummary` includes `updatedAt`.

---

## T35 — The receipt image beside the extracted lines

Goal: the user compares the lines with the receipt itself without leaving the page.

Files: `src/client/pages/ReceiptPage.tsx`, tests.

Steps: see `docs/reviews/T35-plan.md`.

Acceptance criteria:

- On a `done` receipt at 360 px, `Vis bilde` shows the image in a sticky 45vh panel that scrolls on its own while the lines scroll beneath; `Skjul bilde` hides it; the choice survives navigating to another receipt in the same session.
- At 1280 px the image is beside the lines with no toggle, and stays in view while the lines scroll.
- The image links to the full-size image in a new tab.
- Playwright walk with screenshots at 360 px (hidden, shown, scrolled) and 1280 px under `docs/reviews/screenshots/T35/`.

Tests: client tests for the toggle, the stored preference, the link; layout is covered by the screenshots.

---

## T33 — The receipts list shows the date, not only "3 dager siden"

Goal: a receipt row in the list tells the date at a glance and how long ago that was.

Files: `src/client/lib/format.ts`, `src/client/pages/ReceiptsPage.tsx`, tests.

Acceptance criteria:

- A receipt bought three days ago reads `4. sep. · 3 dager siden` (with today 2026-09-07); one bought today `7. sep. · i dag`; one older than 30 days shows the date once.
- The `Lastet opp` fallback for a receipt without a date uses the same form.
- Screenshot of the list at 360 px under `docs/reviews/screenshots/T33/`.

Tests: `format.test.ts` for the three cases; the `ReceiptsPage` test asserts the new label.

---

## T31 — Nothing on the shopping list is lost to a wrong tap

Goal: every one-tap action on the shopping list can be undone, and a list can be reopened or deleted.

Files: `src/server/routes/shoppingLists.ts`, `src/shared/schemas.ts` (no shape change), `src/client/components/Toast.tsx`, `src/client/pages/ShoppingListPage.tsx`, `src/client/components/ShoppingListItemRow.tsx`, `src/client/api/queries.ts`, tests.

Steps: see `docs/reviews/T31-plan.md`.

Acceptance criteria:

- Tapping `Fjern` hides the item and shows `Angre` for 6 s; `Angre` brings the row back unchanged with nothing sent; after 6 s the item is deleted on the server.
- A checked item stays visible under `Kjøpt (n)` and one tap unchecks it.
- `Ferdig handlet` completes at once; `Angre` in the toast reopens the list with all items and their checked state intact.
- With no open list and the latest list completed today, the preview offers `Gjenåpne listen`; tomorrow it does not.
- `Slett listen` deletes an open list after confirmation and never a completed one.
- Every action is possible with 44 px targets at 360 px width; Playwright walk with screenshots under `docs/reviews/screenshots/T31/`.

Tests: route tests for reopen (today, yesterday, another list open, 404, 401) and delete (open, done, 404, 401); client tests with fake timers for remove-and-undo, remove-and-expire, a second removal flushing the first, unmount flushing; complete-and-undo; the preview with and without `Gjenåpne`; delete list confirmed and dismissed; the `Kjøpt` section.

---

## T36 — The list is the week's shopping

Goal: everything the household will run out of within the coming week is on the list, in the week's quantity.

Files: `src/server/domain/suggestions.ts`, `docs/adr/0008-*.md`, tests.

Steps: see `docs/reviews/T36-plan.md`.

Acceptance criteria:

- A product with a weekly cadence bought two days ago is suggested; bought yesterday it is not; bought eight days ago it is, with the same reason text as before.
- A product bought every two weeks and last bought six days ago is not suggested (`dueIn 8`); last bought eight days ago it is (`dueIn 6`).
- A product bought twice in one week is suggested with the sum of that week's quantities.
- `npm test` is the only verification; no LLM call is involved.

---

## T32 — A shopping list that reads well in the store

Goal: the list is grouped the way the store is laid out, shows where you are, and lets you fix an item without removing it.

Files: `src/shared/categories.ts`, `src/shared/schemas.ts`, `src/server/routes/shoppingLists.ts`, `src/client/pages/ShoppingListPage.tsx`, `src/client/components/ShoppingListItemRow.tsx`, `src/client/components/SuggestionCard.tsx`, tests.

Steps: see `docs/reviews/T32-plan.md`.

Acceptance criteria:

- Items appear under category headings in `SHOPPING_CATEGORY_ORDER`; a manual item without a product is under `Annet`; groups without items do not appear.
- The header shows the ISO week of `weekStart` and `x av n kjøpt`, updating as items are checked.
- Editing a name or quantity sends only the changed fields; an empty name is rejected inline; the item keeps its checked state and category.
- Every action is possible with 44 px targets at 360 px width; Playwright walk at 360 px and 1280 px with screenshots under `docs/reviews/screenshots/T32/`.

Tests: server test that items carry the product's category and `null` for a manual item; client tests for grouping order and the `Annet` fallback, the header progress, inline edit with changed-fields-only, empty-name rejection, cancel; the `SHOPPING_CATEGORY_ORDER` permutation test.

---

## T34 — Refresh the open shopping list with new suggestions

Goal: a list made on Friday can pick up what became due after the weekend's receipts, without losing the user's own edits.

Files: `src/server/db/schema.ts`, a migration, `src/server/routes/shoppingLists.ts`, `src/client/pages/ShoppingListPage.tsx`, `src/client/api/queries.ts`, tests.

Steps: see `docs/reviews/T34-plan.md`.

Acceptance criteria:

- After a new receipt makes a product due, `Oppdater forslag` adds it to the open list once; pressing again adds nothing and says `Ingen nye forslag`.
- A suggested product the user removed from the list is not re-added by a refresh; the same product is suggested again on the next list.
- Checked items and manual items are untouched by a refresh.
- The button is 44 px at 360 px width; screenshots under `docs/reviews/screenshots/T34/`.

Tests: route tests for adds-missing, skips-present-including-checked, skips-dismissed, appends-after-max-position, 409 when done, 404, 401; the dismissal is written on item delete with a product and not without; migration test that existing lists and items survive; client test for the three toast texts.

---

## T37 — An AI proposal for the week's shopping list

Goal: one tap gives a reviewed set of additions that the rule engine cannot know: season, holidays, variation, and only from the recent past.

Files: `src/shared/calendar.ts`, `src/server/domain/proposalContext.ts`, `src/server/llm/proposeList.ts`, `src/server/llm/prompts/proposeList.prompt.ts`, `src/server/llm/LlmClient.ts`, `src/server/llm/OpenAiCompatibleClient.ts`, `src/server/db/schema.ts`, two migrations, `src/server/routes/shoppingLists.ts`, `src/server/routes/stats.ts`, `src/shared/schemas.ts`, `src/client/pages/ShoppingListPage.tsx`, `src/client/api/queries.ts`, `docs/adr/0016-*.md`, tests.

Steps: see `docs/reviews/T37-plan.md`.

Acceptance criteria:

- `Foreslå med AI` on an open list produces a proposal of 5 to 15 items with Norwegian reasons and kinds, none of which is on the list, dismissed, rejected earlier on this list, or bought today or yesterday (the engine's step 3 rule, T36).
- Products with no purchase in the last 26 weeks are not in the context sent to the model.
- On 2026-10-15 the calendar context contains Halloween; on 2026-09-07 it does not; Easter 2026 falls on 5 April.
- Accepting three of seven items adds exactly those three as `source = 'ai'` with their reasons, records the accepted indexes, and a second accept gives `409`.
- The statistics section shows proposals, proposed items and accepted items.
- Existing lists and items survive the `source` migration with their ids.
- 44 px targets at 360 px width; Playwright walk with screenshots (pending, proposal, after accept) under `docs/reviews/screenshots/T37/`.

Tests: calendar dates; context builder (26-week scope, flags, size guard); prompt parse fixtures (valid, unknown product dropped, duplicate collapsed, on-list filtered, invalid category dropped, `finishReason` length); routes with `FakeLlmClient` (201, 409 not open, 404, 401, accept, double accept, empty accept); stats field; migration survival; client (pending timer, pre-checked rows, uncheck, add selected, cancel, error toast).

---

## T38 — One LLM provider per purpose

Goal: Grok keeps reading receipts (extraction and matching); Kimi makes the AI list proposal, chosen from the real-data check (T37) where Kimi was far faster and just as usable for this purpose.

Files: `src/server/config.ts`, `src/server/llm/OpenAiCompatibleClient.ts`, `src/server/llm/PurposeRoutingLlmClient.ts` (new), `src/server/routes/health.ts`, `src/server/app.ts`, `render.yaml`, `.env.example`, `docs/adr/0017-*.md`, `eval/README.md`, tests.

Steps: see `docs/reviews/T38-plan.md`.

Acceptance criteria:

- With `LLM_PROVIDER=grok`, `LLM_PROVIDER_PROPOSE=kimi` and both keys, a scan goes to the Grok model and `Foreslå med AI` to the Kimi model with `thinking` from `KIMI_THINKING`; `shopping_list_proposals.model` records the Kimi model while `receipts.model` records the Grok model.
- With `LLM_PROVIDER_PROPOSE` unset, every purpose uses `LLM_PROVIDER` and the app needs only that provider's key, exactly as before.
- Start-up fails with a message naming the missing key and the variable that selected the provider when the two purposes differ and one key is absent.
- `GET /api/health` returns `model` and `proposalModel`.
- `git diff --stat` shows no change under `src/client/`, in `extractReceipt.ts`, `matchProducts.ts`, `proposeList.ts`, the receipt processor or `eval/run.ts`.

Tests: config (default, missing-key messages naming the right variable, both keys present, invalid value); routing (`extract`/`match` to the fallback, `propose` to its override, one shared client when both purposes agree); `createLlmClient` for both provider combinations; `activeModels` for both combinations; health with equal and differing providers.

---

## T39 — Handleturen, the completed list meets the receipt

Goal: a completed shopping list shows what was actually bought against what was planned and what the AI proposed, so both engines are measured against the same receipts.

Files: `src/server/domain/tripLink.ts` (new), `src/server/domain/trip.ts` (new), `src/server/db/schema.ts`, one migration, `src/server/jobs/receiptProcessor.ts`, `src/server/routes/shoppingLists.ts`, `src/server/routes/receipts.ts`, `src/server/routes/stats.ts`, `src/shared/schemas.ts`, `src/client/pages/ShoppingListDetailPage.tsx` (new), `src/client/pages/ShoppingListPage.tsx`, `src/client/pages/ReceiptsPage.tsx`, `src/client/pages/ReceiptPage.tsx`, `src/client/api/queries.ts`, `docs/adr/0018-*.md`, tests.

Steps: see `docs/reviews/T39-plan.md`.

Acceptance criteria:

- A list completed today and a receipt purchased today, scanned before or after `Ferdig handlet`, end up linked without any user action; a receipt two days off does not.
- The completed list shows the three groups with correct counts for a fixture of 6 planned items, 4 bought (one by name match), 2 not bought, and 3 unplanned products across two receipts.
- The receipt page can link a receipt to any of the eight most recent completed lists and unlink it; the list page reflects the change on the next load.
- Deleting a list leaves its receipts intact with no link; deleting a receipt removes it from the trip.
- Statistics show trips and AI figures including bought counts; with no completed lists the section shows zeros, not an error.
- The suggestion engine, the proposal prompt and `proposeList.ts` are unchanged (`git diff --stat` shows no change there).
- Existing receipts and lists survive migration `0006` with their ids and `shopping_list_id = null`.

Tests: linking rule with fixed dates; comparison with product and name matches, two receipts, grouping, checked-but-not-bought; routes (`401` on the new endpoint, `GET` by id with and without receipts, `PATCH` link/unlink/404, `complete` linking same-day receipts only, processor `done` linking within one day); stats fields; migration survival and `SET NULL` on list delete; client (detail page, null message, receipt selector, history label, statistics section).

---

## T58 — Én feilet kvittering stopper ikke evalen

Goal: a receipt that fails to extract is recorded in the eval results instead of aborting the run (issue #5).

Files: `eval/run.ts`, `eval/metrics.ts`, `eval/README.md`, `test/eval/`, `docs/architecture.md`, `docs/tasks.md`.

Acceptance criteria:

- A failed extraction gives a row with every metric missed and an `error` with stage and user message, never receipt content; the other receipts still run.
- The results file is written, `aggregate.failureCount` counts the failures, and the command exits non-zero.
- `model` is right when the first receipt fails.
- The five checks pass in the container.

Tests: fake client only; the real eval is not run.

---

## T40 — Varegrupper, one product with its variants

Goal: two flavours of the same product (e.g. two yoghurt flavours) can be grouped so the engine, the list, the AI proposal and Handleturen work on the group's combined habit, while the receipt keeps the exact variant bought.

Files: `src/server/db/schema.ts`, one migration, `src/server/domain/productGroups.ts` (new), `src/server/domain/productStats.ts`, `src/server/domain/trip.ts`, `src/server/domain/proposalContext.ts`, `src/server/llm/prompts/proposeList.prompt.ts`, `src/server/llm/proposeList.ts`, `src/server/routes/products.ts`, `src/server/routes/shoppingLists.ts`, `src/shared/schemas.ts`, `src/client/pages/ProductPage.tsx`, `src/client/pages/ProductsPage.tsx`, `docs/adr/0019-*.md`, tests.

Steps: see `docs/reviews/T40-plan.md`.

Acceptance criteria:

- With two products bought on alternating weeks for eight weeks and grouped under one parent, the engine suggests the parent every week with the folded weekly quantity, and neither child appears; ungrouped they are suggested as today.
- A list item for the parent counts as bought in Handleturen when the receipt has either variant; a sibling of an explicitly listed variant shows under `Utenom lista`.
- The AI context carries `variants` for grouped products and the prompt version is 2; a proposal naming a variant of an on-list group is filtered.
- The product page can group, name the group, and ungroup; the depth-one rule gives `409` on both violations; deleting a parent through merge leaves its children ungrouped.
- A receipt line whose text is the bare group name matches the parent product.
- The products page offers group candidates for at least the two-flavour case and hides one on `Ikke nå`.
- Existing products survive migration `0007` with `parent_id = null`; the generated SQL carries `ON DELETE SET NULL`.
- `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` pass; no extraction eval (no extraction prompt, model or schema change).

Tests: fold with summed quantities, dates, units, suppressed child and parent, `variants`; candidates heuristic; trip with a parent map; proposal context `variants` and parser mapping; routes (`401`s, attach, detach, conflicts, group creation, duplicate name, candidates, detail of a parent, merge interactions); migration survival and `SET NULL`; engine end to end with grouped histories; client pages and flows.

---

## T57 — Les en ferdig kvittering på nytt

Goal: a receipt read by an older prompt or model can be read again from its own page (issue #19).

Files: `src/server/domain/reread.ts`, the receipt processor, the receipts route, `src/shared/schemas.ts`, `ReceiptPage.tsx`, tests, `docs/architecture.md`, `docs/adr/0006-in-process-job-runner-with-persisted-status.md`, `docs/tasks.md`.

Acceptance criteria:

- `POST /api/receipts/:id/scan` accepts a `done` receipt; `pending`, `processing` and a receipt without an image answer `409`.
- `Les på nytt` on a done receipt asks first, saying that the lines are replaced and hand-made product choices kept where the line text is unchanged.
- A product chosen by hand comes back through its alias.
- A store name, date or total the household changed is not overwritten.
- A failed re-read keeps the old lines, and the receipt stays `done`.
- The five checks pass in the container; no extraction eval (no prompt, model or LLM schema change).

Tests: red first for each criterion.

---

## T41 — Et duplikatvarsel som peker på ingenting

Goal: a receipt stops announcing `Ligner på kvittering #null` once the receipt it pointed at has been deleted — the case the household hits every time it deals with a duplicate the way the warning asks it to.

Files: `src/server/routes/receipts.ts`, `docs/architecture.md`, `test/server/receipts.test.ts`.

Steps: see `docs/reviews/T41-plan.md`.

Acceptance criteria:

- A receipt with `POSSIBLE_DUPLICATE` stored and `possible_duplicate_of` null returns `warnings` without that code from the list, the detail, the scan response and a shopping list's linked receipts; its other warnings survive.
- With the pointer set, the warning and `possibleDuplicateOf` are returned exactly as today.
- Deleting one of two duplicate receipts clears `POSSIBLE_DUPLICATE` from the survivor's stored `warnings_json`, not only from the response, and its warning count drops by one.
- Deleting a receipt nothing points at, and deleting one that points at another, both still return `204` and leave other receipts' warnings alone.
- `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run format:check` pass; no extraction eval.

Tests: the read-time guard in all four response shapes; the warning intact with the pointer set; other warnings untouched; the delete path proven against the database row rather than the API; delete with no referring row; delete of a receipt that itself points at another.

---

## T56 — Pull request templates per type

Goal: an agent opens a pull request with the right sections for its type, without asking or guessing.

Files: `.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE/`, `AGENTS.md`, `docs/tasks.md`.

Acceptance criteria:

- There is a template for `feat`, `fix`, `chore` and `docs`, each with its instructions in comments.
- `AGENTS.md` says which one to use and the command to open the pull request with it.
- `AGENTS.md` says who merges: Ruben, with auto-merge.

Tests: none, this is documentation.

---

## T42 — Slipp et bilde på /scan

Goal: an image dragged onto `/scan` from the file manager, the desktop or another window is uploaded exactly as one chosen through `Velg fra bilder`, with no second upload path and nothing added to the resting layout.

Files: `src/client/pages/ScanPage.tsx`, `test/client/ScanPage.test.tsx`, `docs/architecture.md`, `docs/tasks.md`.

Steps: see `docs/reviews/T42-plan.md`.

Acceptance criteria:

- Dropping two images uploads both, in the order dropped, with the same per-file states the file input produces; the file input itself is unchanged, through the same `enqueueFiles`.
- Dropping a PDF alone uploads nothing and shows `Bare bilder kan lastes opp`; a PDF with an image uploads the image and shows the toast once.
- The overlay appears on a `dragenter` carrying files, survives the pointer crossing child elements, and is gone after `dragleave` off the window and after a drop; a `dragenter` without `Files` leaves the page untouched.
- With nothing being dragged the overlay is absent from the DOM, not transparent, and the listeners are gone after unmount.
- `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run format:check` pass; no extraction eval.

Tests: two images in order; a non-image filtered with one toast; the file input after the refactor; the overlay's four states; no listeners after unmount. At least one test must be shown to fail without the implementation.

---

## T55 — Price check on the open shopping list

Goal: a "Sjekk pris" button shows what the list costs at Oda, Meny, Spar and Joker, per ADR-0022.

Files: `src/server/routes/priceCheck.ts`, `src/server/domain/priceCheck.ts`, `src/server/lib/priceService.ts`, `src/shared/priceCheck.ts`, `src/client/components/PriceCheck.tsx`, config, health, docs and their tests.

Acceptance criteria:

- Without `PRICE_API_URL` there is no button and the endpoint answers `404`.
- An item is matched by an exact hit on one of its three most common receipt texts, otherwise approximately by its name, and is marked as such.
- Quantities multiply the price; goods sold by weight are listed apart with their price and are in no sum.
- The comparable sum covers only items every compared store has; a store with fewer than half as many of the items as the best store is shown with its own sum and not compared.
- A price service that is down gives `502` with a Norwegian message.

Tests: `test/server/priceCheck.test.ts` against a fake service on a local port, `test/client/PriceCheck.test.tsx`.

---

## T60 — Kiwi in the price check, from the household's receipts

Goal: `Sjekk pris` also shows Kiwi, with what the household last paid there, per ADR-0024.

Files: `src/server/domain/receiptPrices.ts`, `src/server/domain/priceCheck.ts`, `src/server/routes/priceCheck.ts`, `src/server/routes/receiptLines.ts`, `src/shared/priceCheck.ts`, `src/client/components/PriceCheck.tsx`, docs and their tests.

Acceptance criteria:

- An unchecked item gets the unit price of a Kiwi item line from a `done` receipt at most 120 days old, not in the future and sold by the piece, for a product in its group.
- Correcting a line's total also corrects its unit price.
- A variant item takes its own price; otherwise the variant bought most often wins, then the latest purchase. Another product than the one asked about is marked approximate.
- Kiwi is sorted and compared like the other stores, and always says the prices are from the receipts and how old they are.
- Without such prices nothing about Kiwi is shown; goods sold by weight stay outside the sums.
- Nothing more is sent to the price service.

Tests: `test/server/priceCheck.test.ts`, `test/server/receiptLines.test.ts`, `test/client/PriceCheck.test.tsx`.

---

## T66 — The compose project runs everything at home

Goal: everything needed to run the app at home is part of the compose project and runs only when it runs; `docker compose up -d` stays the only command.

Files: `docker-compose.yml`, `src/server/backup/`, `.env.example`, `.gitignore`, `.dockerignore`, README, `docs/architecture.md`, tests.

Acceptance criteria:

- `app` restarts unless stopped and has a healthcheck on `/api/health`.
- `backup` runs by default from the app image and writes `./backups/receipt-scanner-YYYY-MM-DD.db` daily at 20:00 Europe/Oslo, and at start when today's copy is missing.
- A copy gets that name only after passing `integrity_check`. The 30 newest are kept, no other file is deleted, and a failed copy is logged and removes nothing.
- `./backups` is in neither git nor an image.
- `tunnel` is behind the `tunnel` profile, runs a pinned ngrok image in front of `app` once it is healthy, and takes token and domain from `.env`. Without the profile their absence is silent.

Tests: `test/server/backup.test.ts`.

---

## T43 — Opplasting fra iPhone-delingsmenyen (held)

Held by the foreman on 2026-09-18, not ready to start.

Goal: a receipt image on the phone reaches the app from the iOS share sheet without opening the app first.

Why it is held: iOS Safari has no Web Share Target, so the route is a Shortcut, and a Shortcut cannot carry the `kvitteringer_auth` cookie. That makes this task a second credential — a value pasted in plain text into a shortcut on a phone, which can add receipts to the household — and a new credential is an amendment to ADR-0009 and Ruben's decision, not the foreman's.

Waiting on: Ruben's answer on whether the household wants that credential at all, and on the scope the foreman recommends — a token derived from `SESSION_SECRET` under its own label, sent in `X-Kvitteringer-Token`, accepted on `POST /api/receipts` and nowhere else, so a token on a lost phone can add to the pile but cannot read the household's receipts or images.

The claim that a Shortcut cannot send `Cookie` is inferred from NSURLSession's reserved headers and has not been tested on a phone; it does not change the recommendation, since a credential that iOS may silently strip is not one to build an upload on.

---

## T63 — Importer digitale kvitteringer

Goal: a receipt fetched as data gets the same matching, warnings and shopping list link as a scanned one, per ADR-0026.

Files: `src/server/routes/receiptImport.ts`, `src/server/domain/importReceipt.ts`, `src/shared/schemas.ts`, `app.ts`, the receipts route, `ReceiptPage.tsx`, tests, `docs/architecture.md`, `docs/adr/0026-receipt-import.md`, `docs/tasks.md`.

Acceptance criteria:

- `POST /api/receipts/import` answers `401` without the cookie, and `400` for lines that miss the total by more than 1 øre or a date in the future.
- A known source and ref, or the same purchase photographed, answers `200 exists` and changes nothing; another ref is another purchase, and concurrent calls create one receipt.
- A new receipt is `done` with its lines and image, matched and linked to the list; a matching failure leaves `MATCHING_FAILED`.
- A receipt without an image shows no picture.
- An imported receipt gets no `TOTAL_MISMATCH` for lines that add up, whatever their kinds, and no `OLD_DATE`, also after editing.
- An imported receipt, also one written with SQL, has no `Les på nytt`, and scanning it answers `409`.
- The five checks pass in the container; no extraction eval (no prompt, model or LLM schema change).

Tests: red first for each criterion.

## T53 — The pages read well on a phone

Goal: at 375 px with a large household's data, what is used most is on the first screen and nothing passes the page margin.

Files: `src/client/**`, `test/client/**`, `docs/architecture.md` section 10, `docs/tasks.md`.

Acceptance criteria:

- `Legg til vare` is under the shopping list header and stays in view while scrolling.
- A shopping list row is one line, 44 px high; the reason shows in the edit state; pencil and `×` are in the same column on every row.
- Monthly totals show whole kroner for the last 12 months, inside the page margin.
- The receipts list has month headings and shows a status only when a receipt is not done.
- A done receipt shows store, date and total as text with `Rediger`; line amounts stay inside the page margin.
- Variants are folded under their group behind `n varianter`; a search shows the ones it finds.
- Bottom navigation labels are centred in equal quarters; the scan page has a heading.
- The five checks pass in the container.

Tests: `test/client/`.

---

## T44 — Lim inn et bilde på /scan

Goal: an image on the clipboard — a screenshot, a picture copied from a web page — is uploaded by pasting it on `/scan`, through the same entry point the file input and the drop already use.

Files: `src/client/pages/ScanPage.tsx`, `test/client/ScanPage.test.tsx`, `docs/architecture.md`, `docs/tasks.md`.

Steps: see `docs/reviews/T44-plan.md`.

Acceptance criteria:

- Pasting one image uploads it with the same per-file states the input and the drop produce; an image with an empty filename renders as `Limt inn bilde`.
- Pasting text uploads nothing and shows no toast; a paste carrying files but no image says `Bare bilder kan lastes opp` once, and a mixed paste uploads the image and shows the toast once.
- The file input and the drop are unchanged, through the same `enqueueFiles`; the listener is gone after unmount.
- Section 10 states where pasting works — where the browser delivers a clipboard image to the page — and does not claim the iPhone, whose route is the share sheet.
- `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run format:check` pass; no extraction eval.

Tests: one image pasted; the empty-name fallback; text only; a mixed paste; the drop and input after the change; no listener after unmount, proven with a paste before and a paste after. At least one test must be shown to fail without the implementation.

---

## T61 — Dette har blitt dyrere

Goal: the household sees which of its regular products cost more than they used to, from its own receipts.

Files: `src/server/domain/priceChanges.ts`, the stats route, `src/shared/schemas.ts`, `src/client/components/DearerSection.tsx`, `ReceiptsPage`, `queries.ts`, `docs/architecture.md`, `docs/tasks.md`, their tests.

Acceptance criteria:

- `GET /api/stats/price-changes` follows the rules in `docs/architecture.md`, "Price changes".
- A change of chain, a change of package size, a single campaign price, a price that has come back down and a price that moves back and forth are not reported as rises.
- `Statistikk og historikk` on `/receipts` lists the rises with a link to the product, both prices, the chain and the extra cost per year, or says that there are none; nothing is fetched while it is closed.
- The five checks pass in the container; no extraction eval (no prompt, model or LLM schema change).

Tests: red first for each rule.

---

## T67 — Se kjøpene bak en prisøkning

Goal: the household can check a rise in `Dette har blitt dyrere` against its own receipts.

Files: `src/server/domain/priceChanges.ts`, `src/shared/schemas.ts`, `src/client/components/DearerSection.tsx`, `docs/architecture.md`, `docs/tasks.md`, their tests.

Acceptance criteria:

- `Se mer` on a row lists the purchases each of the two prices is the median of, with date, price and a link to the receipt.
- Only the purchases that decide a price are listed: not those between the two ends, and not those from another chain.
- The five checks pass in the container; no extraction eval (no prompt, model or LLM schema change).

Tests: red first.

---

## T51 — Data holder seg konsistente

Goal: corrections, merges, suppressed products and misread dates no longer fail a scan or silently lose what the household decided.

Files: `src/server/domain/matching.ts`, `merge.ts`, `extraction.ts`, `productStats.ts`, `src/server/llm/proposeList.ts`, the receipts, suggestions and shopping list routes, the receipt processor, `ReceiptPage.tsx`, tests, `docs/architecture.md`, `docs/adr/0019-product-groups-fold-variants.md`, `docs/tasks.md`.

Acceptance criteria:

- An alias or a manual product set while the matching call is in flight wins, and the scan does not fail; `rematch` answers `409` unless the receipt is `done`.
- Up to 3 000 known product names are sent to the matching call.
- Merge moves variants (one level kept), shopping list items and dismissals to the target.
- A proposal cannot bring back a suppressed product as a new item.
- A future-dated receipt does not count as "last bought" for suggestions; a date more than 180 days before upload gets `OLD_DATE`.
- The five checks pass in the container; no extraction eval (no prompt, model or LLM schema change).

Tests: red first for each criterion.

## T45 — En størrelsesvakt som faktisk begrenser

Goal: the proposal context's size guard bounds what it claims to bound, and its log line says something true — issue #15, filed after the T37 real-data check, where the guard fired and the narrowing changed nothing.

Files: `src/server/domain/proposalContext.ts`, its tests, `docs/architecture.md`, `docs/adr/0016-llm-shopping-list-proposal.md` if it states the old number, `docs/tasks.md`.

Steps: see `docs/reviews/T45-plan.md`.

Acceptance criteria:

- A context that fits at full size is returned unchanged and logs nothing.
- A fixture over the guard by product count alone, and one over it by purchases per product with few products, both come back under the guard, and the log names the step that got them there.
- A fixture that no rung can bring under the guard is returned anyway with one `warn` naming the final length; every successful narrowing logs at `info`.
- The ladder stops at the first rung that fits, and the narrowing stays pure and deterministic.
- The log carries the real serialised length, before and after, so the characters-per-token ratio for this context can be derived against the `promptTokens` already recorded on every proposal.
- `SIZE_GUARD_CHARS` is 120,000, marked in the code as provisional on that measurement.
- `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run format:check` pass; no extraction eval (the prompt, the schema, the model and the thinking mode are untouched).

Tests: the four fixtures, the stop-at-first-rung case, the unchanged-when-it-fits case, and one asserting the logged lengths are real serialised lengths rather than estimates. At least one test must be shown to fail without the implementation.

---

## T52 — Klienten tåler en stor varekatalog

Goal: the catalogue grew from 243 to about 940 products; search, Enter, the product list and the shared shopping list keep behaving.

Files: `src/client/**`, `test/client/**`, `docs/architecture.md` section 10, `docs/tasks.md`.

Acceptance criteria:

- Enter in the product picker and the add-item field chooses only an exact normalized match; otherwise it creates or adds the typed text. Enter in a picker holding the current product changes nothing.
- Search results rank the exact match first, then prefix matches, then the rest in the server's order; at most 20 show, with a hint, in a scrollable list.
- A check-off undone on another phone shows after a saved check-off, without flicker in between; the open list is refetched every 15 s while visible, and a failed refetch keeps the list on screen.
- `/products` renders 100 products with `Vis flere`; search covers all.
- A receipt linked to a list older than the recent ones shows that list as selected.
- The five checks pass in the container; no extraction eval.

Tests: `test/client/`, with `ShoppingListSync.test.tsx` running the real hooks against a fake server.

## T62 — New products join their group by themselves

Goal: another flavour or size of something the household already groups lands in that group when the receipt is read, per ADR-0025.

Files: `src/server/domain/autoGroup.ts`, `matching.ts`, `eval/grouping.ts`, their tests, `package.json`, `eval/README.md`, `docs/architecture.md`, `docs/adr/0025-new-products-join-existing-groups.md`, `docs/tasks.md`.

Acceptance criteria:

- A product that matching creates gets the `parent_id` of an existing group when one is clearly right, in the same transaction, without a model call.
- It stays ungrouped when unsure, when the new name does not share the kind word of the group, when the category differs, when the parent is suppressed or is itself a variant, and when no group exists.
- No existing product is moved and no group is created, so a product a person removed from a group stays removed.
- The assignment is logged with ids only.
- A finder that throws is logged and does not fail the receipt.
- Leave-one-out on the real catalogue: at least 97 % of assignments right on a holdout half (ADR-0025).
- The five checks pass in the container; no extraction eval (no prompt, model or schema change).

Tests: a new flavour and a compound find their group; each reason to leave a product alone.

---

## T68 — Sammenligningen mellom handleliste og kvittering fjernes

Goal: drop the comparison from T39: it did not feed the suggestions, which learn from the receipts directly (ADR-0018 withdrawn).

Acceptance criteria:

- A completed list shows its items, without a comparison or receipt links.
- Completing a list, reading a receipt and importing one link nothing; `receipts.shopping_list_id` and its data stay, with no migration.
- The API has no `trip`, `tripCounts`, `trips`, `boughtItems` or `shoppingListId`, and the pages show none of them.
- How suggestions are made does not change.
- The five checks pass in the container; no extraction eval (no prompt, model or LLM schema change).

Tests: red first for a completed list with a receipt from the same day, and for completing a list.

---

## T46 — Sjekkene kjører i Docker

Goal: `lint`, `typecheck`, `test`, `build` and `format:check` run in a container built from the repository, the same way for both sessions and for CI — Ruben's standing rule that everything is built and run through Docker, and the answer to E3 and E6, where a check that never ran was read as a check that ran.

Files: `Dockerfile`, a compose entry point for the checks, `.github/workflows/*.yml`, `AGENTS.md`, `README.md`, `docs/reviews/environment.md`, `docs/tasks.md`.

Steps: see `docs/reviews/T46-plan.md`.

Acceptance criteria:

- One documented command runs all five checks in a container and exits non-zero when any fails; the same command with a vitest path runs one test file, so the mutation check works through it.
- With the lockfile unchanged, a second run does not reinstall dependencies, and the measured warm-cache time is in the pull request.
- A source change re-runs the checks with no cached pass, demonstrated by making a test fail, running, reverting and running again.
- CI uses the same path as a session does; `AGENTS.md` says done means the container run.
- The pasted check output in the pull request is from the container.

Tests: none — this is toolchain. The evidence is the pull request's output, timing and the deliberate-failure demonstration.

## T48 — Dependencies to the newest stable release

Goal: every dependency is pinned to the newest stable release that works (`docs/architecture.md` section 3), and the known vulnerabilities an update can remove are gone.

Files: `package.json`, `package-lock.json`, `docs/tasks.md`.

Acceptance criteria:

- Every dependency is exact-pinned at the newest stable release, except `typescript` (5.9.x: `typescript-eslint` does not support TypeScript 7) and `@types/node` (22.x: the runtime is Node 22).
- `npm audit` before and after is in the pull request, with what remains and why.
- The five checks pass in the container, and the production image starts, answers `/api/health` and serves the login page.

Tests: none new — the existing suite is the evidence.

## T49 — The API guard follows the matched route, and failed logins have a shared cap

The guard compared the raw URL with `/api/`, while the router percent-decodes before matching.
The per-address login limit trusts `X-Forwarded-For`, which the client controls.

Acceptance criteria:

- A percent-encoded API path gives 401 without a cookie, for reads and writes.
- The 21st failed login within 10 minutes gives 429 whatever address it claims to come from.
- Login, health and the client routes work as before.

Tests: `test/server/auth.test.ts`.

---

## T47 — Kimi K3

Goal: reading, matching and proposals work again after Moonshot retired the K2 series, per ADR-0021.

Files: `src/server/config.ts`, `src/server/app.ts`, `src/server/llm/OpenAiCompatibleClient.ts`, `eval/run.ts`, `eval/README.md`, `.env.example`, `docs/architecture.md`, `docs/adr/0021-kimi-k3-reasoning-effort.md`, `docs/tasks.md`, their tests.

Acceptance criteria:

- `KIMI_MODEL` defaults to `kimi-k3.1-pro`, and a Kimi request carries `reasoning_effort` (default `low`) and no `thinking` field.
- A Kimi request's `max_tokens` is the caller's budget plus the reasoning headroom; the Grok request body is unchanged.
- A leftover `KIMI_THINKING` is ignored; a `kimi-k2*` model in use logs a `warn` at start-up.
- The five checks pass in the container; no extraction eval (exception recorded in ADR-0021).

Tests: request body per provider; config defaults and the ignored variable; the warning with Kimi in use and not in use.

---

## T50 — Handlelisten er basisvarene

Goal: the suggestion engine proposes the household's staples, most habitual first, instead of everything bought twice.

Files: `src/server/domain/suggestions.ts`, `productStats.ts`, `productGroups.ts`, their tests and the worked-example fixture, `docs/architecture.md`, `docs/adr/0008-rule-based-suggestion-engine.md`, `docs/tasks.md`.

Acceptance criteria:

- A product needs `clamp(ceil(historyWeeks / 6), 2, 6)` purchase weeks in the last 26 weeks; `historyWeeks` is derived from the input, and a two-week-old household still gets suggestions.
- A product not bought for more than `max(21, 2.5 × median gap)` days is not suggested.
- The due rule, the frequency rule and the bought-today-or-yesterday rule are unchanged.
- Ranked by purchase weeks in the last 26 weeks, then name; `score` is that count; at most 40.
- The quantity hint uses only the most recently used unit; kg and stk are never summed.
- The five checks pass in the container; no extraction eval (no prompt, model or schema change).

Tests: red first for the twice-bought product, the new household, the weekly staple ranking first, the lapsed product, the cap and mixed units.

---

## T65 — Kvitteringene hentes av seg selv

Goal: new receipts from Trumf and Oda reach the app every week without anything being done, from inside the compose project (ADR-0028).

Files: `fetcher/`, `docker-compose.yml`, `.env.example`, `tsconfig.server.json`, `test/fetcher/`, `README.md`, `docs/architecture.md`, `docs/adr/0028-receipt-fetcher-service.md`, `docs/tasks.md`.

Acceptance criteria:

- The `fetcher` service starts only with the `fetch` profile, runs as a non-root user and gets `APP_PASSWORD` and `FETCH_SCHEDULE`, nothing else from `.env`.
- It fetches Sundays 18:00 Europe/Oslo, and at start when the last complete fetch is more than seven days old.
- A page on `127.0.0.1:6080` shows the last fetch and what came in, has `Hent nå`, and shows the browser only while a login is needed; the fetch goes on by itself, and the wait ends after five hours.
- A `POST` or WebSocket with another `Host` or `Origin` is refused, and the page cannot be framed.
- A shop that answers `403`, `429` or `5xx` is not asked again in the run, and waiting for a login asks a shop only when its tab has moved, at most 20 times.
- A changed page or an unknown status is an error, never a complete run with nothing in it.
- A shop with a bot check is stopped and named; a failure in one shop does not stop the other.
- A session cookie survives a restart of the container.
- The log holds no cookie, password, receipt content or page text.
- The five checks pass in the container; no extraction eval (no prompt, model or LLM schema change).

Tests: red first, in `test/fetcher/`, with made-up data.

---

## T59 — Bruksloggen: hva virker, og hva irriterer

Goal: after a few shopping trips the household can be told what works and what is annoying, without having done anything for it (ADR-0023).

Files: `src/shared/usage.ts`, `src/server/domain/usage.ts`, the usage events route, `src/server/app.ts`, the schema and a migration, `src/client/lib/usage.ts` and its hooks, `FeedbackButton.tsx`, `data-usage` attributes, tests, `docs/architecture.md`, `docs/adr/0023-usage-log-in-own-database.md`, `docs/tasks.md`.

Acceptance criteria:

- `POST /api/usage-events` takes a batch of at most 50 behind the cookie, refuses `server_error`, and stores route patterns only.
- A 5xx is stored as `server_error`; a failed write changes nothing in the response.
- `GET /api/usage-events/summary` lists feedback, grouped misses, errors and slow calls, and every known action, unused ones with 0.
- Rows older than 180 days are deleted at startup, except feedback.
- The client records misses, errors, failed and slow calls and button presses without ever getting in the way, and nothing from `/login` or when logged out.
- `Dette irriterte meg` is on every logged-in page; a failed send keeps the text.
- The five checks pass in the container; no extraction eval (no prompt, model or LLM schema change).

Tests: red first for each rule.


---

## T64 — Handlelisten uten nett

Goal: the shopping list works in a store without coverage (ADR-0027).

Files: `src/client/serviceWorker.js`, `vite.serviceWorker.ts`, `src/client/lib/offlineStore.ts`, `checkSync.ts`, `queryClient.ts`, the API client, the shopping list page, `src/server/app.ts`, tests, `docs/architecture.md`, `docs/adr/0027-shopping-list-without-network.md`, `docs/tasks.md`.

Acceptance criteria:

- Opened cold without network, the app shows the last seen open list and `Uten nett. Viser lista fra kl. …`.
- A check-off shows at once without network or while a request hangs, survives closing the app and is sent when the server can be reached; the last choice per item wins.
- A check-off for a deleted item, deleted list or completed list is dropped silently.
- A 401 keeps queued check-offs until after login; logging out clears the stored list and the queue.
- Adding items and the other pages say in plain words that they need network.
- The service worker caches the app shell only; a new deploy shows on the next open with network, never mixed with the old one.
- The five checks pass in the container; no extraction eval (no prompt, model or LLM schema change).

Tests: red first for each rule.

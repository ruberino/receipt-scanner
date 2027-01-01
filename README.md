# Kvitteringer

Licensed under the MIT License, see LICENSE.

A household grocery receipt tracker.
See `docs/architecture.md` for the full design and `docs/adr/` for the decisions behind it.
`docs/tasks.md` holds the ordered implementation tasks.

## Checks

The five checks that define "done" run in a container built from this repository, not on a host toolchain:

```
docker compose -f docker-compose.checks.yml run --build --rm checks
```

That runs `lint`, `typecheck`, `test`, `build` and `format:check` — every one of them, even after an earlier one fails — prints a block naming each result, and exits non-zero if any failed.
Adding a path runs vitest on that file alone:

```
docker compose -f docker-compose.checks.yml run --build --rm checks test/server/receipts.test.ts
```

`npm ci` is cached on `package-lock.json`, so a re-run with an unchanged lockfile does not reinstall; the checks themselves are never a build layer, so no run can inherit a cached pass from an older source tree.
CI runs the same command.

## Run locally

Requires Node.js 22 or later and npm 12 or later (`npm install -g npm@12`; on a Node older than 22.22.2 or 24.15 run `npx npm@12 ci` instead, or update Node).
`better-sqlite3` ships prebuilt binaries and needs no compiler, but only npm 12+ skips the package's `node-gyp rebuild` attempt by default; on npm <12 a clean `npm ci`/`npm install` fails on a machine without Python, even though the module would have worked from the prebuild.

```
npm install
cp .env.example .env   # fill in APP_PASSWORD, SESSION_SECRET, MOONSHOT_API_KEY
npm run dev
```

This starts the Vite dev server (client) and the Fastify server (API) together; the client proxies `/api` to the server.
`npm install` also installs a git hook that refuses commits made directly on `main`.

## Scripts

| Command                                                               | What it does                                                                                                         |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                                                         | Client and server in watch mode.                                                                                     |
| `docker compose -f docker-compose.checks.yml run --build --rm checks` | The five checks in the image; this is what "done" means.                                                             |
| `npm run build`                                                       | Production client bundle to `dist/client`.                                                                           |
| `npm start`                                                           | Runs the server with `tsx` (production entry point).                                                                 |
| `npm run lint`                                                        | ESLint over the whole project.                                                                                       |
| `npm run typecheck`                                                   | `tsc --noEmit` for the client and server tsconfigs.                                                                  |
| `npm test`                                                            | Vitest unit and API tests (no network, no cost).                                                                     |
| `npm run format`                                                      | Prettier over the project (`format:check` only reports); `docs/` is excluded on purpose.                             |
| `npm run db:generate`                                                 | Generates a Drizzle migration under `drizzle/` from `src/server/db/schema.ts`.                                       |
| `npm run eval:extraction`                                             | Runs real receipts through the configured LLM provider and scores extraction quality (costs money, never run in CI). |
| `npm run eval:bootstrap -- <photo>`                                   | Drafts an `.expected.json` for one receipt photo from a real extraction (see `eval/README.md`).                      |

## Deploy

`Dockerfile` builds the production image: a multi-stage build compiles the client, copies the Litestream binary from `litestream/litestream:0.3.13`, and runs on `node:22-alpine`.
See `docs/architecture.md` section 13 and ADR-0011 for the full design.

Run the production image locally:

```bash
cp .env.example .env
# edit .env and set APP_PASSWORD, SESSION_SECRET, MOONSHOT_API_KEY, and (optionally) the LITESTREAM_* variables
docker compose up --build
```

The app is reachable at `http://localhost:8080`, and `/api/health` returns 200.
Without `LITESTREAM_BUCKET` set, the container starts and logs a warning that data is lost on restart; with it set, `start.sh` restores from the replica on boot and replicates continuously.

### Running it at home

`docker compose up -d` starts everything, and it all runs only while the compose project does.
The containers restart by themselves after a reboot once Docker is running, until `docker compose stop`.
Rebuild after an update with `docker compose up -d --build`.
When you run the image like this, set `NODE_ENV=production` in `.env` (or remove the line), or the client is not served.
Without Litestream the data lives in the `data` volume and survives restarts and rebuilds.

**Daily copies.** The `backup` service writes `./backups/receipt-scanner-YYYY-MM-DD.db` at 20:00 Europe/Oslo, and at start if today has none.
Each copy passes SQLite's integrity check before it gets that name, and the 30 newest are kept.
The files hold the household's private data and sit on the same disk as the app, so copy them elsewhere too.
`docker compose logs backup` shows failed copies.

On Linux the service runs as user 1000, so create the folder before the first start and let that user write to it:

```bash
mkdir -p backups && sudo chown 1000:1000 backups
```

Docker Desktop on Windows needs nothing.

To put a copy back, stop the app and let SQLite write the copy over the database.
Do not copy the file by hand: a leftover `-wal` file from the old database would damage it.

```bash
docker compose stop
docker compose run --rm --no-deps backup node -e "require('better-sqlite3')('/backups/receipt-scanner-YYYY-MM-DD.db').backup('/data/receipt-scanner.db').then(() => console.log('restored'))"
docker compose up -d
```

**Public address.** For a fixed HTTPS address through [ngrok](https://ngrok.com), set these in `.env` and run `docker compose up -d` again:

```bash
COMPOSE_PROFILES=tunnel
NGROK_AUTHTOKEN=...
NGROK_DOMAIN=your-name.ngrok-free.app
```

The address is reachable by anyone, so use a strong `APP_PASSWORD`.
Removing the profile from `.env` does not stop a tunnel that is already running: run `docker compose --profile tunnel stop tunnel` first.

### Fetch receipts automatically

An optional service can fetch new receipts from Trumf (kiwi.no) and Oda every Sunday at 18:00, and on start when the last complete fetch is more than seven days old (ADR-0028).
It runs only while the compose project runs, and nothing is installed on the host.

1. Set `COMPOSE_PROFILES=fetch` in `.env`, or `COMPOSE_PROFILES=fetch,tunnel` to keep the public address too.
2. Run `docker compose up -d --build`.
3. Open <http://127.0.0.1:6080>. When a shop needs a login, the page shows the service's browser: log in to each shop in its tab. The fetch goes on by itself.

The login is kept in the `fetcher` volume, so it is only needed again when the shop ends the session.
`Hent nå` on the same page fetches at once, and `FETCH_SCHEDULE` changes the time (`sun 18:00`).
The page answers on this machine only.
A shop that shows a bot check is left alone, and the page says so.

### Restore drill

Repeat this after any change to `start.sh` or `litestream.yml` (ADR-0011).
It runs against a local MinIO started from `docker-compose.drill.yml`, never against the real bucket.

```bash
docker compose -f docker-compose.drill.yml up --build -d
# log in, upload a couple of receipts, create a product, create a shopping list and add an item
docker compose -f docker-compose.drill.yml down
docker volume rm receipt-scanner_app-data
docker compose -f docker-compose.drill.yml up -d
# check http://localhost:8080/api/health and that the receipts, product and list are back
docker compose -f docker-compose.drill.yml down -v
```

See `docs/reviews/T21-drill.md` for the last recorded run.

### Render

`render.yaml` declares one `web` service, `runtime: docker`, `plan: free`, `healthCheckPath: /api/health`.
Creating the service and setting `APP_PASSWORD`, `SESSION_SECRET`, `MOONSHOT_API_KEY`, `XAI_API_KEY` and the four `LITESTREAM_*` secrets is a manual step in the Render dashboard; the blueprint marks them `sync: false` for exactly that reason. Only the active `LLM_PROVIDER`'s key needs a real value (ADR-0015).

## Dependency notes

Versions are pinned exactly at the newest stable release; see `docs/architecture.md` section 3 for the policy and its exceptions (peer conflicts, a different Node major, config-only-passable checks, pre-releases).
`typescript` stays on 5.9.3 because `typescript-eslint` 8.69.0's peer range is `>=4.8.4 <6.1.0`; `vite` stays on 7.x because `@vitejs/plugin-react` 6.x requires Vite's Rolldown-based toolchain (`oxc-transform-react`, `@rolldown/plugin-babel`, `babel-plugin-react-compiler`), not a config-only upgrade.
Extraction uses JSON mode with the app's own zod schemas (ADR-0003), never the SDK's `openai/helpers/zod`; ESLint rejects that import regardless of the SDK version.

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — system design, domain model, API contract.
- [`docs/adr/`](docs/adr/) — architecture decision records; read before changing anything they cover.
- [`docs/tasks.md`](docs/tasks.md) — the ordered task list this app is built from.
- [`AGENTS.md`](AGENTS.md) — conventions every task follows.

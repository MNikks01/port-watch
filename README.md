# Port Watch

An Indian exporter's cargo is booked on a ship, and the ship waits at anchor off Mundra for two days before it berths. Port Watch reads AIS positions, turns them into port calls (arrived, waiting, alongside, gone) for eight Indian container and cargo ports, and forecasts the wait for a ship arriving now. Forwarders get a dashboard and an alert, by webhook, when a port's expected wait or one of their own ships' wait passes their limit.

![port-watch demo](docs/demo.gif)

## Features

- **AIS ingest:** the feed posts decoded position reports (`mmsi`, time, position, speed, and the name and type when it has them) in batches of up to 1,000, with its own token. A report sent twice is stored once.
- **Port calls:** each port is two circles around its terminals: the berth zone, and the anchorage around it. A ship that slows below 2 knots in the anchorage starts **waiting**; one that reaches the berth zone is **alongside**; one that leaves both has **departed**. Reports are applied in time order per ship, and a late report never moves a ship backwards. A ship that sends nothing for 48 hours is closed as gone.
- **Forecast:** for each port, every minute, the expected wait for a ship arriving now, with a likely range. It blends two views: the queue (ships waiting, divided by the port's berthings per hour over the last 48 hours, as in Little's law) and the median wait of the last 7 days, 60 to 40. Under 12 h is normal, 12 to 36 h busy, over 36 h congested.
- **Outlook note:** two sentences for exporters per port. With `ANTHROPIC_API_KEY`, Claude writes it from the port's figures only (no ship names), at most hourly or when the level changes; without a key, or when Claude fails, rules write it.
- **Watches and alerts:** watch a port's expected wait, or one ship's time at anchor, against a limit in hours. An alert opens when the limit is passed, with the ship's expected berthing time at the port's pace, and resolves when the wait drops 10% below the limit or the ship berths. Each is posted to the webhook when it opens and when it resolves.

| Endpoint                              | Auth         | Purpose                                                                                       |
| ------------------------------------- | ------------ | --------------------------------------------------------------------------------------------- |
| `POST /v1/positions`                  | ingest token | `{positions: [{mmsi, ts, lat, lon, sog, name?, shipType?}]}`, up to 1,000. 202 with counts    |
| `GET /v1/ports`                       | API key      | Every port: waiting, alongside, berthings in 48 h, forecast and range, level, outlook note    |
| `GET /v1/ports/:code`                 | API key      | One port (UN/LOCODE): latest numbers, note, daily median waits, hourly trend, queue at anchor |
| `GET /v1/vessels/:mmsi`               | API key      | A ship's last position and its last 20 port calls with waits                                  |
| `GET`, `POST /v1/watches`             | API key      | Watches; add `{kind: port, portCode}` or `{kind: vessel, mmsi}` with `thresholdHours, label`  |
| `DELETE /v1/watches/:id`              | API key      | Stop watching (its alerts go with it)                                                         |
| `GET /v1/alerts?status&limit&before`  | API key      | Open or resolved alerts, newest first; `before` is the cursor from `next`                     |
| `GET`, `PUT /v1/settings`             | API key      | Webhook URL. A new URL gets a new signing secret, shown once                                  |
| `GET /healthz`, `/readyz`, `/metrics` | no           | Liveness, readiness (Postgres; fails while draining), Prometheus                              |

Each API key is one forwarder or exporter and sees only its own watches and alerts; another key's return 404. Port data is shared. `POST /v1/watches` takes an `Idempotency-Key`, and a second watch on the same port or ship is a 409.

**Webhook:** `POST` with `{type: "alert.opened" or "alert.resolved", alert: {id, watchId, label, kind, port, mmsi, hours, message, openedAt, resolvedAt}}`. `x-port-watch-signature: t=<unix>,v1=<hex>` is an HMAC-SHA256 of `<t>.<body>` with the secret; refuse old `t` values. A failed delivery is retried up to 6 times with backoff, with the same `x-port-watch-delivery` id, so drop repeats by it.

**Frontend:** built, because the dashboard is the product: a map and a table of ports by expected wait, a page per port with its note, a chart of daily median waits, the waiting trend and the queue, and pages for watches and alerts. The Next.js app calls the API server-side with one API key, which never reaches the browser. It has no login of its own: deploy it behind SSO or a VPN.

## Run

```bash
cp .env.example .env                          # set POSTGRES_PASSWORD and INGEST_TOKEN
docker compose up -d --build --wait           # postgres, api on :3000, worker, web on :3001
docker compose exec api node dist/keys.js web # prints an API key once: put it in .env as WEB_API_KEY
docker compose up -d --wait web
```

Then point an AIS feed at `POST /v1/positions` with `INGEST_TOKEN`. To try it without one, the demo adds a simulator that posts 14 days of made-up traffic (853 fictional ships; their MMSIs start with 1, which no country uses) and a webhook receiver at `http://hook:8080/hook`:

```bash
export COMPOSE_FILE=docker-compose.yml:docker-compose.demo.yml
docker compose up -d --build --wait
docker compose --profile seed run --rm simulator       # 5,143 positions
docker compose exec api node dist/backfill.js 168      # hourly snapshots for the trend charts
scripts/smoke.sh http://localhost:3000 "$(docker compose exec -T api node dist/keys.js smoke)" "$INGEST_TOKEN"
```

The demo lets the worker call plain-http, private addresses (`ALLOW_PRIVATE_URLS=true`), so never use it in production.

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install && pnpm lint && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test  # integration tests skip without it
cd apps/web && pnpm e2e                                                      # Playwright, against the demo stack
```

## Tech

```
apps/api/   Express 5: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, Anthropic SDK
  src/modules/ports/     geo.ts, calls.ts (the port-call state machine), forecast.ts, watch.ts (alert decisions),
                         outlook.ts (rules and Claude), service.ts (one statistics pass), repository, routes (ingest, reads)
  src/modules/alerts/    watches, alerts, webhook.ts (signed deliveries)
  src/modules/settings/, auth/, health/
  src/lib/safe-http.ts   the only way out: HTTPS, public addresses, no redirects, time and size limits
  src/worker.ts          positions to port calls, statistics and alerts, deliveries, pruning
  src/backfill.ts        rebuilds hourly snapshots from the stored port calls
  demo/                  simulate.mjs (seeded AIS traffic), hook.mjs (webhook receiver)
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4), server-rendered SVG map and charts; writes via server actions
ops/prometheus/  scrape config, p95/p99 recording rules, alerts
scripts/    smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`, and typescript-eslint's type-checked rules. Every SQL query has a typed row. zod validates env, every AIS report (a 9-digit MMSI, a real position, speed up to 102.2 knots: AIS's 102.3 means "unknown"), requests, Claude's answers and every API response the web app reads.

**Operations:**

- **Processing:** positions are stored as they come and turned into port calls by the worker in id order, in batches of 5,000 in one transaction. A cursor row, locked with `SKIP LOCKED`, keeps two workers from processing the same batch. One statistics pass runs per interval across all workers (a lease row), and the partial unique index on open alerts means two passes at once still open one alert.
- **Exactly once where it matters:** a report is stored once (unique ship and time), a ship has one open call (partial unique index), a watch one open alert, and an alert one delivery per event, each in the transaction that makes it.
- **Retention:** raw positions are deleted after 14 days (`POSITION_RETENTION_DAYS`), never before they are processed; port calls are kept, and snapshots for 30 days.
- **Failures:** every call out has a time limit. Claude is retried by the SDK on overload and timeouts, then the rules write the note. A webhook is retried on 5xx, 429 and timeouts, 6 times in all.
- **Database pool:** `DB_POOL_MAX` is 10 for the API and 5 for the worker. Keep API replicas × 10 + worker replicas × 5 below Postgres `max_connections` (100 by default).
- **Shutdown:** SIGTERM fails readiness, drains requests, lets running deliveries finish, then closes the pool under `SHUTDOWN_TIMEOUT_MS`. `docker compose stop` exits 0 for every service.
- **What to watch:** `ops/prometheus/alerts.yml` covers the API or worker down, 5xx rate, p99 latency, readiness, a stalled worker, statistics not recomputed for 10 minutes (forecasts are stale), the AIS feed silent for 30 minutes, work piling up, webhooks failing and Claude failing. Each port's forecast is the `port_forecast_wait_hours` gauge. `docker compose --profile monitoring up` starts Prometheus on :9090. Errors go to Sentry when `SENTRY_DSN` is set.
- **Rollback:** images are tagged with the git SHA, so a rollback redeploys the previous tag. Migrations only add (expand, then contract in a later release), so the previous image still runs.
- **Backups:** `backup.sh` and `restore.sh` use `pg_dump` and `pg_restore`. `backup-restore-test.sh` restores into a scratch database and compares row counts.

**Security:** the AIS feed has its own token, compared by hash in constant time, and an API key cannot post positions nor the token read data. The webhook is a URL that a customer types: it must be HTTPS without credentials and resolve to a public address, checked when saved and again inside the DNS lookup of every connection (DNS rebinding); redirects are never followed. Ship names come from AIS and are shown as text. Claude gets only the figures this service computed. API keys are random, stored as SHA-256 hashes and shown once. Rate limits apply per IP, per key for new watches and webhook changes, and separately for the feed's address. CORS allows only `CORS_ORIGINS` (none by default). Credential headers stay out of the logs, and clients never see 5xx details. Containers run as non-root, read-only, with all capabilities dropped. `.trivyignore` lists two busybox findings that had no published fix, with an expiry date.

**Measured** (API and worker on the host, Postgres in Docker, MacBook, k6 for 45 s): the demo's 14 days of traffic plus 1,000,000 older positions, 1,000 watches and 20,000 resolved alerts. 30 forwarders read the port list, a port page, two pages of alerts and their watches, while the feed posts 100 positions ten times a second and 2 watches are added per second. That is 78,966 requests at 1,755 req/s with 0 failures. p95 was 26 ms for the port list, 38 ms for a port page, 26 ms for alerts, 27 ms for watches, 77 ms for a batch of 100 positions and 49 ms for a new watch. The worker kept up: no positions were waiting when the run ended. Each hot query is an index scan under 0.5 ms (`EXPLAIN ANALYZE`).

## Tradeoffs

- **Not run live:** no real AIS feed was connected; the traffic is simulated and the port circles are approximate terminal centres with set radii. Real ports need zones drawn per terminal (polygons, PostGIS) and anchorages that differ by cargo. Claude was tested against a stand-in, so its notes on real numbers are unproven.
- **The forecast is simple on purpose:** a queue model blended with last week's median. It knows nothing of berth windows, vessel size, cargo type, tides, weather or holidays, and it was not back-tested against real berthing times.
- **Arrival order:** the queue and the expected berthing times assume first come, first served at the port's recent pace. Real ports berth by window and priority.
- **Eight ports, fixed in a migration:** no API to add or change a port.
- **No Kafka, Redis or BullMQ:** Postgres takes ingest at about 1,000 positions a second here, and its tables are the queue. A national feed (hundreds of thousands of ships) needs a stream (Kafka) in front and positions partitioned by time.
- **Webhook only:** no email, WhatsApp or Slack alerts yet; a webhook can feed any of them.
- **No pgvector:** nothing here is searched by meaning.

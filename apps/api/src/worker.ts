import { createServer } from "node:http";
import pino from "pino";
import { loadConfig } from "./config.js";
import { initErrorTracking } from "./lib/errors.js";
import { closeServer, installShutdown } from "./lib/lifecycle.js";
import { createMetrics } from "./lib/metrics.js";
import { migrate } from "./lib/migrate.js";
import { createPool } from "./lib/pool.js";
import { AlertRepository } from "./modules/alerts/repository.js";
import { deliver } from "./modules/alerts/webhook.js";
import { ClaudeOutlook, noOutlook } from "./modules/ports/outlook.js";
import { PortRepository } from "./modules/ports/repository.js";
import { recompute } from "./modules/ports/service.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
initErrorTracking({ dsn: config.SENTRY_DSN, environment: config.APP_ENV, release: config.GIT_SHA });
const pool = createPool(config, log, "port-watch-worker");
await migrate(pool);
const metrics = createMetrics();
const stop = new AbortController();
const ports = new PortRepository(pool);
const alerts = new AlertRepository(pool);
const outlook = config.ANTHROPIC_API_KEY
  ? new ClaudeOutlook(config.ANTHROPIC_API_KEY, config.MODEL, config.LLM_TIMEOUT_MS, config.ANTHROPIC_BASE_URL)
  : noOutlook;
if (!outlook.enabled) log.warn("ANTHROPIC_API_KEY is not set: port notes are written by rules");
const fetch = { timeoutMs: config.FETCH_TIMEOUT_MS, allowPrivate: config.ALLOW_PRIVATE_URLS };
const deliveryDeps = { repo: alerts, metrics, log, fetch };
const statsDeps = { ports, alerts, outlook, metrics, log, outlookEveryMs: config.OUTLOOK_INTERVAL_MS, signal: stop.signal };
const deliveryLeaseMs = config.FETCH_TIMEOUT_MS + 30_000;

let lastLoop = Date.now();

const health = createServer((req, res) => {
  void (async () => {
    if (req.url === "/metrics") {
      res.writeHead(200, { "content-type": metrics.registry.contentType }).end(await metrics.registry.metrics());
      return;
    }
    if (req.url !== "/healthz") return void res.writeHead(404).end();
    // Unhealthy if the loop has not polled for two minutes (a stats pass with model calls can take a while).
    const stalled = Date.now() - lastLoop > Math.max(120_000, config.POLL_INTERVAL_MS * 20);
    res.writeHead(stalled ? 503 : 200, { "content-type": "application/json" }).end(JSON.stringify({ status: stalled ? "stalled" : "ok" }));
  })();
});
health.on("error", (err) => {
  log.fatal({ err }, "worker health server failed to start");
  process.exit(1);
});
health.listen(config.WORKER_PORT, config.HOST);

const inFlight = new Set<Promise<void>>();
let loopDone: Promise<void> = Promise.resolve();
installShutdown(log, config.SHUTDOWN_TIMEOUT_MS, [
  // Stop claiming and let in-flight work finish; an interrupted delivery is claimed again when its lease runs out.
  async () => {
    stop.abort();
    await loopDone;
    await Promise.allSettled(inFlight);
  },
  () => closeServer(health),
  () => pool.end(),
]);

function start(p: Promise<void>, what: object) {
  const tracked = p
    .catch((err: unknown) => log.error({ err, ...what }, "job failed; it is retried after its lease"))
    .finally(() => {
      inFlight.delete(tracked);
      wake();
    });
  inFlight.add(tracked);
}

let wake = () => {};
let lastBacklog = 0;
let lastPrune = 0;

async function tick() {
  let claimed = 0;
  const free = () => config.WORKER_CONCURRENCY - inFlight.size;
  for (const j of free() > 0 ? await alerts.claimDeliveries(free(), deliveryLeaseMs) : []) {
    start(deliver(j, deliveryDeps), { deliveryId: j.id });
    claimed++;
  }
  // Positions become port calls in order, one batch per tick; the cursor's row lock keeps two workers apart.
  const done = await ports.process(await ports.ports(), config.PROCESS_BATCH);
  if (done.positions > 0) {
    metrics.calls.inc({ event: "arrived" }, done.arrived);
    metrics.calls.inc({ event: "berthed" }, done.berthed);
    metrics.calls.inc({ event: "departed" }, done.departed);
    claimed++;
  }
  if (!stop.signal.aborted && (await ports.claimStats(config.STATS_INTERVAL_MS))) {
    const r = await recompute(statsDeps);
    if (r.opened || r.resolved) log.info(r, "alerts changed");
  }
  if (Date.now() - lastPrune >= 3_600_000) {
    lastPrune = Date.now();
    const pruned = await ports.prune(new Date(), config.POSITION_RETENTION_DAYS);
    if (pruned.positions || pruned.snapshots) log.info(pruned, "pruned old positions and snapshots");
  }
  if (Date.now() - lastBacklog >= config.POLL_INTERVAL_MS) {
    lastBacklog = Date.now();
    const [positions, deliveries] = await Promise.all([ports.backlog(), alerts.deliveryBacklog()]);
    metrics.queueBacklog.set({ queue: "positions" }, positions);
    metrics.queueBacklog.set({ queue: "deliveries" }, deliveries);
  }
  return claimed;
}

async function loop() {
  while (!stop.signal.aborted) {
    let claimed = 0;
    try {
      claimed = await tick();
    } catch (err) {
      log.error({ err }, "worker tick failed");
    }
    lastLoop = Date.now();
    metrics.workerLastLoop.set(lastLoop / 1000);
    if (claimed > 0 && inFlight.size < config.WORKER_CONCURRENCY) continue;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stop.signal.removeEventListener("abort", done);
        wake = () => {};
        resolve();
      };
      const timer = setTimeout(done, config.POLL_INTERVAL_MS);
      stop.signal.addEventListener("abort", done);
      wake = done;
    });
  }
}

loopDone = loop();
await loopDone;

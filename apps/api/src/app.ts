import type pg from "pg";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { idempotency } from "./lib/idempotency.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { AlertRepository } from "./modules/alerts/repository.js";
import { alertRoutes } from "./modules/alerts/routes.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { healthRoutes } from "./modules/health/routes.js";
import { PortRepository } from "./modules/ports/repository.js";
import { ingestAuth, ingestRoutes, portRoutes } from "./modules/ports/routes.js";
import { SettingsRepository } from "./modules/settings/repository.js";

export interface AppDeps {
  config: Config;
  pool: pg.Pool;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
  now?: () => Date;
}

/** Composition root: wires modules together. HTTP lives in routes, logic in services, SQL in repositories. */
export function buildApp({ config, pool, metrics = createMetrics(), isShuttingDown = () => false, now }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
  });
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  // Per key, on writes: creating watches and changing the webhook.
  const limit = perMinute(config.WRITE_RATE_LIMIT_PER_MINUTE, (_req, res) => `key:${res.locals.apiKeyId}`);

  app.use(healthRoutes({ metrics, isShuttingDown, ping: () => pool.query("SELECT 1") }));
  const ports = new PortRepository(pool);
  app.use(
    ingestRoutes({ repo: ports, ingest: ingestAuth(config.INGEST_TOKEN), limit: perMinute(config.INGEST_RATE_LIMIT_PER_MINUTE), metrics }),
  );
  app.use(perMinute(config.RATE_LIMIT_PER_MINUTE));
  app.use(portRoutes({ repo: ports, authenticate, ...(now ? { now } : {}) }));
  app.use(
    alertRoutes({
      repo: new AlertRepository(pool),
      settings: new SettingsRepository(pool),
      authenticate,
      limit,
      idempotent: idempotency(pool),
      allowPrivate: config.ALLOW_PRIVATE_URLS,
    }),
  );
  return finish(app);
}

import { createHash, timingSafeEqual } from "node:crypto";
import express, { Router, type RequestHandler } from "express";
import type { Metrics } from "../../lib/metrics.js";
import { expectedBerthAt } from "./forecast.js";
import type { PortRepository } from "./repository.js";
import { IngestBody, PortParams, PortSummary, VesselParams } from "./schemas.js";

const sha256 = (s: string) => createHash("sha256").update(s).digest();

/** The feed's token is compared by hash, in constant time, so neither its length nor its bytes leak through timing. */
export function ingestAuth(token: string | undefined): RequestHandler {
  const want = token ? sha256(token) : undefined;
  return (req, res, next) => {
    if (!want) return void res.status(503).json({ error: "Ingest is not configured" });
    const got = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!got || !timingSafeEqual(sha256(got), want)) return void res.status(401).json({ error: "Missing or invalid ingest token" });
    next();
  };
}

/** POST /v1/positions, for the AIS feed. Mounted ahead of the per-IP limit: the feed posts in bulk from one address. */
export function ingestRoutes(deps: { repo: PortRepository; ingest: RequestHandler; limit: RequestHandler; metrics: Metrics }): Router {
  const router = Router();
  router.post("/v1/positions", deps.limit, deps.ingest, express.json({ limit: "512kb" }), async (req, res) => {
    const { positions } = IngestBody.parse(req.body);
    const r = await deps.repo.ingest(positions);
    deps.metrics.positions.inc({ outcome: "stored" }, r.accepted);
    deps.metrics.positions.inc({ outcome: "duplicate" }, r.duplicates);
    res.status(202).json(r);
  });
  return router;
}

export function portRoutes(deps: { repo: PortRepository; authenticate: RequestHandler; now?: () => Date }): Router {
  const { repo, authenticate } = deps;
  const now = deps.now ?? (() => new Date());
  const router = Router();

  router.get("/v1/ports", authenticate, async (_req, res) => {
    const [ports, latest, notes] = await Promise.all([repo.ports(), repo.latest(), repo.outlooks()]);
    res.json({
      ports: ports.map((p) => {
        const s = latest.get(p.id);
        const o = notes.get(p.id);
        return PortSummary.parse({
          code: p.code,
          name: p.name,
          lat: p.lat,
          lon: p.lon,
          waiting: s?.waiting ?? 0,
          berthed: s?.berthed ?? 0,
          berths48h: s?.berths48h ?? 0,
          medianH: s?.medianH ?? null,
          p75H: s?.p75H ?? null,
          forecastH: s?.forecastH ?? null,
          lowH: s?.lowH ?? null,
          highH: s?.highH ?? null,
          level: s?.level ?? "unknown",
          updatedAt: s?.at ?? null,
          outlook: o?.text && o.by ? { text: o.text, by: o.by } : null,
        });
      }),
    });
  });

  router.get("/v1/ports/:code", authenticate, async (req, res) => {
    const { code } = PortParams.parse(req.params);
    const port = (await repo.ports()).find((p) => p.code === code);
    if (!port) return void res.status(404).json({ error: "Port not found" });
    const t = now();
    const [latest, notes, daily, series, queue] = await Promise.all([
      repo.latest(),
      repo.outlooks(),
      repo.dailyWaits(port.id, t, 14),
      repo.series(port.id, new Date(t.getTime() - 7 * 86_400_000)),
      repo.queue(port.id),
    ]);
    const s = latest.get(port.id);
    const o = notes.get(port.id);
    res.json({
      port: { code: port.code, name: port.name, lat: port.lat, lon: port.lon, berthKm: port.berthKm, anchorageKm: port.anchorageKm },
      latest: s ?? null,
      outlook: o?.text && o.by ? { text: o.text, by: o.by, at: o.at } : null,
      daily,
      // The trend chart reads one point per hour at most: snapshots run every minute.
      series: series
        .filter((p, i) => i === series.length - 1 || p.at.getUTCMinutes() === 0)
        .map((p) => ({ at: p.at, waiting: p.waiting, forecastH: p.forecastH })),
      queue: queue.map((q) => ({
        ...q,
        waitedH: Math.round(((t.getTime() - q.arrivedAt.getTime()) / 3_600_000) * 10) / 10,
        expectedBerthAt: expectedBerthAt(q.position, s?.berths48h ?? 0, t),
      })),
    });
  });

  router.get("/v1/vessels/:mmsi", authenticate, async (req, res) => {
    const v = await repo.vessel(VesselParams.parse(req.params).mmsi);
    if (!v) return void res.status(404).json({ error: "Vessel not found" });
    res.json(v);
  });
  return router;
}

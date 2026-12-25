import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { AlertRepository } from "../../src/modules/alerts/repository.js";
import { deliver, MAX_DELIVERY_ATTEMPTS } from "../../src/modules/alerts/webhook.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import { ClaudeOutlook, noOutlook, type OutlookWriter } from "../../src/modules/ports/outlook.js";
import { PortRepository } from "../../src/modules/ports/repository.js";
import { recompute } from "../../src/modules/ports/service.js";
import { fakeClaude } from "../fake-claude.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `portwatch_test_${process.pid}_${Date.now()}`;
const log = pino({ level: "silent" });
const TOKEN = "feed-token-0123456789abcdef";
// Top of an hour, so the hourly trend keeps the snapshot taken at NOW.
const NOW = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
const hoursFrom = (h: number, from = NOW) => new Date(from.getTime() + h * 3_600_000);

const BERTH = { lat: 18.951, lon: 72.951 };
const ANCHOR = { lat: 19.1, lon: 72.95 };
const SEA = { lat: 18.95, lon: 72.0 };
const pos = (mmsi: number, h: number, where: { lat: number; lon: number }, sog = 0.3, extra: object = {}) => ({
  mmsi,
  ts: hoursFrom(h).toISOString(),
  ...where,
  sog,
  ...extra,
});

/** Four finished calls that waited 10, 20, 30 and 40 h, and three ships at anchor now (arrived 30, 20 and 5 h ago). */
const history = () => [
  ...[10, 20, 30, 40].flatMap((wait, i) => {
    const mmsi = 419000100 + i;
    const berthed = -40 + i * 10;
    return [pos(mmsi, berthed - wait, ANCHOR, 0.3, { name: `PAST ${i}` }), pos(mmsi, berthed, BERTH, 0), pos(mmsi, berthed + 6, SEA, 13)];
  }),
  pos(419000001, -30, ANCHOR, 0.2, { name: "DEMO ONE", shipType: "Container" }),
  pos(419000002, -20, ANCHOR, 0.1, { name: "DEMO TWO" }),
  pos(419000003, -5, ANCHOR, 0.4, { name: "DEMO THREE" }),
];

describe.skipIf(!adminUrl)("port-watch (Postgres, stub webhook and Claude)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let stub: Server;
  let base = "";
  let app: ReturnType<typeof buildApp>;
  let build: (env?: Record<string, string>, isShuttingDown?: () => boolean, db?: pg.Pool) => ReturnType<typeof buildApp>;
  let key: string;
  let otherKey: string;
  const hook = { status: 200, calls: [] as { headers: Record<string, string | string[] | undefined>; body: string }[] };

  const send = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, k = key, headers: Record<string, string> = {}) =>
    inject(app, { method, url, headers: { authorization: `Bearer ${k}`, ...headers }, ...(payload ? { payload } : {}) });
  const feed = (positions: object[], token = TOKEN) =>
    inject(app, { method: "POST", url: "/v1/positions", headers: { authorization: `Bearer ${token}` }, payload: { positions } });
  const ports = () => new PortRepository(pool);
  const alerts = () => new AlertRepository(pool);
  const processAll = async () => {
    const list = await ports().ports();
    let n = 0;
    for (let r = await ports().process(list, 5); r.positions > 0; r = await ports().process(list, 5)) n += r.positions;
    return n;
  };
  const stats = (at = NOW, outlook: OutlookWriter = noOutlook, outlookEveryMs = 3_600_000) =>
    recompute({ ports: ports(), alerts: alerts(), outlook, metrics: createMetrics(), log, outlookEveryMs }, at);
  const deliverAll = async () => {
    for (const j of await alerts().claimDeliveries(20, 60_000))
      await deliver(j, {
        repo: alerts(),
        metrics: createMetrics(),
        log,
        fetch: { timeoutMs: 1_000, allowPrivate: true },
      });
  };
  const count = async (sql: string) => (await pool.query<{ n: number }>(sql)).rows[0]!.n;

  beforeAll(async () => {
    stub = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        hook.calls.push({ headers: req.headers, body });
        res.writeHead(hook.status).end();
      });
    });
    await new Promise<void>((done) => stub.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

    admin = new pg.Pool({ connectionString: adminUrl });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    pool.on("error", () => {});
    await Promise.all([migrate(pool), migrate(pool)]);
    build = (env = {}, isShuttingDown = () => false, db = pool) =>
      buildApp({
        config: loadConfig({
          DATABASE_URL: url.toString(),
          LOG_LEVEL: "silent",
          RATE_LIMIT_PER_MINUTE: "5000",
          ALLOW_PRIVATE_URLS: "true",
          INGEST_TOKEN: TOKEN,
          ...env,
        }),
        pool: db,
        metrics: createMetrics(),
        isShuttingDown,
        now: () => NOW,
      });
    app = build();
  });
  beforeEach(async () => {
    await pool.query(
      "TRUNCATE api_keys, settings, positions, vessels, port_calls, port_snapshots, watches, alerts, deliveries, idempotency_keys RESTART IDENTITY CASCADE",
    );
    await pool.query(
      "UPDATE ingest_cursor SET position_id = 0; UPDATE stats_lease SET next_at = now(); UPDATE ports SET outlook = NULL, outlook_by = NULL, outlook_at = NULL",
    );
    Object.assign(hook, { status: 200, calls: [] });
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("test");
    otherKey = await keys.create("other");
  });
  afterAll(async () => {
    await pool.end();
    await admin.query(`DROP DATABASE ${dbName} WITH (FORCE)`);
    await admin.end();
    await new Promise((done) => stub.close(done));
  });

  it("turns AIS positions into port calls, a wait forecast, alerts and signed webhooks, then resolves them", async () => {
    expect((await send("PUT", "/v1/settings", { webhookUrl: `${base}/hook` })).json().secret).toMatch(/^whsec_/);
    const secret = (await pool.query<{ s: string }>("SELECT webhook_secret AS s FROM settings")).rows[0]!.s;
    const port = await send("POST", "/v1/watches", { kind: "port", portCode: "INNSA", thresholdHours: 24, label: "JNPA exports" });
    expect(port.statusCode).toBe(201);
    expect(port.json()).toMatchObject({ kind: "port", port: { code: "INNSA" }, thresholdHours: 24, openAlertId: null });
    const ship = await send("POST", "/v1/watches", { kind: "vessel", mmsi: 419000001, thresholdHours: 24, label: "Booking 4471" });
    expect(ship.statusCode).toBe(201);

    expect((await feed(history())).json()).toEqual({ accepted: 15, duplicates: 0 });
    expect(await processAll()).toBe(15);
    expect(await count("SELECT count(*)::int AS n FROM port_calls WHERE status = 'departed'")).toBe(4);
    expect(await count("SELECT count(*)::int AS n FROM port_calls WHERE status = 'waiting'")).toBe(3);

    expect(await stats()).toEqual({ ports: 8, opened: 2, resolved: 0 });
    const summary = (await send("GET", "/v1/ports")).json() as { ports: { code: string }[] };
    expect(summary.ports).toHaveLength(8);
    expect(summary.ports.find((p) => p.code === "INNSA")).toEqual({
      code: "INNSA",
      name: "Nhava Sheva (JNPA)",
      lat: 18.95,
      lon: 72.95,
      waiting: 3,
      berthed: 0,
      berths48h: 4,
      medianH: 25,
      p75H: 32.5,
      forecastH: 31.6,
      lowH: 22.1,
      highH: 41.1,
      level: "busy",
      updatedAt: NOW.toISOString(),
      outlook: {
        by: "rules",
        text: "A ship arriving at Nhava Sheva (JNPA) now should wait about 32 h at anchor (likely 22 h to 41 h), with 3 ships in the queue. That is busy: build a day of slack into delivery dates.",
      },
    });
    expect(summary.ports.find((p) => p.code === "INMUN")).toMatchObject({ waiting: 0, forecastH: null, level: "unknown" });

    const detail = (await send("GET", "/v1/ports/INNSA")).json();
    expect(detail.queue.map((q: { name: string; position: number; waitedH: number }) => [q.name, q.position, q.waitedH])).toEqual([
      ["DEMO ONE", 1, 30],
      ["DEMO TWO", 2, 20],
      ["DEMO THREE", 3, 5],
    ]);
    expect(detail.queue[0].expectedBerthAt).toBe(hoursFrom(12).toISOString());
    expect(detail.daily.reduce((n: number, d: { ships: number }) => n + d.ships, 0)).toBe(4);
    expect(detail.series).toEqual([{ at: NOW.toISOString(), waiting: 3, forecastH: 31.6 }]);
    expect((await send("GET", "/v1/ports/XXXXX")).statusCode).toBe(404);

    const vessel = (await send("GET", "/v1/vessels/419000001")).json();
    expect(vessel).toMatchObject({
      name: "DEMO ONE",
      shipType: "Container",
      calls: [{ port: { code: "INNSA" }, status: "waiting", waitedH: null }],
    });
    expect((await send("GET", "/v1/vessels/419000999")).statusCode).toBe(404);

    const open = (await send("GET", "/v1/alerts")).json().alerts as { kind: string; message: string; hours: number }[];
    expect(open.map((a) => [a.kind, a.message])).toEqual([
      [
        "vessel",
        `DEMO ONE has waited 30 h at Nhava Sheva (JNPA), over your 24 h limit. Expected alongside around ${hoursFrom(12).toISOString().slice(0, 16).replace("T", " ")} UTC.`,
      ],
      ["port", "Expected wait at Nhava Sheva (JNPA) is 32 h (likely 22 h to 41 h), over your 24 h limit. 3 ships are waiting."],
    ]);
    expect((await send("GET", "/v1/watches")).json().watches.every((w: { openAlertId: number | null }) => w.openAlertId !== null)).toBe(
      true,
    );

    await deliverAll();
    expect(hook.calls).toHaveLength(2);
    for (const call of hook.calls) {
      const [t, v1] = String(call.headers["x-port-watch-signature"])
        .split(",")
        .map((p) => p.split("=")[1]);
      expect(v1).toBe(createHmac("sha256", secret).update(`${t}.${call.body}`).digest("hex"));
      expect(JSON.parse(call.body).type).toBe("alert.opened");
    }

    // A second pass with nothing new changes nothing: no second alert, no second webhook.
    await pool.query("UPDATE stats_lease SET next_at = now()");
    expect(await stats()).toEqual({ ports: 8, opened: 0, resolved: 0 });

    // Two hours on, DEMO ONE and DEMO TWO are alongside: 6 berthings in 48 h and 1 ship waiting give 0.6 x 8 h + 0.4 x 25.5 h = 15 h.
    const later = hoursFrom(2);
    expect((await feed([pos(419000001, 1, BERTH, 0), pos(419000002, 1, BERTH, 0)])).json()).toEqual({ accepted: 2, duplicates: 0 });
    await processAll();
    expect(await stats(later)).toEqual({ ports: 8, opened: 0, resolved: 2 });
    expect((await send("GET", "/v1/alerts")).json().alerts).toEqual([]);
    expect((await send("GET", "/v1/alerts?status=resolved")).json().alerts).toHaveLength(2);
    expect((await pool.query("SELECT forecast_h FROM port_snapshots WHERE port_id = 1 ORDER BY at DESC LIMIT 1")).rows[0].forecast_h).toBe(
      15,
    );
    await deliverAll();
    expect(hook.calls.slice(2).map((c) => JSON.parse(c.body).type)).toEqual(["alert.resolved", "alert.resolved"]);
  });

  it("stores a report once, and a late report does not move a ship backwards", async () => {
    expect((await feed([pos(419000001, -10, ANCHOR, 0.2)])).json()).toEqual({ accepted: 1, duplicates: 0 });
    expect((await feed([pos(419000001, -10, ANCHOR, 0.2), pos(419000001, -2, BERTH, 0)])).json()).toEqual({ accepted: 1, duplicates: 1 });
    await processAll();
    // Arrives after the berthing report was processed, but was sent earlier: history only.
    await feed([pos(419000001, -6, SEA, 12)]);
    await processAll();
    expect((await pool.query("SELECT status, berthed_at FROM port_calls")).rows).toEqual([
      { status: "berthed", berthed_at: hoursFrom(-2) },
    ]);
  });

  it("never lets two workers process the same positions", async () => {
    await feed(history());
    const list = await ports().ports();
    const runs = await Promise.all(Array.from({ length: 4 }, () => ports().process(list, 100)));
    expect(runs.map((r) => r.positions).sort()).toEqual([0, 0, 0, 15]);
    expect(await count("SELECT count(*)::int AS n FROM port_calls")).toBe(7);
    // One statistics pass per interval, whoever asks.
    const claims = await Promise.all(Array.from({ length: 4 }, () => ports().claimStats(60_000)));
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it("closes the calls of ships gone quiet for two days, and prunes only processed positions", async () => {
    await feed([pos(419000001, -60, ANCHOR, 0.2), pos(419000002, -1, ANCHOR, 0.2)]);
    await processAll();
    await feed([pos(419000003, -400, ANCHOR, 0.2)]);
    expect(await ports().closeStale(NOW)).toBe(1);
    expect((await pool.query("SELECT mmsi::int, status FROM port_calls ORDER BY mmsi")).rows).toEqual([
      { mmsi: 419000001, status: "departed" },
      { mmsi: 419000002, status: "waiting" },
    ]);
    await pool.query("UPDATE positions SET ts = ts - interval '30 days' WHERE mmsi = 419000001");
    // 419000003's report is old but not yet processed, so it stays.
    expect(await ports().prune(NOW, 14)).toEqual({ positions: 1, snapshots: 0 });
    expect(await count("SELECT count(*)::int AS n FROM positions")).toBe(2);
  });

  it("writes the port note with Claude when a key is set, and falls back to rules when the call fails", async () => {
    await feed(history());
    await processAll();
    const claude = await fakeClaude([{ json: { outlook: "Waits at Nhava Sheva are about 32 h. Book a day of slack." } }, { status: 400 }]);
    const writer = new ClaudeOutlook("test-key", "claude-test", 2_000, claude.url);
    try {
      await stats(NOW, writer);
      expect((await send("GET", "/v1/ports")).json().ports[0].outlook).toEqual({
        by: "claude",
        text: "Waits at Nhava Sheva are about 32 h. Book a day of slack.",
      });
      // Only the port with a forecast is written about, and only from figures: no ship names reach the model.
      expect(claude.sent).toHaveLength(1);
      expect(claude.sent[0]!.content).toContain('"forecastH":31.6');
      expect(claude.sent[0]!.content).not.toContain("DEMO");
      await pool.query("UPDATE stats_lease SET next_at = now()");
      await stats(NOW, writer);
      expect(claude.sent).toHaveLength(1);
      await stats(NOW, writer, 0);
      expect(claude.sent).toHaveLength(2);
      expect((await send("GET", "/v1/ports")).json().ports[0].outlook.by).toBe("rules");
    } finally {
      await claude.close();
    }
  });

  it("retries a failing webhook, then gives up; without a webhook nothing is queued", async () => {
    await send("POST", "/v1/watches", { kind: "port", portCode: "INNSA", thresholdHours: 10, label: "JNPA" });
    await feed(history());
    await processAll();
    await stats();
    expect(await count("SELECT count(*)::int AS n FROM deliveries")).toBe(0);

    await send("PUT", "/v1/settings", { webhookUrl: `${base}/hook` });
    await send("POST", "/v1/watches", { kind: "vessel", mmsi: 419000001, thresholdHours: 10, label: "Booking" });
    hook.status = 500;
    await stats();
    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS; i++) {
      await pool.query("UPDATE deliveries SET run_after = now()");
      await deliverAll();
    }
    expect(hook.calls).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    expect(new Set(hook.calls.map((h) => h.headers["x-port-watch-delivery"])).size).toBe(1);
    expect((await pool.query("SELECT status, error FROM deliveries")).rows).toEqual([{ status: "failed", error: "answered 500" }]);
  });

  it("guards ingest with its own token, and the rest with API keys", async () => {
    expect((await feed([pos(419000001, -1, ANCHOR)], "wrong-token-0123456789abcd")).statusCode).toBe(401);
    expect((await inject(app, { method: "POST", url: "/v1/positions", payload: { positions: [] } })).statusCode).toBe(401);
    expect((await feed([pos(419000001, -1, ANCHOR)], key)).statusCode).toBe(401);
    const off = build({ INGEST_TOKEN: "" });
    expect(
      (await inject(off, { method: "POST", url: "/v1/positions", headers: { authorization: `Bearer ${TOKEN}` }, payload: {} })).statusCode,
    ).toBe(503);
    for (const url of ["/v1/ports", "/v1/ports/INNSA", "/v1/vessels/419000001", "/v1/watches", "/v1/alerts", "/v1/settings"])
      expect((await inject(app, url)).statusCode).toBe(401);
    expect((await send("GET", "/v1/ports", undefined, TOKEN)).statusCode).toBe(401);
  });

  it("validates input", async () => {
    const bad = async (p: object) => (await feed([{ ...pos(419000001, -1, ANCHOR), ...p }])).statusCode;
    expect(await bad({ mmsi: 1234 })).toBe(400);
    expect(await bad({ lat: 91 })).toBe(400);
    expect(await bad({ sog: 102.3 })).toBe(400);
    expect(await bad({ ts: "yesterday" })).toBe(400);
    expect(await bad({ name: "two\nlines" })).toBe(400);
    expect((await feed([])).statusCode).toBe(400);
    expect((await feed(Array.from({ length: 1001 }, (_, i) => pos(419000001, -i / 100, ANCHOR)))).statusCode).toBe(400);
    expect((await send("GET", "/v1/ports/innsa")).statusCode).toBe(400);
    expect((await send("GET", "/v1/vessels/12")).statusCode).toBe(400);
    expect((await send("POST", "/v1/watches", { kind: "port", portCode: "INNSA", thresholdHours: 0, label: "x" })).statusCode).toBe(400);
    expect((await send("POST", "/v1/watches", { kind: "ship", mmsi: 419000001, thresholdHours: 5, label: "x" })).statusCode).toBe(400);
    expect((await send("POST", "/v1/watches", { kind: "port", portCode: "ZZZZZ", thresholdHours: 5, label: "x" })).statusCode).toBe(422);
    expect((await send("GET", "/v1/alerts?status=all")).statusCode).toBe(400);
    expect((await send("GET", "/v1/watches?limit=500")).statusCode).toBe(400);
  });

  it("keeps each key to its own watches and alerts", async () => {
    const w = (await send("POST", "/v1/watches", { kind: "port", portCode: "INNSA", thresholdHours: 10, label: "JNPA" })).json();
    await feed(history());
    await processAll();
    await stats();
    expect((await send("GET", "/v1/alerts")).json().alerts).toHaveLength(1);
    expect((await send("GET", "/v1/alerts", undefined, otherKey)).json().alerts).toEqual([]);
    expect((await send("GET", "/v1/watches", undefined, otherKey)).json().watches).toEqual([]);
    expect((await send("DELETE", `/v1/watches/${w.id}`, undefined, otherKey)).statusCode).toBe(404);
    expect((await send("DELETE", `/v1/watches/${w.id}`)).statusCode).toBe(204);
    // Deleting a watch takes its alerts with it.
    expect((await send("GET", "/v1/alerts")).json().alerts).toEqual([]);
  });

  it("handles duplicate watches, Idempotency-Key retries and concurrent creates", async () => {
    const body = { kind: "vessel", mmsi: 419000001, thresholdHours: 12, label: "Booking" };
    const first = await send("POST", "/v1/watches", body, key, { "idempotency-key": "watch-create-1" });
    const replay = await send("POST", "/v1/watches", body, key, { "idempotency-key": "watch-create-1" });
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(first.json());
    expect((await send("POST", "/v1/watches", { ...body, label: "other" }, key, { "idempotency-key": "watch-create-1" })).statusCode).toBe(
      422,
    );
    expect((await send("POST", "/v1/watches", body)).statusCode).toBe(409);
    const racing = await Promise.all(Array.from({ length: 5 }, () => send("POST", "/v1/watches", { ...body, mmsi: 419000002 })));
    expect(racing.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409, 409]);
    // The same ship for another key is fine.
    expect((await send("POST", "/v1/watches", body, otherKey)).statusCode).toBe(201);
  });

  it("opens one alert per watch even when two workers decide at once", async () => {
    await send("POST", "/v1/watches", { kind: "port", portCode: "INNSA", thresholdHours: 10, label: "JNPA" });
    await feed(history());
    await processAll();
    const results = await Promise.all([stats(), stats()]);
    expect(results.reduce((s, r) => s + r.opened, 0)).toBe(1);
    expect(await count("SELECT count(*)::int AS n FROM alerts")).toBe(1);
  });

  it("pages through alerts with a cursor", async () => {
    for (let i = 0; i < 3; i++)
      await send("POST", "/v1/watches", { kind: "vessel", mmsi: 419000001 + i, thresholdHours: 1, label: `ship ${i}` });
    await feed(history());
    await processAll();
    await stats();
    const page1 = (await send("GET", "/v1/alerts?limit=2")).json();
    expect(page1.alerts).toHaveLength(2);
    const page2 = (await send("GET", `/v1/alerts?limit=2&before=${page1.next}`)).json();
    expect(page2).toMatchObject({ next: null });
    expect(page2.alerts).toHaveLength(1);
  });

  it("refuses private and plain-http webhooks in production mode", async () => {
    app = build({ ALLOW_PRIVATE_URLS: "false" });
    try {
      for (const url of [`${base}/hook`, "https://127.0.0.1/hook", "https://169.254.169.254/latest", "https://user:pw@example.com/hook"])
        expect((await send("PUT", "/v1/settings", { webhookUrl: url })).statusCode).toBe(400);
      expect((await send("PUT", "/v1/settings", { webhookUrl: null })).json()).toEqual({ webhookUrl: null, secret: null });
    } finally {
      app = build();
    }
  });

  it("limits writes per key", async () => {
    app = build({ WRITE_RATE_LIMIT_PER_MINUTE: "2" });
    try {
      const codes = [];
      for (let i = 0; i < 3; i++)
        codes.push((await send("POST", "/v1/watches", { kind: "vessel", mmsi: 419000001 + i, thresholdHours: 1, label: "x" })).statusCode);
      expect(codes).toEqual([201, 201, 429]);
      expect(
        (await send("POST", "/v1/watches", { kind: "vessel", mmsi: 419000009, thresholdHours: 1, label: "x" }, otherKey)).statusCode,
      ).toBe(201);
    } finally {
      app = build();
    }
  });

  it("reports readiness: draining and a database that is down", async () => {
    expect((await inject(app, "/readyz")).statusCode).toBe(200);
    expect(
      (
        await inject(
          build({}, () => true),
          "/readyz",
        )
      ).json(),
    ).toEqual({ status: "shutting_down" });
    const dead = new pg.Pool({ connectionString: "postgres://x:y@127.0.0.1:1/none", connectionTimeoutMillis: 200 });
    dead.on("error", () => {});
    const down = build({}, () => false, dead);
    expect((await inject(down, "/readyz")).statusCode).toBe(503);
    const failed = await inject(down, { url: "/v1/ports", headers: { authorization: `Bearer ${key}` } });
    expect(failed.statusCode).toBe(500);
    expect(failed.json()).toEqual({ error: "Internal Server Error" });
    await dead.end();
    expect((await inject(app, "/metrics")).body).toContain("dependency_up");
  });
});

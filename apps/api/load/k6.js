// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=pw_load_test_key -e INGEST_TOKEN=... apps/api/load/k6.js
// On a scratch database with the demo traffic and load/seed.sql, and the worker running so posted positions are processed.
// Raise RATE_LIMIT_PER_MINUTE, WRITE_RATE_LIMIT_PER_MINUTE and INGEST_RATE_LIMIT_PER_MINUTE: every request comes from one address.
// Forwarders browse ports, alerts and watches; the AIS feed posts 100 positions ten times a second; new watches keep coming.
import http from "k6/http";
import exec from "k6/execution";
import { check } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const PORTS = ["INNSA", "INMUN", "INPAV", "INHZA", "INMAA", "INVTZ", "INCOK", "INTUT"];
const tagged = (name) => ({ headers: { authorization: `Bearer ${__ENV.API_KEY}`, "content-type": "application/json" }, tags: { name } });

export const options = {
  scenarios: {
    forwarders: {
      executor: "ramping-vus",
      exec: "forwarder",
      stages: [
        { duration: "10s", target: 30 },
        { duration: "30s", target: 30 },
        { duration: "5s", target: 0 },
      ],
    },
    feed: { executor: "constant-arrival-rate", exec: "feed", rate: 10, timeUnit: "1s", duration: "40s", preAllocatedVUs: 10 },
    watches: { executor: "constant-arrival-rate", exec: "watcher", rate: 2, timeUnit: "1s", duration: "40s", preAllocatedVUs: 5 },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{name:ports}": ["p(95)<200"],
    "http_req_duration{name:port}": ["p(95)<300"],
    "http_req_duration{name:alerts}": ["p(95)<200"],
    "http_req_duration{name:watches}": ["p(95)<200"],
    "http_req_duration{name:ingest}": ["p(95)<300"],
    "http_req_duration{name:watch}": ["p(95)<300"],
    checks: ["rate>0.99"],
  },
};

const ok = (name, status = 200) => ({ [`${name} ${status}`]: (r) => r.status === status });
export function forwarder() {
  check(http.get(`${BASE}/v1/ports`, tagged("ports")), ok("ports"));
  check(http.get(`${BASE}/v1/ports/${PORTS[Math.floor(Math.random() * PORTS.length)]}`, tagged("port")), ok("port"));
  const list = http.get(`${BASE}/v1/alerts?status=resolved&limit=25`, tagged("alerts"));
  check(list, ok("alerts"));
  const next = list.json("next");
  if (next)
    check(
      http.get(`${BASE}/v1/alerts?status=resolved&limit=25&before=${next - Math.floor(Math.random() * 15000)}`, tagged("alerts")),
      ok("alerts"),
    );
  check(http.get(`${BASE}/v1/watches?limit=50&offset=${Math.floor(Math.random() * 19) * 50}`, tagged("watches")), ok("watches"));
}

let batch = 0;
export function feed() {
  const now = Date.now();
  const n = batch++;
  // Ships steaming past at sea: stored and processed, but outside every port, as most AIS traffic is.
  const positions = Array.from({ length: 100 }, (_, i) => ({
    mmsi: 170000000 + ((exec.vu.idInTest * 1000 + i) % 100000),
    ts: new Date(now - n * 10 - i).toISOString(),
    lat: 15 + (i % 50) / 10,
    lon: 62 + (i % 30) / 10,
    sog: 12.5,
  }));
  const res = http.post(`${BASE}/v1/positions`, JSON.stringify({ positions }), {
    headers: { authorization: `Bearer ${__ENV.INGEST_TOKEN}`, "content-type": "application/json" },
    tags: { name: "ingest" },
  });
  check(res, ok("ingest", 202));
}

export function watcher() {
  const mmsi = 180000000 + exec.scenario.iterationInTest;
  const res = http.post(
    `${BASE}/v1/watches`,
    JSON.stringify({ kind: "vessel", mmsi, thresholdHours: 12, label: `load ${mmsi}` }),
    tagged("watch"),
  );
  check(res, ok("watch", 201));
}

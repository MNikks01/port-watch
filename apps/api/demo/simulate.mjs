// Posts 14 days of made-up AIS traffic for the eight demo ports to POST /v1/positions, then exits.
// Usage: node demo/simulate.mjs <api-url> <ingest-token>
// Ships, names and MMSIs are fictional: MMSIs start with 1, which no country's ships use.
const [api = "http://localhost:3000", token = process.env.INGEST_TOKEN] = process.argv.slice(2);
if (!token) {
  console.error("usage: node demo/simulate.mjs <api-url> <ingest-token>");
  process.exit(1);
}

// A small seeded generator, so every run tells the same story.
let seed = 20261225;
const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const between = (a, b) => a + rand() * (b - a);

// Mean anchorage wait 14 days ago and now (hours), ship arrivals per day, and which side the sea is on.
const PORTS = [
  { code: "INNSA", lat: 18.95, lon: 72.95, from: 18, to: 20, perDay: 16, sea: -1 },
  { code: "INMUN", lat: 22.74, lon: 69.7, from: 30, to: 46, perDay: 14, sea: -1 },
  { code: "INPAV", lat: 20.91, lon: 71.51, from: 4, to: 5, perDay: 4, sea: -1 },
  { code: "INHZA", lat: 21.09, lon: 72.64, from: 12, to: 18, perDay: 5, sea: -1 },
  { code: "INMAA", lat: 13.1, lon: 80.3, from: 7, to: 6, perDay: 8, sea: 1 },
  { code: "INVTZ", lat: 17.69, lon: 83.29, from: 7, to: 24, perDay: 6, sea: 1 },
  { code: "INCOK", lat: 9.97, lon: 76.26, from: 5, to: 4, perDay: 4, sea: -1 },
  { code: "INTUT", lat: 8.75, lon: 78.2, from: 12, to: 6, perDay: 4, sea: 1 },
];
const TYPES = ["Container", "Container", "Bulk carrier", "Tanker", "General cargo"];
const WORDS = ["Harbour", "Monsoon", "Coral", "Saffron", "Delta", "Tidal", "Pearl", "Cobalt", "Meridian", "Lotus", "Anchor", "Spice"];

const H = 3_600_000;
const now = Math.floor(Date.now() / 60_000) * 60_000;
const start = now - 14 * 24 * H;
const positions = [];
let ships = 0;
const report = (ship, t, lat, lon, sog) => {
  if (t > now) return;
  positions.push({
    mmsi: ship.mmsi,
    ts: new Date(t).toISOString(),
    lat: +lat.toFixed(5),
    lon: +lon.toFixed(5),
    sog,
    name: ship.name,
    shipType: ship.type,
  });
};

for (const p of PORTS) {
  for (let t = start + between(0, 24 / p.perDay) * H; t < now; t += between(0.4, 1.6) * (24 / p.perDay) * H) {
    const ship = {
      mmsi: 140_000_000 + ++ships,
      name: `${WORDS[ships % WORDS.length]} ${["Star", "Trader", "Spirit", "Express"][ships % 4]} ${ships}`,
      type: TYPES[ships % TYPES.length],
    };
    const progress = (t - start) / (now - start);
    const wait = (p.from + (p.to - p.from) * progress) * between(0.5, 1.5);
    const berthed = t + wait * H;
    const departed = berthed + between(16, 30) * H;
    // Anchorage about 13 km out to sea, berths within a few hundred metres of the terminal centre.
    const anchor = [p.lat + between(-0.05, 0.05), p.lon + p.sea * between(0.1, 0.14)];
    const berth = [p.lat + between(-0.003, 0.003), p.lon + between(-0.003, 0.003)];
    report(ship, t - 3 * H, anchor[0], anchor[1] + p.sea * 0.6, between(11, 14));
    report(ship, t, anchor[0], anchor[1], between(0.1, 0.6));
    // A report every 12 h at anchor and alongside, as AIS sends many more; enough to keep the ship from going quiet.
    for (let r = t + 12 * H; r < Math.min(berthed, now); r += 12 * H) report(ship, r, anchor[0], anchor[1], between(0.1, 0.6));
    report(ship, berthed, berth[0], berth[1], 0);
    for (let r = berthed + 12 * H; r < Math.min(departed, now); r += 12 * H) report(ship, r, berth[0], berth[1], 0);
    report(ship, departed, anchor[0], anchor[1] + p.sea * 0.6, between(11, 14));
  }
}
positions.sort((a, b) => a.ts.localeCompare(b.ts));

let stored = 0;
for (let i = 0; i < positions.length; i += 1000) {
  const res = await fetch(new URL("/v1/positions", api), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ positions: positions.slice(i, i + 1000) }),
  });
  if (!res.ok) throw new Error(`POST /v1/positions answered ${res.status}: ${await res.text()}`);
  stored += (await res.json()).accepted;
}
console.log(`${ships} ships, ${positions.length} positions sent, ${stored} stored`);

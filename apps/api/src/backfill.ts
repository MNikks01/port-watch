import pino from "pino";
import { loadConfig } from "./config.js";
import { createPool } from "./lib/pool.js";
import { forecast } from "./modules/ports/forecast.js";
import { PortRepository } from "./modules/ports/repository.js";

// Recomputes hourly port snapshots for the last N hours from the stored port calls: after importing a history of
// positions, or to rebuild the trend. Alerts and notes are left to the worker, which works on the present only.
const hours = Number(process.argv[2] ?? "168");
if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 30) {
  console.error("usage: stats:backfill [hours, 1 to 720]");
  process.exit(1);
}
const config = loadConfig();
const pool = createPool(config, pino({ level: config.LOG_LEVEL }), "port-watch-backfill");
try {
  const repo = new PortRepository(pool);
  const ports = await repo.ports();
  const top = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  for (let h = hours; h >= 1; h--) {
    const at = new Date(top - h * 3_600_000);
    for (const p of ports) {
      const n = await repo.numbers(p.id, at);
      await repo.saveSnapshot(p.id, { at, waiting: n.waiting, berthed: n.berthed, berths48h: n.berths48h, ...forecast(n) });
    }
  }
  console.log(`${hours} hours of snapshots for ${ports.length} ports`);
} finally {
  await pool.end();
}

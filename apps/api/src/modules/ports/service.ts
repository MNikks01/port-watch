import type { Logger } from "pino";
import type { Metrics } from "../../lib/metrics.js";
import type { AlertRepository } from "../alerts/repository.js";
import { expectedBerthAt, forecast } from "./forecast.js";
import type { OutlookWriter } from "./outlook.js";
import { ruleOutlook } from "./outlook.js";
import type { PortRepository, Snapshot } from "./repository.js";
import { decide, type PortState, type WaitingShip } from "./watch.js";

export interface StatsDeps {
  ports: PortRepository;
  alerts: AlertRepository;
  outlook: OutlookWriter;
  metrics: Metrics;
  log: Logger;
  /** Claude rewrites a port's note at most this often, or sooner when the port's level changes. */
  outlookEveryMs: number;
  signal?: AbortSignal;
}

/**
 * One statistics pass: each port's numbers, forecast and snapshot, its outlook note, then every watch's alert decision.
 * One worker runs each pass (the caller claims it with claimStats), so snapshots and notes are written once per pass.
 */
export async function recompute(d: StatsDeps, now = new Date()): Promise<{ ports: number; opened: number; resolved: number }> {
  const ports = await d.ports.ports();
  await d.ports.closeStale(now);
  const previous = await d.ports.latest();
  const notes = await d.ports.outlooks();
  const states = new Map<number, PortState>();
  const pace = new Map<number, number>();
  for (const port of ports) {
    const n = await d.ports.numbers(port.id, now);
    const f = forecast(n);
    const snap: Snapshot = { at: now, waiting: n.waiting, berthed: n.berthed, berths48h: n.berths48h, ...f };
    await d.ports.saveSnapshot(port.id, snap);
    d.metrics.portWaiting.set({ port: port.code }, n.waiting);
    if (f.forecastH === null) d.metrics.portWait.remove({ port: port.code });
    else d.metrics.portWait.set({ port: port.code }, f.forecastH);
    states.set(port.id, { portId: port.id, name: port.name, waiting: n.waiting, f });
    pace.set(port.id, n.berths48h);

    const input = { port: port.name, waiting: n.waiting, berths48h: n.berths48h, f, daily: await d.ports.dailyWaits(port.id, now, 7) };
    const note = notes.get(port.id);
    const levelChanged = previous.get(port.id)?.level !== f.level;
    const due = !note?.at || now.getTime() - note.at.getTime() >= d.outlookEveryMs || note.by !== "claude";
    const useClaude = d.outlook.enabled && f.forecastH !== null;
    if (useClaude && !levelChanged && !due) continue; // the last Claude note still holds
    if (useClaude)
      try {
        const text = await d.metrics.track("anthropic", () => d.outlook.write(input, d.signal));
        d.metrics.llmCalls.inc({ status: "ok" });
        await d.ports.setOutlook(port.id, text, "claude", now);
        continue;
      } catch (err) {
        d.metrics.llmCalls.inc({ status: "failed" });
        d.log.warn({ err, port: port.code }, "outlook model call failed; using the rules note");
      }
    await d.ports.setOutlook(port.id, ruleOutlook(input), "rules", now);
  }

  const watches = await d.alerts.allWatches();
  const mmsis = watches.flatMap((w) => (w.kind === "vessel" ? [w.mmsi] : []));
  const waiting = new Map<number, WaitingShip>();
  if (mmsis.length)
    for (const s of await d.ports.waitingShips(mmsis))
      waiting.set(s.mmsi, {
        mmsi: s.mmsi,
        name: s.name,
        portId: s.portId,
        portName: s.portName,
        waitedH: (now.getTime() - s.arrivedAt.getTime()) / 3_600_000,
        expectedBerthAt: expectedBerthAt(s.position, pace.get(s.portId) ?? 0, now),
      });
  const decisions = decide(watches, states, waiting);
  const result = await d.alerts.apply(decisions);
  d.metrics.alerts.inc({ event: "opened" }, result.opened);
  d.metrics.alerts.inc({ event: "resolved" }, result.resolved);
  d.metrics.lastStats.set(now.getTime() / 1000);
  return { ports: ports.length, ...result };
}

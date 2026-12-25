import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import { advance, type OpenCall } from "./calls.js";
import type { Forecast, Level, PortNumbers } from "./forecast.js";
import type { Port } from "./geo.js";

export interface PositionIn {
  mmsi: number;
  ts: Date;
  lat: number;
  lon: number;
  sog: number;
  name?: string | undefined;
  shipType?: string | undefined;
}
export interface Snapshot extends Forecast {
  at: Date;
  waiting: number;
  berthed: number;
  berths48h: number;
}
interface SnapshotRow {
  port_id: number;
  at: Date;
  waiting: number;
  berthed: number;
  berths_48h: number;
  median_wait_h: number | null;
  p75_wait_h: number | null;
  forecast_h: number | null;
  low_h: number | null;
  high_h: number | null;
  level: Level;
}
const toSnapshot = (r: SnapshotRow): Snapshot => ({
  at: r.at,
  waiting: r.waiting,
  berthed: r.berthed,
  berths48h: r.berths_48h,
  medianH: r.median_wait_h,
  p75H: r.p75_wait_h,
  forecastH: r.forecast_h,
  lowH: r.low_h,
  highH: r.high_h,
  level: r.level,
});
export interface QueuedShip {
  mmsi: number;
  name: string | null;
  shipType: string | null;
  arrivedAt: Date;
  /** 1 = next to berth. */
  position: number;
}
/** A ship seen with no data newer than this is assumed gone: its open call is closed so it stops counting as waiting. */
export const STALE_HOURS = 48;

export class PortRepository {
  constructor(private readonly pool: pg.Pool) {}

  async ports(): Promise<Port[]> {
    const { rows } = await this.pool.query<Port>(
      `SELECT id, code, name, lat, lon, berth_km AS "berthKm", anchorage_km AS "anchorageKm" FROM ports ORDER BY id`,
    );
    return rows;
  }

  /** Stores a batch of AIS reports; a report already stored (same ship, same instant) is skipped. */
  async ingest(batch: PositionIn[]): Promise<{ accepted: number; duplicates: number }> {
    return transaction(this.pool, async (c) => {
      const { rowCount } = await c.query(
        `INSERT INTO positions (mmsi, ts, lat, lon, sog)
         SELECT * FROM unnest($1::bigint[], $2::timestamptz[], $3::float8[], $4::float8[], $5::real[])
         ON CONFLICT (mmsi, ts) DO NOTHING`,
        [batch.map((p) => p.mmsi), batch.map((p) => p.ts), batch.map((p) => p.lat), batch.map((p) => p.lon), batch.map((p) => p.sog)],
      );
      // Static data (name, type) arrives in its own AIS messages; keep the latest seen.
      const named = [...new Map(batch.filter((p) => p.name || p.shipType).map((p) => [p.mmsi, p])).values()];
      if (named.length)
        await c.query(
          `INSERT INTO vessels (mmsi, name, ship_type) SELECT * FROM unnest($1::bigint[], $2::text[], $3::text[])
           ON CONFLICT (mmsi) DO UPDATE SET name = coalesce(EXCLUDED.name, vessels.name), ship_type = coalesce(EXCLUDED.ship_type, vessels.ship_type)`,
          [named.map((p) => p.mmsi), named.map((p) => p.name ?? null), named.map((p) => p.shipType ?? null)],
        );
      return { accepted: rowCount ?? 0, duplicates: batch.length - (rowCount ?? 0) };
    });
  }

  /**
   * Turns the next batch of stored positions into port calls, in one transaction. The cursor row is locked, so two workers
   * never process the same positions; the second simply finds the lock taken and returns 0. A report older than the ship's
   * last one (a late or replayed message) only fills the ship's history, not its state.
   */
  async process(ports: Port[], limit: number): Promise<{ positions: number; arrived: number; berthed: number; departed: number }> {
    const counts = { positions: 0, arrived: 0, berthed: 0, departed: 0 };
    return transaction(this.pool, async (c) => {
      const cur = await c.query<{ position_id: string }>("SELECT position_id FROM ingest_cursor WHERE id = 1 FOR UPDATE SKIP LOCKED");
      if (!cur.rows[0]) return counts;
      const { rows } = await c.query<{ id: string; mmsi: string; ts: Date; lat: number; lon: number; sog: number }>(
        "SELECT id, mmsi, ts, lat, lon, sog FROM positions WHERE id > $1 ORDER BY id LIMIT $2",
        [cur.rows[0].position_id, limit],
      );
      if (rows.length === 0) return counts;
      const byShip = new Map<number, typeof rows>();
      for (const r of rows) byShip.set(Number(r.mmsi), [...(byShip.get(Number(r.mmsi)) ?? []), r]);
      const mmsis = [...byShip.keys()];
      await c.query("INSERT INTO vessels (mmsi) SELECT unnest($1::bigint[]) ON CONFLICT DO NOTHING", [mmsis]);
      const state = await c.query<{
        mmsi: string;
        seen_at: Date | null;
        call_id: string | null;
        port_id: number | null;
        status: OpenCall["status"] | null;
      }>(
        `SELECT v.mmsi, v.seen_at, c.id AS call_id, c.port_id, c.status FROM vessels v
         LEFT JOIN port_calls c ON c.id = v.call_id WHERE v.mmsi = ANY($1::bigint[]) FOR UPDATE OF v`,
        [mmsis],
      );
      for (const s of state.rows) {
        const reports = byShip.get(Number(s.mmsi))!.sort((a, b) => a.ts.getTime() - b.ts.getTime());
        let seen = s.seen_at;
        let callId = s.call_id;
        let call: OpenCall | null = s.port_id !== null && s.status ? { portId: s.port_id, status: s.status } : null;
        let last: (typeof reports)[number] | undefined;
        for (const p of reports) {
          if (seen && p.ts <= seen) continue;
          seen = p.ts;
          last = p;
          for (const ch of advance(call, p, ports)) {
            if (ch.type === "berth") {
              await c.query("UPDATE port_calls SET status = 'berthed', berthed_at = $2 WHERE id = $1", [callId, ch.at]);
              call = { portId: call!.portId, status: "berthed" };
              counts.berthed++;
            } else if (ch.type === "depart") {
              await c.query("UPDATE port_calls SET status = 'departed', departed_at = $2 WHERE id = $1", [callId, ch.at]);
              call = null;
              callId = null;
              counts.departed++;
            } else {
              const opened = await c.query<{ id: string }>(
                `INSERT INTO port_calls (mmsi, port_id, status, arrived_at, berthed_at) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
                [s.mmsi, ch.portId, ch.status, ch.at, ch.status === "berthed" ? ch.at : null],
              );
              callId = opened.rows[0]!.id;
              call = { portId: ch.portId, status: ch.status };
              counts.arrived++;
              if (ch.status === "berthed") counts.berthed++;
            }
          }
        }
        if (last)
          await c.query("UPDATE vessels SET lat = $2, lon = $3, sog = $4, seen_at = $5, call_id = $6 WHERE mmsi = $1", [
            s.mmsi,
            last.lat,
            last.lon,
            last.sog,
            last.ts,
            callId,
          ]);
      }
      await c.query("UPDATE ingest_cursor SET position_id = $1 WHERE id = 1", [rows.at(-1)!.id]);
      counts.positions = rows.length;
      return counts;
    });
  }

  async outlooks(): Promise<Map<number, { text: string | null; by: "claude" | "rules" | null; at: Date | null }>> {
    const { rows } = await this.pool.query<{
      id: number;
      outlook: string | null;
      outlook_by: "claude" | "rules" | null;
      outlook_at: Date | null;
    }>("SELECT id, outlook, outlook_by, outlook_at FROM ports");
    return new Map(rows.map((r) => [r.id, { text: r.outlook, by: r.outlook_by, at: r.outlook_at }]));
  }

  async setOutlook(portId: number, text: string, by: "claude" | "rules", at: Date) {
    await this.pool.query("UPDATE ports SET outlook = $2, outlook_by = $3, outlook_at = $4 WHERE id = $1", [portId, text, by, at]);
  }

  /** True if this caller won the next statistics pass; the pass after it is due in intervalMs. */
  async claimStats(intervalMs: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      "UPDATE stats_lease SET next_at = now() + make_interval(secs => $1::float8 / 1000) WHERE id = 1 AND next_at <= now()",
      [intervalMs],
    );
    return rowCount === 1;
  }

  async backlog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM positions WHERE id > (SELECT position_id FROM ingest_cursor WHERE id = 1)",
    );
    return rows[0]!.n;
  }

  /** Ships with no report for STALE_HOURS are assumed to have left: their calls close at their last report. */
  async closeStale(now: Date): Promise<number> {
    const { rowCount } = await this.pool.query(
      `WITH stale AS (
         UPDATE port_calls c SET status = 'departed', departed_at = v.seen_at FROM vessels v
         WHERE v.call_id = c.id AND c.status <> 'departed' AND v.seen_at < $1::timestamptz - make_interval(hours => $2) RETURNING c.id)
       UPDATE vessels SET call_id = NULL WHERE call_id IN (SELECT id FROM stale)`,
      [now, STALE_HOURS],
    );
    return rowCount ?? 0;
  }

  /**
   * A port's numbers as of `at`, from the calls themselves rather than their current status, so a past hour can be
   * recomputed (see backfill.ts). A call older than 30 days is not counted as waiting: such a ship has gone quiet.
   */
  async numbers(portId: number, at: Date): Promise<PortNumbers & { berthed: number }> {
    const { rows } = await this.pool.query<{ waiting: number; berthed: number; berths: number; waits: number[] }>(
      `WITH recent AS (
         SELECT arrived_at, berthed_at, departed_at FROM port_calls
         WHERE port_id = $1 AND arrived_at <= $2 AND arrived_at > $2::timestamptz - interval '30 days')
       SELECT count(*) FILTER (WHERE (berthed_at IS NULL OR berthed_at > $2) AND (departed_at IS NULL OR departed_at > $2))::int AS waiting,
              count(*) FILTER (WHERE berthed_at <= $2 AND (departed_at IS NULL OR departed_at > $2))::int AS berthed,
              count(*) FILTER (WHERE berthed_at > $2::timestamptz - interval '48 hours' AND berthed_at <= $2)::int AS berths,
              coalesce(array_agg(extract(epoch FROM berthed_at - arrived_at)::float8 / 3600)
                FILTER (WHERE berthed_at > $2::timestamptz - interval '7 days' AND berthed_at <= $2), '{}') AS waits
       FROM recent`,
      [portId, at],
    );
    const r = rows[0]!;
    return { waiting: r.waiting, berthed: r.berthed, berths48h: r.berths, waits: r.waits };
  }

  async saveSnapshot(portId: number, s: Snapshot) {
    await this.pool.query(
      `INSERT INTO port_snapshots (port_id, at, waiting, berthed, berths_48h, median_wait_h, p75_wait_h, forecast_h, low_h, high_h, level)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (port_id, at) DO NOTHING`,
      [portId, s.at, s.waiting, s.berthed, s.berths48h, s.medianH, s.p75H, s.forecastH, s.lowH, s.highH, s.level],
    );
  }

  async latest(): Promise<Map<number, Snapshot>> {
    const { rows } = await this.pool.query<SnapshotRow>(
      `SELECT s.* FROM ports p CROSS JOIN LATERAL (SELECT * FROM port_snapshots WHERE port_id = p.id ORDER BY at DESC LIMIT 1) s`,
    );
    return new Map(rows.map((r) => [r.port_id, toSnapshot(r)]));
  }

  async series(portId: number, since: Date): Promise<Snapshot[]> {
    const { rows } = await this.pool.query<SnapshotRow>("SELECT * FROM port_snapshots WHERE port_id = $1 AND at >= $2 ORDER BY at", [
      portId,
      since,
    ]);
    return rows.map(toSnapshot);
  }

  /** Median hours waited by ships that berthed each day, for the last `days` days. */
  async dailyWaits(portId: number, now: Date, days: number): Promise<{ day: string; ships: number; medianH: number }[]> {
    const { rows } = await this.pool.query<{ day: string; ships: number; median: number }>(
      `SELECT to_char(date_trunc('day', berthed_at), 'YYYY-MM-DD') AS day, count(*)::int AS ships,
              round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM berthed_at - arrived_at) / 3600))::numeric, 1)::float8 AS median
       FROM port_calls WHERE port_id = $1 AND berthed_at > $2::timestamptz - make_interval(days => $3) AND berthed_at <= $2
       GROUP BY 1 ORDER BY 1`,
      [portId, now, days],
    );
    return rows.map((r) => ({ day: r.day, ships: r.ships, medianH: r.median }));
  }

  async queue(portId: number): Promise<QueuedShip[]> {
    const { rows } = await this.pool.query<{
      mmsi: string;
      name: string | null;
      ship_type: string | null;
      arrived_at: Date;
      position: string;
    }>(
      `SELECT c.mmsi, v.name, v.ship_type, c.arrived_at, row_number() OVER (ORDER BY c.arrived_at, c.id) AS position
       FROM port_calls c JOIN vessels v USING (mmsi) WHERE c.port_id = $1 AND c.status = 'waiting' ORDER BY c.arrived_at, c.id LIMIT 500`,
      [portId],
    );
    return rows.map((r) => ({
      mmsi: Number(r.mmsi),
      name: r.name,
      shipType: r.ship_type,
      arrivedAt: r.arrived_at,
      position: Number(r.position),
    }));
  }

  /** The ships among `mmsis` waiting at anchor now, with their place in their port's queue. */
  async waitingShips(mmsis: number[]) {
    const { rows } = await this.pool.query<{
      mmsi: string;
      name: string | null;
      port_id: number;
      port: string;
      arrived_at: Date;
      position: string;
    }>(
      `SELECT * FROM (
         SELECT c.mmsi, v.name, c.port_id, p.name AS port, c.arrived_at, row_number() OVER (PARTITION BY c.port_id ORDER BY c.arrived_at, c.id) AS position
         FROM port_calls c JOIN vessels v USING (mmsi) JOIN ports p ON p.id = c.port_id
         WHERE c.status = 'waiting' AND c.port_id IN (SELECT port_id FROM port_calls WHERE status = 'waiting' AND mmsi = ANY($1::bigint[]))) q
       WHERE mmsi = ANY($1::bigint[])`,
      [mmsis],
    );
    return rows.map((r) => ({
      mmsi: Number(r.mmsi),
      name: r.name,
      portId: r.port_id,
      portName: r.port,
      arrivedAt: r.arrived_at,
      position: Number(r.position),
    }));
  }

  async vessel(mmsi: number) {
    const { rows } = await this.pool.query<{
      mmsi: string;
      name: string | null;
      ship_type: string | null;
      lat: number | null;
      lon: number | null;
      sog: number | null;
      seen_at: Date | null;
    }>("SELECT mmsi, name, ship_type, lat, lon, sog, seen_at FROM vessels WHERE mmsi = $1", [mmsi]);
    const v = rows[0];
    if (!v) return undefined;
    const calls = await this.pool.query<{
      id: string;
      code: string;
      port: string;
      status: string;
      arrived_at: Date;
      berthed_at: Date | null;
      departed_at: Date | null;
    }>(
      `SELECT c.id, p.code, p.name AS port, c.status, c.arrived_at, c.berthed_at, c.departed_at FROM port_calls c JOIN ports p ON p.id = c.port_id
       WHERE c.mmsi = $1 ORDER BY c.id DESC LIMIT 20`,
      [mmsi],
    );
    return {
      mmsi: Number(v.mmsi),
      name: v.name,
      shipType: v.ship_type,
      position: v.seen_at ? { lat: v.lat, lon: v.lon, sog: v.sog, at: v.seen_at } : null,
      calls: calls.rows.map((c) => ({
        id: Number(c.id),
        port: { code: c.code, name: c.port },
        status: c.status,
        arrivedAt: c.arrived_at,
        berthedAt: c.berthed_at,
        departedAt: c.departed_at,
        waitedH: c.berthed_at ? Math.round(((c.berthed_at.getTime() - c.arrived_at.getTime()) / 3_600_000) * 10) / 10 : null,
      })),
    };
  }

  /** Raw positions and old snapshots go after their retention; port calls stay. */
  async prune(now: Date, positionDays: number): Promise<{ positions: number; snapshots: number }> {
    // Never delete positions the processor has not reached yet.
    const p = await this.pool.query(
      `DELETE FROM positions WHERE ts < $1::timestamptz - make_interval(days => $2) AND id <= (SELECT position_id FROM ingest_cursor WHERE id = 1)`,
      [now, positionDays],
    );
    const s = await this.pool.query("DELETE FROM port_snapshots WHERE at < $1::timestamptz - interval '30 days'", [now]);
    return { positions: p.rowCount ?? 0, snapshots: s.rowCount ?? 0 };
  }
}

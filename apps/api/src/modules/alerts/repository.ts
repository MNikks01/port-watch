import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import type { Decision, Watch } from "../ports/watch.js";

export interface WatchView {
  id: number;
  kind: "port" | "vessel";
  port: { code: string; name: string } | null;
  mmsi: number | null;
  thresholdHours: number;
  label: string;
  createdAt: Date;
  openAlertId: number | null;
}
export interface AlertView {
  id: number;
  watchId: number;
  label: string;
  kind: "port" | "vessel";
  port: { code: string; name: string };
  mmsi: number | null;
  hours: number;
  message: string;
  openedAt: Date;
  resolvedAt: Date | null;
}
export interface DeliveryJob {
  id: number;
  attempts: number;
  event: "opened" | "resolved";
  url: string | null;
  secret: string | null;
  alert: AlertView;
}
export type NewWatch =
  | { kind: "port"; portCode: string; thresholdHours: number; label: string }
  | { kind: "vessel"; mmsi: number; thresholdHours: number; label: string };

interface AlertRow {
  id: string;
  watch_id: string;
  label: string;
  kind: "port" | "vessel";
  code: string;
  port: string;
  mmsi: string | null;
  hours: number;
  message: string;
  opened_at: Date;
  resolved_at: Date | null;
}
const ALERT_SELECT = `SELECT a.id, a.watch_id, w.label, w.kind, p.code, p.name AS port, a.mmsi, a.hours, a.message, a.opened_at, a.resolved_at
  FROM alerts a JOIN watches w ON w.id = a.watch_id JOIN ports p ON p.id = a.port_id`;
const toAlert = (r: AlertRow): AlertView => ({
  id: Number(r.id),
  watchId: Number(r.watch_id),
  label: r.label,
  kind: r.kind,
  port: { code: r.code, name: r.port },
  mmsi: r.mmsi === null ? null : Number(r.mmsi),
  hours: r.hours,
  message: r.message,
  openedAt: r.opened_at,
  resolvedAt: r.resolved_at,
});

export class AlertRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Creates a watch; returns "duplicate" if the key already watches that port or ship, "no_port" for an unknown port code. */
  async createWatch(apiKeyId: number, w: NewWatch): Promise<WatchView | "duplicate" | "no_port"> {
    let portId: number | null = null;
    if (w.kind === "port") {
      const { rows } = await this.pool.query<{ id: number }>("SELECT id FROM ports WHERE code = $1", [w.portCode]);
      if (!rows[0]) return "no_port";
      portId = rows[0].id;
    }
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO watches (api_key_id, kind, port_id, mmsi, threshold_hours, label) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (api_key_id, kind, coalesce(port_id, 0), coalesce(mmsi, 0)) DO NOTHING RETURNING id`,
      [apiKeyId, w.kind, portId, w.kind === "vessel" ? w.mmsi : null, w.thresholdHours, w.label],
    );
    if (!rows[0]) return "duplicate";
    return (await this.getWatch(apiKeyId, Number(rows[0].id)))!;
  }

  async listWatches(apiKeyId: number, limit: number, offset: number): Promise<WatchView[]> {
    return this.watches("w.api_key_id = $1 ORDER BY w.id DESC LIMIT $2 OFFSET $3", [apiKeyId, limit, offset]);
  }

  async getWatch(apiKeyId: number, id: number): Promise<WatchView | undefined> {
    return (await this.watches("w.api_key_id = $1 AND w.id = $2", [apiKeyId, id]))[0];
  }

  private async watches(where: string, params: unknown[]): Promise<WatchView[]> {
    const { rows } = await this.pool.query<{
      id: string;
      kind: "port" | "vessel";
      code: string | null;
      name: string | null;
      mmsi: string | null;
      threshold_hours: number;
      label: string;
      created_at: Date;
      alert_id: string | null;
    }>(
      `SELECT w.id, w.kind, p.code, p.name, w.mmsi, w.threshold_hours, w.label, w.created_at, a.id AS alert_id
       FROM watches w LEFT JOIN ports p ON p.id = w.port_id LEFT JOIN alerts a ON a.watch_id = w.id AND a.resolved_at IS NULL
       WHERE ${where}`,
      params,
    );
    return rows.map((r) => ({
      id: Number(r.id),
      kind: r.kind,
      port: r.code && r.name ? { code: r.code, name: r.name } : null,
      mmsi: r.mmsi === null ? null : Number(r.mmsi),
      thresholdHours: r.threshold_hours,
      label: r.label,
      createdAt: r.created_at,
      openAlertId: r.alert_id === null ? null : Number(r.alert_id),
    }));
  }

  async deleteWatch(apiKeyId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query("DELETE FROM watches WHERE api_key_id = $1 AND id = $2", [apiKeyId, id]);
    return (rowCount ?? 0) > 0;
  }

  async listAlerts(apiKeyId: number, q: { open: boolean; limit: number; before?: number | undefined }): Promise<AlertView[]> {
    const { rows } = await this.pool.query<AlertRow>(
      `${ALERT_SELECT} WHERE a.api_key_id = $1 AND (a.resolved_at IS NULL) = $2 AND ($3::bigint IS NULL OR a.id < $3) ORDER BY a.id DESC LIMIT $4`,
      [apiKeyId, q.open, q.before ?? null, q.limit],
    );
    return rows.map(toAlert);
  }

  /** Every watch, with whether it has an open alert: the worker decides on all keys at once. */
  async allWatches(): Promise<Watch[]> {
    const { rows } = await this.pool.query<{
      id: string;
      kind: "port" | "vessel";
      port_id: number | null;
      mmsi: string | null;
      threshold_hours: number;
      open: boolean;
    }>(
      `SELECT w.id, w.kind, w.port_id, w.mmsi, w.threshold_hours,
              EXISTS (SELECT 1 FROM alerts a WHERE a.watch_id = w.id AND a.resolved_at IS NULL) AS open
       FROM watches w`,
    );
    return rows.map((r) =>
      r.kind === "port"
        ? { id: Number(r.id), kind: "port", portId: r.port_id!, thresholdHours: r.threshold_hours, open: r.open }
        : { id: Number(r.id), kind: "vessel", mmsi: Number(r.mmsi), thresholdHours: r.threshold_hours, open: r.open },
    );
  }

  /**
   * Opens or resolves alerts, each with its webhook delivery, in one transaction per decision. The partial unique index on
   * open alerts means two workers deciding at once open one alert, not two; the loser's insert does nothing.
   */
  async apply(decisions: Decision[]): Promise<{ opened: number; resolved: number }> {
    let opened = 0;
    let resolved = 0;
    for (const d of decisions)
      await transaction(this.pool, async (c) => {
        if (d.action === "open") {
          const { rows } = await c.query<{ id: string; api_key_id: string }>(
            `INSERT INTO alerts (api_key_id, watch_id, port_id, mmsi, hours, message)
             SELECT api_key_id, id, $2, $3, $4, $5 FROM watches WHERE id = $1
             ON CONFLICT (watch_id) WHERE resolved_at IS NULL DO NOTHING RETURNING id, api_key_id`,
            [d.watchId, d.portId, d.mmsi, d.hours, d.message],
          );
          if (!rows[0]) return;
          opened++;
          await this.queueDelivery(c, Number(rows[0].api_key_id), Number(rows[0].id), "opened");
        } else {
          const { rows } = await c.query<{ id: string; api_key_id: string }>(
            "UPDATE alerts SET resolved_at = now() WHERE watch_id = $1 AND resolved_at IS NULL RETURNING id, api_key_id",
            [d.watchId],
          );
          if (!rows[0]) return;
          resolved++;
          await this.queueDelivery(c, Number(rows[0].api_key_id), Number(rows[0].id), "resolved");
        }
      });
    return { opened, resolved };
  }

  private async queueDelivery(c: pg.PoolClient, apiKeyId: number, alertId: number, event: "opened" | "resolved") {
    // Only keys with a webhook get a delivery; the unique (alert, event) makes a repeat a no-op.
    await c.query(
      `INSERT INTO deliveries (api_key_id, alert_id, event) SELECT $1, $2, $3 FROM settings WHERE api_key_id = $1 AND webhook_url IS NOT NULL
       ON CONFLICT (alert_id, event) DO NOTHING`,
      [apiKeyId, alertId, event],
    );
  }

  async claimDeliveries(limit: number, leaseMs: number): Promise<DeliveryJob[]> {
    const { rows } = await this.pool.query<{
      id: string;
      attempts: number;
      event: "opened" | "resolved";
      alert_id: string;
      api_key_id: string;
    }>(
      `WITH due AS (SELECT id FROM deliveries WHERE status IN ('queued', 'sending') AND run_after <= now() ORDER BY run_after LIMIT $1 FOR UPDATE SKIP LOCKED)
       UPDATE deliveries d SET status = 'sending', attempts = d.attempts + 1, run_after = now() + make_interval(secs => $2::float8 / 1000)
       FROM due WHERE d.id = due.id RETURNING d.id, d.attempts, d.event, d.alert_id, d.api_key_id`,
      [limit, leaseMs],
    );
    return Promise.all(
      rows.map(async (r) => {
        const [alert, settings] = await Promise.all([
          this.pool.query<AlertRow>(`${ALERT_SELECT} WHERE a.id = $1`, [r.alert_id]),
          this.pool.query<{ url: string | null; secret: string | null }>(
            "SELECT webhook_url AS url, webhook_secret AS secret FROM settings WHERE api_key_id = $1",
            [r.api_key_id],
          ),
        ]);
        return {
          id: Number(r.id),
          attempts: r.attempts,
          event: r.event,
          url: settings.rows[0]?.url ?? null,
          secret: settings.rows[0]?.secret ?? null,
          alert: toAlert(alert.rows[0]!),
        };
      }),
    );
  }

  /** Records a delivery's outcome; retry: send again after delayMs. Only the current attempt writes. */
  async delivered(
    job: DeliveryJob,
    outcome: { status: "sent" | "failed" | "skipped"; error?: string } | { retryInMs: number; error: string },
  ) {
    if ("retryInMs" in outcome)
      await this.pool.query(
        `UPDATE deliveries SET status = 'queued', error = $3, run_after = now() + make_interval(secs => $4::float8 / 1000)
         WHERE id = $1 AND attempts = $2 AND status = 'sending'`,
        [job.id, job.attempts, outcome.error.slice(0, 300), outcome.retryInMs],
      );
    else
      await this.pool.query("UPDATE deliveries SET status = $3, error = $4 WHERE id = $1 AND attempts = $2 AND status = 'sending'", [
        job.id,
        job.attempts,
        outcome.status,
        outcome.error?.slice(0, 300) ?? null,
      ]);
  }

  async deliveryBacklog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM deliveries WHERE status IN ('queued', 'sending') AND run_after <= now()",
    );
    return rows[0]!.n;
  }
}

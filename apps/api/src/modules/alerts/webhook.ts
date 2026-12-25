import { createHmac } from "node:crypto";
import type { Logger } from "pino";
import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import { HttpError, request } from "../../lib/safe-http.js";
import type { AlertRepository, DeliveryJob } from "./repository.js";

export const MAX_DELIVERY_ATTEMPTS = 6;

export function payloadOf(job: Pick<DeliveryJob, "event" | "alert">) {
  const a = job.alert;
  return {
    type: job.event === "opened" ? "alert.opened" : "alert.resolved",
    alert: {
      id: a.id,
      watchId: a.watchId,
      label: a.label,
      kind: a.kind,
      port: a.port,
      mmsi: a.mmsi,
      hours: a.hours,
      message: a.message,
      openedAt: a.openedAt,
      resolvedAt: a.resolvedAt,
    },
  };
}

/** `t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`: the timestamp lets the receiver refuse old replays. */
export function sign(secret: string, body: string, now = Date.now()): string {
  const t = Math.floor(now / 1000);
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

export interface DeliveryDeps {
  repo: AlertRepository;
  metrics: Metrics;
  log: Logger;
  fetch: { timeoutMs: number; allowPrivate: boolean };
}

/**
 * Posts one alert to the key's webhook. Retried with backoff on timeouts, 5xx and 429: the delivery id header lets the
 * receiver drop a repeat. Redirects are not followed and private addresses are refused at connect time.
 */
export async function deliver(job: DeliveryJob, d: DeliveryDeps): Promise<void> {
  if (!job.url || !job.secret) return d.repo.delivered(job, { status: "skipped", error: "no webhook is set" });
  const body = JSON.stringify(payloadOf(job));
  try {
    await d.metrics.track(
      "webhook",
      () =>
        request(job.url!, {
          method: "POST",
          body,
          headers: {
            "content-type": "application/json",
            "x-port-watch-delivery": String(job.id),
            "x-port-watch-signature": sign(job.secret!, body),
          },
          maxBytes: 64_000,
          ...d.fetch,
        }),
      (e) => e instanceof HttpError && !e.retryable,
    );
    d.metrics.deliveries.inc({ status: "sent" });
    await d.repo.delivered(job, { status: "sent" });
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    if (err.retryable && job.attempts < MAX_DELIVERY_ATTEMPTS) {
      d.metrics.deliveries.inc({ status: "retry" });
      return d.repo.delivered(job, { retryInMs: backoffMs(job.attempts) * 5, error: err.message });
    }
    d.metrics.deliveries.inc({ status: "failed" });
    d.log.warn({ deliveryId: job.id, err: err.message }, "webhook delivery failed");
    await d.repo.delivered(job, { status: "failed", error: err.message });
  }
}

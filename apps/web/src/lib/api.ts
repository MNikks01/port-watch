import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The team's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const LEVELS = ["normal", "busy", "congested", "unknown"] as const;
const Level = z.enum(LEVELS);
export type Level = z.infer<typeof Level>;
const hours = z.number().nullable();
const Outlook = z.object({ text: z.string(), by: z.enum(["claude", "rules"]) });

const PortSummarySchema = z.object({
  code: z.string(),
  name: z.string(),
  lat: z.number(),
  lon: z.number(),
  waiting: z.number(),
  berthed: z.number(),
  berths48h: z.number(),
  medianH: hours,
  p75H: hours,
  forecastH: hours,
  lowH: hours,
  highH: hours,
  level: Level,
  updatedAt: z.string().nullable(),
  outlook: Outlook.nullable(),
});
export type PortSummary = z.infer<typeof PortSummarySchema>;
export const PortListSchema = z.object({ ports: z.array(PortSummarySchema) });

export const PortDetailSchema = z.object({
  port: z.object({ code: z.string(), name: z.string(), lat: z.number(), lon: z.number(), berthKm: z.number(), anchorageKm: z.number() }),
  latest: z
    .object({
      at: z.string(),
      waiting: z.number(),
      berthed: z.number(),
      berths48h: z.number(),
      medianH: hours,
      p75H: hours,
      forecastH: hours,
      lowH: hours,
      highH: hours,
      level: Level,
    })
    .nullable(),
  outlook: Outlook.extend({ at: z.string().nullable() }).nullable(),
  daily: z.array(z.object({ day: z.string(), ships: z.number(), medianH: z.number() })),
  series: z.array(z.object({ at: z.string(), waiting: z.number(), forecastH: hours })),
  queue: z.array(
    z.object({
      mmsi: z.number(),
      name: z.string().nullable(),
      shipType: z.string().nullable(),
      arrivedAt: z.string(),
      position: z.number(),
      waitedH: z.number(),
      expectedBerthAt: z.string().nullable(),
    }),
  ),
});
export type PortDetail = z.infer<typeof PortDetailSchema>;

const WatchSchema = z.object({
  id: z.number(),
  kind: z.enum(["port", "vessel"]),
  port: z.object({ code: z.string(), name: z.string() }).nullable(),
  mmsi: z.number().nullable(),
  thresholdHours: z.number(),
  label: z.string(),
  createdAt: z.string(),
  openAlertId: z.number().nullable(),
});
export type Watch = z.infer<typeof WatchSchema>;
export const WatchListSchema = z.object({ watches: z.array(WatchSchema) });

const AlertSchema = z.object({
  id: z.number(),
  watchId: z.number(),
  label: z.string(),
  kind: z.enum(["port", "vessel"]),
  port: z.object({ code: z.string(), name: z.string() }),
  mmsi: z.number().nullable(),
  hours: z.number(),
  message: z.string(),
  openedAt: z.string(),
  resolvedAt: z.string().nullable(),
});
export type Alert = z.infer<typeof AlertSchema>;
export const AlertListSchema = z.object({ alerts: z.array(AlertSchema), next: z.number().nullable() });
export const SettingsSchema = z.object({ webhookUrl: z.string().nullable() });
export const WebhookSavedSchema = z.object({ webhookUrl: z.string().nullable(), secret: z.string().nullable() });

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(path: string, schema: z.ZodType<T>, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const res = await call(path, {}, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

type Written = { ok: true; data: unknown } | { ok: false; error: string };
export const apiPost = (path: string, body: unknown, fetchImpl: typeof fetch = fetch) => send("POST", path, body, fetchImpl);
export const apiPut = (path: string, body: unknown, fetchImpl: typeof fetch = fetch) => send("PUT", path, body, fetchImpl);
export const apiDelete = (path: string, fetchImpl: typeof fetch = fetch) => send("DELETE", path, undefined, fetchImpl);

/** A write for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
async function send(method: "POST" | "PUT" | "DELETE", path: string, body: unknown, fetchImpl: typeof fetch): Promise<Written> {
  const res = await call(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, fetchImpl);
  if (res.ok) return { ok: true, data: res.status === 204 ? null : await res.json() };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "thresholdHours: Too small".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}

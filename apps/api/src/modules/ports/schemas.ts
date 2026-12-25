import { z } from "zod";
import { line } from "../../lib/params.js";

/** One AIS position report, as a feed relays it (decoded type 1-3 and 5 messages). */
export const PositionBody = z.object({
  mmsi: z.number().int().min(100_000_000).max(999_999_999),
  ts: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  // AIS sends 102.3 for "not available"; such a report says nothing about whether the ship is waiting.
  sog: z.number().min(0).max(102.2),
  name: line(40).optional(),
  shipType: line(40).optional(),
});
export const IngestBody = z.object({ positions: z.array(PositionBody).min(1).max(1000) });

export const PortParams = z.object({ code: z.string().regex(/^[A-Z]{5}$/, "must be a UN/LOCODE such as INNSA") });
export const VesselParams = z.object({ mmsi: z.coerce.number().int().min(100_000_000).max(999_999_999) });

const at = z.date().transform((d) => d.toISOString());
const hours = z.number().nullable();
export const PortSummary = z.object({
  code: z.string(),
  name: z.string(),
  lat: z.number(),
  lon: z.number(),
  waiting: z.number().int(),
  berthed: z.number().int(),
  berths48h: z.number().int(),
  medianH: hours,
  p75H: hours,
  forecastH: hours,
  lowH: hours,
  highH: hours,
  level: z.enum(["normal", "busy", "congested", "unknown"]),
  updatedAt: at.nullable(),
  outlook: z.object({ text: z.string(), by: z.enum(["claude", "rules"]) }).nullable(),
});
export type PortSummary = z.input<typeof PortSummary>;

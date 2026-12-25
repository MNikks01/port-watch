export type Level = "normal" | "busy" | "congested" | "unknown";
/** Forecast wait, in hours, at which a port counts as busy or congested. */
export const BUSY_H = 12;
export const CONGESTED_H = 36;

export interface PortNumbers {
  /** Ships waiting at anchor now. */
  waiting: number;
  /** Ships that came alongside in the last 48 hours: the port's recent pace. */
  berths48h: number;
  /** Hours waited by each ship that berthed in the last 7 days. */
  waits: number[];
}
export interface Forecast {
  medianH: number | null;
  p75H: number | null;
  /** Expected wait for a ship arriving now, and a likely range. */
  forecastH: number | null;
  lowH: number | null;
  highH: number | null;
  level: Level;
}

export function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo);
}
const round1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);

/**
 * The wait a ship arriving now can expect. Two views are blended: the queue (ships ahead, divided by how many ships the
 * port has berthed per hour lately, as in Little's law) reacts to today's queue, and the median of last week's waits keeps
 * one quiet or busy day from swinging it. The range scales the forecast by last week's spread.
 */
export function forecast(n: PortNumbers): Forecast {
  const sorted = [...n.waits].sort((a, b) => a - b);
  const median = quantile(sorted, 0.5);
  const p25 = quantile(sorted, 0.25);
  const p75 = quantile(sorted, 0.75);
  const perHour = n.berths48h / 48;
  const queue = perHour > 0 ? n.waiting / perHour : null;
  const f = queue === null ? median : median === null ? queue : 0.6 * queue + 0.4 * median;
  if (f === null) return { medianH: null, p75H: null, forecastH: null, lowH: null, highH: null, level: "unknown" };
  const spread = median && p25 !== null && p75 !== null ? [p25 / median, p75 / median] : [0.7, 1.3];
  return {
    medianH: round1(median),
    p75H: round1(p75),
    forecastH: round1(f),
    lowH: round1(f * Math.min(spread[0]!, 1)),
    highH: round1(f * Math.max(spread[1]!, 1)),
    level: f >= CONGESTED_H ? "congested" : f >= BUSY_H ? "busy" : "normal",
  };
}

/** When the k-th ship in the queue (1 = next) should berth, at the port's recent pace. Null when the port has not berthed anyone lately. */
export function expectedBerthAt(k: number, berths48h: number, now: Date): Date | null {
  if (berths48h <= 0) return null;
  return new Date(now.getTime() + (k / (berths48h / 48)) * 3_600_000);
}

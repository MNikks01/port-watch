import type { Level } from "./api";

/** "2026-12-22T09:00:00Z" as "22 Dec, 09:00 UTC", so the server and the browser agree. */
export const when = (iso: string) =>
  `${new Date(iso).toLocaleString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} UTC`;

/** Whole hours, as the forecast is only that precise: 31.6 is "32 h". Null is "–". */
export const hours = (h: number | null) => (h === null ? "–" : `${Math.round(h)} h`);

/** 1 ship, 2 ships. */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

export const LEVEL_TEXT: Record<Level, string> = { normal: "Normal", busy: "Busy", congested: "Congested", unknown: "No data" };
export const LEVEL_TONE = { normal: "good", busy: "warn", congested: "bad", unknown: "neutral" } as const satisfies Record<Level, string>;

import type { Forecast } from "./forecast.js";

/** A port alert clears only once the forecast drops 10% under the threshold, so a forecast hovering at it does not flap. */
export const CLEAR_RATIO = 0.9;

export interface PortState {
  portId: number;
  name: string;
  waiting: number;
  f: Forecast;
}
export interface WaitingShip {
  mmsi: number;
  name: string | null;
  portId: number;
  portName: string;
  waitedH: number;
  expectedBerthAt: Date | null;
}
export type Watch =
  | { id: number; kind: "port"; portId: number; thresholdHours: number; open: boolean }
  | { id: number; kind: "vessel"; mmsi: number; thresholdHours: number; open: boolean };
export type Decision =
  | { watchId: number; action: "open"; portId: number; mmsi: number | null; hours: number; message: string }
  | { watchId: number; action: "resolve" };

const h = (n: number) => `${Math.round(n)} h`;
const hhmm = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ") + " UTC";

/** Which watches open an alert and which resolve one, given the ports' latest numbers and the ships waiting now. */
export function decide(watches: Watch[], ports: Map<number, PortState>, waiting: Map<number, WaitingShip>): Decision[] {
  const out: Decision[] = [];
  for (const w of watches) {
    if (w.kind === "port") {
      const p = ports.get(w.portId);
      const fh = p?.f.forecastH ?? null;
      if (!w.open && p && fh !== null && fh >= w.thresholdHours)
        out.push({
          watchId: w.id,
          action: "open",
          portId: w.portId,
          mmsi: null,
          hours: fh,
          message: `Expected wait at ${p.name} is ${h(fh)} (likely ${h(p.f.lowH ?? fh)} to ${h(p.f.highH ?? fh)}), over your ${h(w.thresholdHours)} limit. ${p.waiting} ships are waiting.`,
        });
      else if (w.open && (fh === null || fh < w.thresholdHours * CLEAR_RATIO)) out.push({ watchId: w.id, action: "resolve" });
    } else {
      const s = waiting.get(w.mmsi);
      if (!w.open && s && s.waitedH >= w.thresholdHours)
        out.push({
          watchId: w.id,
          action: "open",
          portId: s.portId,
          mmsi: w.mmsi,
          hours: s.waitedH,
          message: `${s.name ?? `MMSI ${w.mmsi}`} has waited ${h(s.waitedH)} at ${s.portName}, over your ${h(w.thresholdHours)} limit.${s.expectedBerthAt ? ` Expected alongside around ${hhmm(s.expectedBerthAt)}.` : ""}`,
        });
      else if (w.open && !s) out.push({ watchId: w.id, action: "resolve" });
    }
  }
  return out;
}

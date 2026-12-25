import { zoneOf, type Port } from "./geo.js";

/** Below this speed (knots) a ship inside the anchorage is waiting; faster, it is passing through or manoeuvring. */
export const WAITING_KNOTS = 2;

export interface OpenCall {
  portId: number;
  status: "waiting" | "berthed";
}
export interface Position {
  ts: Date;
  lat: number;
  lon: number;
  sog: number;
}
export type Change =
  | { type: "open"; portId: number; status: "waiting" | "berthed"; at: Date }
  | { type: "berth"; at: Date }
  | { type: "depart"; at: Date; berthed: boolean };

/**
 * What one position report changes about a ship's port call. A ship that slows in a port's anchorage starts waiting; one
 * that reaches the berth zone is alongside; one that leaves the port's circles has departed (without berthing, if it never
 * came alongside). A ship that goes straight to a berth waited zero hours.
 */
export function advance(call: OpenCall | null, p: Position, ports: Port[]): Change[] {
  const z = zoneOf(p.lat, p.lon, ports);
  const changes: Change[] = [];
  let open = call;
  if (open && z?.port.id === open.portId) {
    if (open.status === "waiting" && z.zone === "berth") changes.push({ type: "berth", at: p.ts });
    return changes;
  }
  if (open) {
    changes.push({ type: "depart", at: p.ts, berthed: open.status === "berthed" });
    open = null;
  }
  if (z?.zone === "berth") changes.push({ type: "open", portId: z.port.id, status: "berthed", at: p.ts });
  else if (z?.zone === "anchorage" && p.sog < WAITING_KNOTS) changes.push({ type: "open", portId: z.port.id, status: "waiting", at: p.ts });
  return changes;
}

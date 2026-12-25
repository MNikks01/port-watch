export interface Port {
  id: number;
  code: string;
  name: string;
  lat: number;
  lon: number;
  berthKm: number;
  anchorageKm: number;
}
export type Zone = { port: Port; zone: "berth" | "anchorage" } | null;

/** Great-circle distance in km (haversine). */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The port zone a position is in, if any. Ports are far apart, so the nearest one is the only candidate. */
export function zoneOf(lat: number, lon: number, ports: Port[]): Zone {
  let best: { port: Port; km: number } | undefined;
  for (const port of ports) {
    const km = distanceKm(lat, lon, port.lat, port.lon);
    if (km <= port.anchorageKm && (!best || km < best.km)) best = { port, km };
  }
  if (!best) return null;
  return { port: best.port, zone: best.km <= best.port.berthKm ? "berth" : "anchorage" };
}

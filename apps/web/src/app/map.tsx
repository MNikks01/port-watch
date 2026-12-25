import Link from "next/link";
import type { PortSummary } from "@/lib/api";
import { hours, LEVEL_TEXT } from "@/lib/format";

// A rough outline of India's coast (lon, lat), enough to place the ports; not for navigation.
// prettier-ignore
const COAST: [number, number][] = [
  [68.0, 24.6], [68.4, 23.6], [69.0, 22.4], [70.3, 21.0], [71.5, 20.8], [72.6, 21.1], [72.9, 20.0], [72.8, 18.9], [73.4, 16.0],
  [74.1, 14.8], [74.8, 12.9], [75.6, 11.3], [76.3, 9.6], [77.1, 8.3], [77.5, 8.1], [78.2, 8.9], [79.3, 10.3], [79.8, 11.6],
  [80.3, 13.1], [80.1, 15.3], [81.3, 16.4], [82.3, 17.0], [83.4, 18.0], [84.8, 19.3], [86.9, 20.8], [87.5, 21.6], [88.6, 21.7],
  [89.2, 22.0], [89.2, 24.6],
];
// Wide enough on both sides for the labels, which sit out at sea.
const BOX = { lonMin: 61, lonMax: 93, latMin: 7, latMax: 24.6 };
const W = 400;
const H = 300;
const x = (lon: number) => ((lon - BOX.lonMin) / (BOX.lonMax - BOX.lonMin)) * W;
const y = (lat: number) => ((BOX.latMax - lat) / (BOX.latMax - BOX.latMin)) * H;
const DOT = { normal: "fill-emerald-600", busy: "fill-amber-500", congested: "fill-red-600", unknown: "fill-zinc-400" } as const;
// Labels go to the sea side of each coast, except Hazira's, which would cross Pipavav's dot just west of it.
const east = (p: PortSummary) => p.lon > 78 || p.code === "INHZA";

/** Each port as a dot coloured by its level; the level is also in the dot's label and in the table, so colour is never alone. */
export function PortMap({ ports }: { ports: PortSummary[] }) {
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Map of the ports and their congestion level" className="w-full max-w-md">
      <polygon
        points={COAST.map(([lon, lat]) => `${x(lon)},${y(lat)}`).join(" ")}
        className="fill-zinc-100 stroke-zinc-300 dark:fill-zinc-900 dark:stroke-zinc-700"
      />
      {ports.map((p) => (
        <Link key={p.code} href={`/ports/${p.code}`}>
          <g>
            <title>{`${p.name}: ${LEVEL_TEXT[p.level]}, expected wait ${hours(p.forecastH)}`}</title>
            <circle cx={x(p.lon)} cy={y(p.lat)} r={7} className={`${DOT[p.level]} stroke-white dark:stroke-zinc-950`} strokeWidth={2} />
            <text
              x={x(p.lon) + (east(p) ? 11 : -11)}
              y={y(p.lat) + 4}
              textAnchor={east(p) ? "start" : "end"}
              fontSize={11}
              className="fill-zinc-700 dark:fill-zinc-300"
            >
              {`${p.name.split(" (")[0]} ${hours(p.forecastH)}`}
            </text>
          </g>
        </Link>
      ))}
    </svg>
  );
}

import Link from "next/link";
import { AlertListSchema, apiGet, configured, PortListSchema } from "@/lib/api";
import { hours, plural, when } from "@/lib/format";
import { AutoRefresh } from "./forms";
import { PortMap } from "./map";
import { Empty, LevelBadge, NeedsKey, Table, Td, Tile } from "./ui";

export default async function Dashboard() {
  if (!configured()) return <NeedsKey />;
  const [list, open] = await Promise.all([apiGet("/v1/ports", PortListSchema), apiGet("/v1/alerts?limit=100", AlertListSchema)]);
  const ports = [...(list?.ports ?? [])].sort((a, b) => (b.forecastH ?? -1) - (a.forecastH ?? -1));
  const worst = ports[0]?.forecastH !== null ? ports[0] : undefined;
  const waiting = ports.reduce((n, p) => n + p.waiting, 0);
  const updated = ports
    .map((p) => p.updatedAt)
    .filter((a): a is string => a !== null)
    .sort()
    .at(-1);
  return (
    <div className="space-y-6">
      <AutoRefresh seconds={30} />
      <div>
        <h1 className="text-2xl font-semibold">Port congestion, India</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Expected anchorage wait for a ship arriving now, from AIS positions.{" "}
          {updated ? `Updated ${when(updated)}.` : "Waiting for the first statistics pass."}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Tile label="Ships waiting at anchor" value={waiting} note={`across ${plural(ports.length, "port")}`} />
        <Tile label="Longest expected wait" value={hours(worst?.forecastH ?? null)} note={worst ? worst.name : "no forecast yet"} />
        <Tile label="Open alerts" value={open?.alerts.length ?? 0} note={<Link href="/alerts">See alerts</Link>} />
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <PortMap ports={ports} />
        <Table
          head={["Port", "Waiting", "Expected wait", "Median, 7 days", "Level"]}
          empty={ports.length ? undefined : <Empty cols={5}>No ports yet.</Empty>}
        >
          {ports.map((p) => (
            <tr key={p.code}>
              <Td>
                <Link href={`/ports/${p.code}`} className="font-medium">
                  {p.name}
                </Link>
                <span className="block text-xs text-zinc-600 dark:text-zinc-400">{p.code}</span>
              </Td>
              <Td className="tabular-nums">{p.waiting}</Td>
              <Td className="tabular-nums">
                {hours(p.forecastH)}
                {p.lowH !== null && p.highH !== null ? (
                  <span className="block text-xs text-zinc-600 dark:text-zinc-400">
                    {hours(p.lowH)} to {hours(p.highH)}
                  </span>
                ) : null}
              </Td>
              <Td className="tabular-nums">
                {hours(p.medianH)}
                <span className="block text-xs text-zinc-600 dark:text-zinc-400">{plural(p.berths48h, "berthing")} in 48 h</span>
              </Td>
              <Td>
                <LevelBadge level={p.level} />
              </Td>
            </tr>
          ))}
        </Table>
      </div>
      <p className="text-xs text-zinc-600 dark:text-zinc-400">Normal is under 12 h, busy 12 to 36 h, congested over 36 h.</p>
    </div>
  );
}

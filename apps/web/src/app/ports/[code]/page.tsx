import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { apiGet, configured, PortDetailSchema } from "@/lib/api";
import { hours, plural, when } from "@/lib/format";
import { BarChart, LineChart } from "../../charts";
import { AutoRefresh } from "../../forms";
import { Badge, Empty, LevelBadge, NeedsKey, Table, Td, Tile } from "../../ui";

const Code = z.string().regex(/^[A-Z]{5}$/);
type Props = { params: Promise<{ code: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await params).code };
}

export default async function Port({ params }: Props) {
  if (!configured()) return <NeedsKey />;
  const code = Code.safeParse((await params).code);
  if (!code.success) notFound();
  const d = await apiGet(`/v1/ports/${code.data}`, PortDetailSchema);
  if (!d) notFound();
  const s = d.latest;
  return (
    <div className="space-y-6">
      <AutoRefresh seconds={30} />
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{d.port.name}</h1>
        {s ? <LevelBadge level={s.level} /> : null}
        <span className="text-sm text-zinc-600 dark:text-zinc-400">{d.port.code}</span>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Tile
          label="Expected wait for a ship arriving now"
          value={hours(s?.forecastH ?? null)}
          note={s?.lowH != null && s.highH != null ? `likely ${hours(s.lowH)} to ${hours(s.highH)}` : "not enough recent calls"}
        />
        <Tile label="Waiting at anchor" value={s?.waiting ?? 0} note={`${s?.berthed ?? 0} alongside now`} />
        <Tile
          label="Berthed in the last 48 h"
          value={s?.berths48h ?? 0}
          note={s?.medianH != null ? `median wait last 7 days ${hours(s.medianH)}` : undefined}
        />
      </div>
      {d.outlook ? (
        <section className="rounded-lg border border-sky-200 bg-sky-50 p-4 dark:border-sky-900 dark:bg-sky-950/40">
          <div className="mb-1 flex items-center gap-2 text-sm font-medium">
            Outlook for exporters <Badge tone="neutral">{d.outlook.by === "claude" ? "Written by Claude" : "Written by rules"}</Badge>
          </div>
          <p>{d.outlook.text}</p>
        </section>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <section>
          <h2 className="font-semibold">Median wait by day of berthing, last 14 days</h2>
          <BarChart
            label="Median anchorage wait by day of berthing"
            unit=" h"
            points={d.daily.map((x) => ({
              label: x.day.slice(8),
              value: x.medianH,
              note: `median ${hours(x.medianH)}, ${plural(x.ships, "ship")}`,
            }))}
          />
        </section>
        <section>
          <h2 className="font-semibold">Ships waiting at anchor, last 7 days</h2>
          <LineChart
            label="Ships waiting at anchor by hour"
            unit=""
            points={d.series.map((x) => ({ at: x.at, label: when(x.at), value: x.waiting }))}
          />
        </section>
      </div>
      <section className="space-y-2">
        <h2 className="font-semibold">Queue at anchor</h2>
        <Table
          head={["#", "Ship", "MMSI", "Waiting", "Expected alongside"]}
          empty={d.queue.length ? undefined : <Empty cols={5}>No ships waiting.</Empty>}
        >
          {d.queue.map((q) => (
            <tr key={q.mmsi}>
              <Td className="tabular-nums">{q.position}</Td>
              <Td>
                {q.name ?? "Unnamed"}
                {q.shipType ? <span className="block text-xs text-zinc-600 dark:text-zinc-400">{q.shipType}</span> : null}
              </Td>
              <Td className="tabular-nums">
                <Link href={`/watches?mmsi=${q.mmsi}`} title="Watch this ship">
                  {q.mmsi}
                </Link>
              </Td>
              <Td className="tabular-nums">{hours(q.waitedH)}</Td>
              <Td>{q.expectedBerthAt ? when(q.expectedBerthAt) : "–"}</Td>
            </tr>
          ))}
        </Table>
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          Expected times assume the port keeps its pace of the last 48 hours and serves ships in arrival order.
        </p>
      </section>
    </div>
  );
}

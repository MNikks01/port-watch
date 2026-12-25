import type { Metadata } from "next";
import { z } from "zod";
import { apiGet, configured, PortListSchema, WatchListSchema } from "@/lib/api";
import { hours, when } from "@/lib/format";
import { quiet } from "@/lib/styles";
import { removeWatch } from "../actions";
import { WatchForm } from "../forms";
import { Badge, Empty, NeedsKey, Table, Td } from "../ui";

export const metadata: Metadata = { title: "Watches" };
const Mmsi = z.string().regex(/^\d{9}$/);

export default async function Watches({ searchParams }: { searchParams: Promise<{ mmsi?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const mmsi = Mmsi.safeParse((await searchParams).mmsi);
  const [ports, list] = await Promise.all([apiGet("/v1/ports", PortListSchema), apiGet("/v1/watches?limit=100", WatchListSchema)]);
  const watches = list?.watches ?? [];
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Watches</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Get an alert when a port&apos;s expected wait passes your limit, or when one of your ships has waited too long at anchor.
        </p>
      </div>
      <WatchForm ports={ports?.ports ?? []} {...(mmsi.success ? { mmsi: mmsi.data } : {})} />
      <Table
        head={["Label", "Watching", "Alert after", "Status", ""]}
        empty={watches.length ? undefined : <Empty cols={5}>No watches yet.</Empty>}
      >
        {watches.map((w) => (
          <tr key={w.id}>
            <Td>
              {w.label}
              <span className="block text-xs text-zinc-600 dark:text-zinc-400">since {when(w.createdAt)}</span>
            </Td>
            <Td>{w.kind === "port" ? `${w.port?.name ?? ""} expected wait` : `Ship ${w.mmsi}`}</Td>
            <Td className="tabular-nums">{hours(w.thresholdHours)}</Td>
            <Td>{w.openAlertId ? <Badge tone="bad">Alerting</Badge> : <Badge tone="good">Clear</Badge>}</Td>
            <Td>
              <form action={removeWatch}>
                <input type="hidden" name="id" value={w.id} />
                <button className={quiet}>Delete</button>
              </form>
            </Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

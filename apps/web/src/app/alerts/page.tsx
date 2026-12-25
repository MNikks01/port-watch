import type { Metadata } from "next";
import Link from "next/link";
import { AlertListSchema, apiGet, configured } from "@/lib/api";
import { when } from "@/lib/format";
import { AutoRefresh } from "../forms";
import { Badge, Empty, NeedsKey, Table, Td } from "../ui";

export const metadata: Metadata = { title: "Alerts" };

export default async function Alerts({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const status = (await searchParams).status === "resolved" ? "resolved" : "open";
  const list = await apiGet(`/v1/alerts?status=${status}&limit=100`, AlertListSchema);
  const alerts = list?.alerts ?? [];
  const tab = (s: string) => (s === status ? "font-semibold underline underline-offset-4" : "text-zinc-600 dark:text-zinc-400");
  return (
    <div className="space-y-6">
      <AutoRefresh seconds={30} />
      <div className="flex items-baseline gap-6">
        <h1 className="text-2xl font-semibold">Alerts</h1>
        <Link href="/alerts" className={tab("open")}>
          Open
        </Link>
        <Link href="/alerts?status=resolved" className={tab("resolved")}>
          Resolved
        </Link>
      </div>
      <Table
        head={["Alert", "Watch", status === "open" ? "Since" : "Resolved"]}
        empty={alerts.length ? undefined : <Empty cols={3}>No {status} alerts.</Empty>}
      >
        {alerts.map((a) => (
          <tr key={a.id}>
            <Td>
              <Badge tone={a.resolvedAt ? "neutral" : "bad"}>{a.kind === "port" ? "Port" : "Ship"}</Badge> {a.message}
            </Td>
            <Td>
              {a.label}
              <Link href={`/ports/${a.port.code}`} className="block text-xs">
                {a.port.name}
              </Link>
            </Td>
            <Td>{when(a.resolvedAt ?? a.openedAt)}</Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

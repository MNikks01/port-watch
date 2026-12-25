import type { ReactNode } from "react";
import type { Level } from "@/lib/api";
import { LEVEL_TEXT, LEVEL_TONE } from "@/lib/format";

/** Shared table pieces, so every page's tables look the same. */
export function Table({ head, children, empty }: { head: ReactNode[]; children: ReactNode; empty?: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
      <table className="w-full text-left text-sm">
        <thead className="bg-zinc-50 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
          <tr>
            {head.map((h, i) => (
              <th key={i} className="px-4 py-3 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">{empty ?? children}</tbody>
      </table>
    </div>
  );
}

export const Td = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <td className={`px-4 py-3 align-top ${className}`}>{children}</td>
);

export function Empty({ cols, children }: { cols: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={cols} className="px-4 py-8 text-center text-zinc-600 dark:text-zinc-400">
        {children}
      </td>
    </tr>
  );
}

const tones = {
  good: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  bad: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  neutral: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  warn: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300",
};
export const Badge = ({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) => (
  <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>
);

export const LevelBadge = ({ level }: { level: Level }) => <Badge tone={LEVEL_TONE[level]}>{LEVEL_TEXT[level]}</Badge>;

export const Tile = ({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) => (
  <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
    <p className="text-sm text-zinc-600 dark:text-zinc-400">{label}</p>
    <p className="mt-1 text-3xl font-semibold tabular-nums">{value}</p>
    {note ? <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{note}</p> : null}
  </div>
);

export const NeedsKey = () => (
  <p className="text-zinc-600">Set WEB_API_KEY to your team&apos;s API key (pnpm keys:create web) and restart the web app.</p>
);

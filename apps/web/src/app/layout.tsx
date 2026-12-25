import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Port Watch", template: "%s · Port Watch" },
  description: "Anchorage waits at Indian ports from AIS data, with a forecast and alerts for exporters.",
};

// The API key exists only at run time: a page rendered during the build would say forever that it is missing.
export const dynamic = "force-dynamic";

const nav = "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans">
        <header className="border-b border-zinc-200 dark:border-zinc-800">
          <nav className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-4 text-sm">
            <Link href="/" className="font-semibold">
              Port Watch
            </Link>
            <Link href="/watches" className={nav}>
              Watches
            </Link>
            <Link href="/alerts" className={nav}>
              Alerts
            </Link>
            <Link href="/settings" className={nav}>
              Settings
            </Link>
          </nav>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
        <footer className="mx-auto max-w-6xl px-4 pb-8 text-xs text-zinc-600 dark:text-zinc-400">
          Waits are estimated from AIS positions and port zones drawn around each port&apos;s terminals. A forecast is a planning aid, not a
          berthing schedule: confirm with your forwarder or the terminal.
        </footer>
      </body>
    </html>
  );
}

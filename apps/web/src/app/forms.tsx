"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import { box, button, input } from "@/lib/styles";
import { addWatch, saveWebhook, type FormState } from "./actions";

const initial: FormState = { error: null };
const wide = `${input} w-full`;
const Field = ({ name, children }: { name: string; children: ReactNode }) => (
  <label className="flex min-w-0 flex-col gap-1 text-sm">
    {name}
    {children}
  </label>
);
const Submit = ({ pending, state, children }: { pending: boolean; state: FormState; children: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-3">
    <button disabled={pending} className={button}>
      {pending ? "Working…" : children}
    </button>
    <p role="status" className="min-w-0 text-sm break-words">
      {state.done ? <span className="text-emerald-700 dark:text-emerald-400">{state.done}. </span> : null}
      {state.error ? <span className="text-red-700 dark:text-red-400">{state.error}</span> : null}
    </p>
  </div>
);
// React resets a form once its action returns, so what was typed is kept here in case the action was refused.
const useText = (first = "") => {
  const [value, set] = useState(first);
  return { value, onChange: (e: { target: { value: string } }) => set(e.target.value) };
};

/** Reloads the server-rendered page on an interval, so new numbers and alerts show up by themselves. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

export function WatchForm({ ports, mmsi }: { ports: { code: string; name: string }[]; mmsi?: string }) {
  const [state, action, pending] = useActionState(addWatch, initial);
  const [kind, setKind] = useState(mmsi ? "vessel" : "port");
  const ship = useText(mmsi ?? "");
  const label = useText();
  const threshold = useText("24");
  return (
    <form action={action} className={box}>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field name="Watch">
          <select name="kind" className={input} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="port">A port&apos;s expected wait</option>
            <option value="vessel">A ship waiting at anchor</option>
          </select>
        </Field>
        {kind === "port" ? (
          <Field name="Port">
            <select name="portCode" className={input}>
              {ports.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Field name="Ship MMSI">
            <input name="mmsi" inputMode="numeric" pattern="[0-9]{9}" required className={wide} placeholder="419000001" {...ship} />
          </Field>
        )}
        <Field name="Alert after (hours)">
          <input name="thresholdHours" type="number" min="1" max="720" required className={wide} {...threshold} />
        </Field>
        <Field name="Label">
          <input name="label" required maxLength={80} className={wide} placeholder="Booking 4471, Nhava Sheva exports" {...label} />
        </Field>
      </div>
      <Submit pending={pending} state={state}>
        Add watch
      </Submit>
    </form>
  );
}

export function WebhookForm({ url }: { url: string | null }) {
  const [state, action, pending] = useActionState(saveWebhook, initial);
  const text = useText(url ?? "");
  return (
    <form action={action} className={box}>
      <Field name="Webhook URL (HTTPS). Leave empty to stop sending.">
        <input name="webhookUrl" type="url" className={wide} placeholder="https://hooks.example.com/port-alerts" {...text} />
      </Field>
      <Submit pending={pending} state={state}>
        Save
      </Submit>
      {state.secret ? (
        <p className="text-sm">
          Signing secret, shown once: <code className="break-all">{state.secret}</code>
        </p>
      ) : null}
    </form>
  );
}

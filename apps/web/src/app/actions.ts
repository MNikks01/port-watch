"use server";

import { revalidatePath } from "next/cache";
import { apiDelete, apiPost, apiPut, Id, WebhookSavedSchema } from "@/lib/api";

export type FormState = { error: string | null; done?: string; secret?: string };

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};
const fail = (error: string): FormState => ({ error });
const refresh = () => revalidatePath("/", "layout");

export async function addWatch(_prev: FormState, form: FormData): Promise<FormState> {
  const kind = field(form, "kind");
  const thresholdHours = Number(field(form, "thresholdHours"));
  const label = field(form, "label");
  const body =
    kind === "vessel"
      ? { kind, mmsi: Number(field(form, "mmsi")), thresholdHours, label }
      : { kind: "port", portCode: field(form, "portCode"), thresholdHours, label };
  const res = await apiPost("/v1/watches", body);
  if (!res.ok) return fail(res.error);
  refresh();
  return { error: null, done: "Watching" };
}

export async function removeWatch(form: FormData): Promise<void> {
  await apiDelete(`/v1/watches/${Id.parse(form.get("id"))}`);
  refresh();
}

export async function saveWebhook(_prev: FormState, form: FormData): Promise<FormState> {
  const url = field(form, "webhookUrl");
  const res = await apiPut("/v1/settings", { webhookUrl: url || null });
  if (!res.ok) return fail(res.error);
  refresh();
  const { secret } = WebhookSavedSchema.parse(res.data);
  return secret ? { error: null, done: "Saved", secret } : { error: null, done: "Webhook removed" };
}

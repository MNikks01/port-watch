import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { Forecast } from "./forecast.js";

/** The numbers an outlook is written from. Only figures this service computed: no text from the AIS feed. */
export interface OutlookInput {
  port: string;
  waiting: number;
  berths48h: number;
  f: Forecast;
  /** Median wait per day for the last week, oldest first. */
  daily: { day: string; medianH: number }[];
}
export interface Outlook {
  text: string;
  by: "claude" | "rules";
}
export interface OutlookWriter {
  readonly enabled: boolean;
  write(input: OutlookInput, signal?: AbortSignal): Promise<string>;
}

const hours = (n: number) => `${Math.round(n)} h`;

/** A trend from the last week's daily medians: the last two days against the three before them. */
export function trend(daily: { medianH: number }[]): "rising" | "falling" | "steady" | null {
  if (daily.length < 4) return null;
  const avg = (xs: { medianH: number }[]) => xs.reduce((s, d) => s + d.medianH, 0) / xs.length;
  const recent = avg(daily.slice(-2));
  const before = avg(daily.slice(-5, -2));
  if (before === 0) return recent > 0 ? "rising" : "steady";
  const change = recent / before - 1;
  return change > 0.2 ? "rising" : change < -0.2 ? "falling" : "steady";
}

/** The outlook without a model: what the numbers say, and what an exporter might do about it. */
export function ruleOutlook(i: OutlookInput): string {
  const f = i.f;
  if (f.forecastH === null) return `Not enough recent port calls at ${i.port} to forecast a wait yet.`;
  const t = trend(i.daily);
  const range = f.lowH !== null && f.highH !== null ? ` (likely ${hours(f.lowH)} to ${hours(f.highH)})` : "";
  const first = `A ship arriving at ${i.port} now should wait about ${hours(f.forecastH)} at anchor${range}, with ${i.waiting} ships in the queue.`;
  const second =
    f.level === "congested"
      ? "That is congested: allow extra days before cut-off and ask your forwarder about an alternative port."
      : f.level === "busy"
        ? "That is busy: build a day of slack into delivery dates."
        : "That is normal for the port.";
  const third =
    t === "rising"
      ? " Waits have been rising over the last two days."
      : t === "falling"
        ? " Waits have been easing over the last two days."
        : "";
  return `${first} ${second}${third}`;
}

const Reply = z.object({ outlook: z.string().min(1).max(500) });

export const SYSTEM = [
  "You write a two-sentence port congestion note for Indian exporters and their freight forwarders.",
  "You get one port's numbers: ships waiting at anchor, berthings in the last 48 hours, a forecast wait with a likely range, and a week of daily median waits.",
  "Sentence one: the expected wait and whether it is getting better or worse. Sentence two: one practical step for an exporter with cargo due there.",
  "Use only the numbers given, rounded to whole hours. Never invent vessel names, causes such as weather or strikes, or figures.",
].join(" ");

/** Claude writes the note, with structured output so the reply is schema-checked. */
export class ClaudeOutlook implements OutlookWriter {
  readonly enabled = true;
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    private readonly model: string,
    timeoutMs: number,
    baseURL?: string,
  ) {
    // Writing a note has no side effects, so the SDK's own retries (429, 5xx, connection errors) are safe.
    this.client = new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 2, ...(baseURL ? { baseURL } : {}) });
  }

  async write(input: OutlookInput, signal?: AbortSignal): Promise<string> {
    const response = await this.client.messages.create(
      {
        model: this.model,
        max_tokens: 400,
        output_config: { format: zodOutputFormat(Reply) },
        system: SYSTEM,
        messages: [{ role: "user", content: JSON.stringify(input) }],
      },
      signal ? { signal } : {},
    );
    if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens")
      throw new Error(`model stopped: ${response.stop_reason}`);
    return Reply.parse(JSON.parse(response.content.map((b) => (b.type === "text" ? b.text : "")).join(""))).outlook;
  }
}

export const noOutlook: OutlookWriter = { enabled: false, write: () => Promise.reject(new Error("ANTHROPIC_API_KEY is not set")) };

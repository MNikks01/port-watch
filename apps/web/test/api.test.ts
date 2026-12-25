import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { apiGet, apiPost, Id, NotConfigured, PortListSchema } from "@/lib/api";

const reply = (status: number, body: unknown) => {
  const calls: RequestInit[] = [];
  const impl: typeof fetch = (_url, init) => {
    calls.push(init ?? {});
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return Object.assign(impl, { calls });
};
const Schema = z.object({ watches: z.array(z.object({ id: z.number() })) });

describe("API client", () => {
  beforeEach(() => {
    process.env.WEB_API_KEY = "pw_test";
  });
  afterEach(() => {
    delete process.env.API_URL;
    delete process.env.WEB_API_KEY;
  });

  it("sends the server-side key and validates the response", async () => {
    const f = reply(200, { watches: [] });
    expect(await apiGet("/v1/watches", Schema, f)).toEqual({ watches: [] });
    expect(f.calls[0]!.headers).toMatchObject({ authorization: "Bearer pw_test" });
    await expect(apiGet("/v1/watches", Schema, reply(200, { watches: [{ id: "x" }] }))).rejects.toThrow();
  });

  it("maps 404 to null, shows 4xx messages to forms and throws on 5xx", async () => {
    expect(await apiGet("/x", Schema, reply(404, {}))).toBeNull();
    await expect(apiGet("/x", Schema, reply(503, {}))).rejects.toThrow(/API 503/);
    expect(await apiPost("/v1/watches", {}, reply(400, { error: "text: Required" }))).toEqual({
      ok: false,
      error: "text: Required",
    });
    const invalid = {
      error: "Invalid request",
      issues: { formErrors: [], fieldErrors: { label: ["Too long"], thresholdHours: ["Too small"] } },
    };
    expect(await apiPost("/v1/watches", {}, reply(400, invalid))).toEqual({
      ok: false,
      error: "label: Too long; thresholdHours: Too small",
    });
    expect(await apiPost("/v1/watches", {}, reply(201, { id: 1 }))).toEqual({ ok: true, data: { id: 1 } });
    await expect(apiPost("/v1/watches", {}, reply(500, {}))).rejects.toThrow(/API 500/);
  });

  it("refuses to run without a key or with a malformed API_URL", async () => {
    delete process.env.WEB_API_KEY;
    await expect(apiGet("/x", Schema, reply(200, {}))).rejects.toBeInstanceOf(NotConfigured);
    process.env.WEB_API_KEY = "pw_test";
    process.env.API_URL = "not a url";
    await expect(apiGet("/x", Schema, reply(200, {}))).rejects.toThrow();
  });

  it("accepts only positive integer ids", () => {
    expect(Id.safeParse("12").success).toBe(true);
    for (const bad of ["0", "-1", "1.5", "abc", "../x"]) expect(Id.safeParse(bad).success).toBe(false);
  });

  it("reads the ports list the API sends", () => {
    const port = {
      code: "INNSA",
      name: "Nhava Sheva (JNPA)",
      lat: 18.95,
      lon: 72.95,
      waiting: 3,
      berthed: 0,
      berths48h: 4,
      medianH: 25,
      p75H: 32.5,
      forecastH: 31.6,
      lowH: 22.1,
      highH: 41.1,
      level: "busy",
      updatedAt: "2026-12-25T10:00:00.000Z",
      outlook: { by: "rules", text: "A ship arriving now should wait about 32 h." },
    };
    expect(PortListSchema.parse({ ports: [port] }).ports[0]!.level).toBe("busy");
    expect(PortListSchema.safeParse({ ports: [{ ...port, level: "jammed" }] }).success).toBe(false);
  });
});

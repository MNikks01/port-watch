import { describe, expect, it } from "vitest";
import { advance } from "../../src/modules/ports/calls.js";
import { expectedBerthAt, forecast, quantile } from "../../src/modules/ports/forecast.js";
import { distanceKm, zoneOf, type Port } from "../../src/modules/ports/geo.js";
import { ruleOutlook, trend } from "../../src/modules/ports/outlook.js";
import { decide, type PortState, type WaitingShip } from "../../src/modules/ports/watch.js";

const nhava: Port = { id: 1, code: "INNSA", name: "Nhava Sheva", lat: 18.95, lon: 72.95, berthKm: 4, anchorageKm: 30 };
const mundra: Port = { id: 2, code: "INMUN", name: "Mundra", lat: 22.74, lon: 69.7, berthKm: 5, anchorageKm: 30 };
const ports = [nhava, mundra];
const at = (h: number) => new Date(Date.UTC(2026, 11, 20) + h * 3_600_000);
const berth = { lat: 18.951, lon: 72.951 };
const anchorage = { lat: 19.1, lon: 72.95 };
const sea = { lat: 18.95, lon: 72.0 };

describe("geography", () => {
  it("measures great-circle distance", () => {
    expect(distanceKm(18.95, 72.95, 22.74, 69.7)).toBeCloseTo(537, -1);
    expect(distanceKm(0, 0, 0, 0)).toBe(0);
  });
  it("puts a position in a port's berth or anchorage zone, or nowhere", () => {
    expect(zoneOf(berth.lat, berth.lon, ports)).toEqual({ port: nhava, zone: "berth" });
    expect(zoneOf(anchorage.lat, anchorage.lon, ports)).toEqual({ port: nhava, zone: "anchorage" });
    expect(zoneOf(sea.lat, sea.lon, ports)).toBeNull();
  });
});

describe("port calls from position reports", () => {
  it("starts waiting when a ship slows in the anchorage, but not while it steams through", () => {
    expect(advance(null, { ts: at(0), ...anchorage, sog: 12 }, ports)).toEqual([]);
    expect(advance(null, { ts: at(1), ...anchorage, sog: 0.4 }, ports)).toEqual([
      { type: "open", portId: 1, status: "waiting", at: at(1) },
    ]);
  });
  it("berths a waiting ship, and a ship that goes straight alongside waited zero hours", () => {
    expect(advance({ portId: 1, status: "waiting" }, { ts: at(5), ...berth, sog: 0 }, ports)).toEqual([{ type: "berth", at: at(5) }]);
    expect(advance(null, { ts: at(5), ...berth, sog: 0 }, ports)).toEqual([{ type: "open", portId: 1, status: "berthed", at: at(5) }]);
  });
  it("departs when the ship leaves, with or without berthing", () => {
    expect(advance({ portId: 1, status: "berthed" }, { ts: at(9), ...sea, sog: 14 }, ports)).toEqual([
      { type: "depart", at: at(9), berthed: true },
    ]);
    expect(advance({ portId: 1, status: "waiting" }, { ts: at(9), ...sea, sog: 14 }, ports)).toEqual([
      { type: "depart", at: at(9), berthed: false },
    ]);
  });
  it("keeps state while a ship moves around inside the same port", () => {
    expect(advance({ portId: 1, status: "berthed" }, { ts: at(9), ...anchorage, sog: 3 }, ports)).toEqual([]);
    expect(advance({ portId: 1, status: "waiting" }, { ts: at(9), ...anchorage, sog: 5 }, ports)).toEqual([]);
  });
  it("closes one port's call and opens the next when a ship turns up at another port", () => {
    const next = advance({ portId: 1, status: "berthed" }, { ts: at(40), lat: 22.741, lon: 69.701, sog: 0 }, ports);
    expect(next.map((c) => c.type)).toEqual(["depart", "open"]);
  });
});

describe("wait forecast", () => {
  it("interpolates quantiles", () => {
    expect(quantile([10, 20, 30, 40], 0.5)).toBe(25);
    expect(quantile([10, 20, 30, 40], 0.25)).toBe(17.5);
    expect(quantile([], 0.5)).toBeNull();
  });
  it("blends the queue (Little's law) with last week's median", () => {
    // 4 berthings in 48 h is one per 12 h, so 3 ships ahead is 36 h; last week's median is 25 h.
    expect(forecast({ waiting: 3, berths48h: 4, waits: [40, 10, 30, 20] })).toEqual({
      medianH: 25,
      p75H: 32.5,
      forecastH: 31.6,
      lowH: 22.1,
      highH: 41.1,
      level: "busy",
    });
  });
  it("falls back to whichever view it has, and to unknown with neither", () => {
    expect(forecast({ waiting: 0, berths48h: 0, waits: [6] }).forecastH).toBe(6);
    expect(forecast({ waiting: 10, berths48h: 12, waits: [] })).toMatchObject({ forecastH: 40, level: "congested", lowH: 28, highH: 52 });
    expect(forecast({ waiting: 4, berths48h: 0, waits: [] })).toMatchObject({ forecastH: null, level: "unknown" });
  });
  it("estimates when a queued ship berths at the recent pace", () => {
    expect(expectedBerthAt(2, 4, at(0))).toEqual(at(24));
    expect(expectedBerthAt(1, 0, at(0))).toBeNull();
  });
});

describe("outlook notes", () => {
  it("reads a trend from the last two days against the three before", () => {
    const days = (xs: number[]) => xs.map((medianH) => ({ medianH }));
    expect(trend(days([10, 10, 10, 20, 22]))).toBe("rising");
    expect(trend(days([30, 30, 30, 10, 12]))).toBe("falling");
    expect(trend(days([10, 11, 10, 10, 11]))).toBe("steady");
    expect(trend(days([10, 20]))).toBeNull();
  });
  it("writes a note from the numbers alone", () => {
    const f = forecast({ waiting: 10, berths48h: 12, waits: [] });
    const text = ruleOutlook({ port: "Mundra", waiting: 10, berths48h: 12, f, daily: [] });
    expect(text).toBe(
      "A ship arriving at Mundra now should wait about 40 h at anchor (likely 28 h to 52 h), with 10 ships in the queue. That is congested: allow extra days before cut-off and ask your forwarder about an alternative port.",
    );
    expect(
      ruleOutlook({ port: "Kochi", waiting: 0, berths48h: 0, f: forecast({ waiting: 0, berths48h: 0, waits: [] }), daily: [] }),
    ).toMatch(/Not enough/);
  });
});

describe("alert decisions", () => {
  const state = (forecastH: number | null): PortState => ({
    portId: 1,
    name: "Nhava Sheva",
    waiting: 9,
    f: { medianH: 20, p75H: 30, forecastH, lowH: forecastH && forecastH - 5, highH: forecastH && forecastH + 5, level: "busy" },
  });
  const ship: WaitingShip = {
    mmsi: 419000001,
    name: "DEMO TRADER",
    portId: 1,
    portName: "Nhava Sheva",
    waitedH: 30,
    expectedBerthAt: at(6),
  };

  it("opens a port alert over the threshold and clears it only 10% below", () => {
    const w = { id: 1, kind: "port" as const, portId: 1, thresholdHours: 24, open: false };
    const [opened] = decide([w], new Map([[1, state(30)]]), new Map());
    expect(opened).toMatchObject({ watchId: 1, action: "open", hours: 30, mmsi: null });
    expect(opened && "message" in opened && opened.message).toBe(
      "Expected wait at Nhava Sheva is 30 h (likely 25 h to 35 h), over your 24 h limit. 9 ships are waiting.",
    );
    const open = { ...w, open: true };
    expect(decide([open], new Map([[1, state(23)]]), new Map())).toEqual([]);
    expect(decide([open], new Map([[1, state(21)]]), new Map())).toEqual([{ watchId: 1, action: "resolve" }]);
    expect(decide([open], new Map([[1, state(null)]]), new Map())).toEqual([{ watchId: 1, action: "resolve" }]);
  });
  it("opens a ship alert once it has waited too long, and resolves it when the ship is no longer waiting", () => {
    const w = { id: 2, kind: "vessel" as const, mmsi: ship.mmsi, thresholdHours: 24, open: false };
    const [opened] = decide([w], new Map(), new Map([[ship.mmsi, ship]]));
    expect(opened && "message" in opened && opened.message).toBe(
      "DEMO TRADER has waited 30 h at Nhava Sheva, over your 24 h limit. Expected alongside around 2026-12-20 06:00 UTC.",
    );
    expect(decide([w], new Map(), new Map([[ship.mmsi, { ...ship, waitedH: 10 }]]))).toEqual([]);
    expect(decide([{ ...w, open: true }], new Map(), new Map())).toEqual([{ watchId: 2, action: "resolve" }]);
  });
});

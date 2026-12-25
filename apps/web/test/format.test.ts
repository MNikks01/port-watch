import { describe, expect, it } from "vitest";
import { hours, plural, when } from "../src/lib/format";

describe("format", () => {
  it("shows times in UTC", () => expect(when("2026-12-22T09:05:00Z")).toBe("22 Dec, 09:05 UTC"));
  it("rounds hours and shows a dash for none", () => {
    expect(hours(31.6)).toBe("32 h");
    expect(hours(0)).toBe("0 h");
    expect(hours(null)).toBe("–");
  });
  it("pluralises", () => {
    expect(plural(1, "ship")).toBe("1 ship");
    expect(plural(1200, "ship")).toBe("1,200 ships");
  });
});

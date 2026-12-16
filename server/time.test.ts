import { describe, expect, it } from "vitest";
import {
  addDays,
  daysBetween,
  isDate,
  istDate,
  istStamp,
  lastDayOfMonth,
  parseTs,
  ts,
  weekStart,
} from "./time.js";

describe("time helpers", () => {
  it("writes RFC 3339 UTC with whole seconds", () => {
    expect(ts(new Date("2026-12-16T09:05:07.891Z"))).toBe("2026-12-16T09:05:07Z");
  });

  it("parses RFC 3339 strictly", () => {
    expect(parseTs("2026-12-16T09:05:07Z")?.toISOString()).toBe("2026-12-16T09:05:07.000Z");
    expect(parseTs("2026-12-16T14:35:07+05:30")?.toISOString()).toBe("2026-12-16T09:05:07.000Z");
    expect(parseTs("2026-12-16")).toBeNull();
    expect(parseTs("")).toBeNull();
    expect(parseTs("2026-13-45T99:00:00Z")).toBeNull();
  });

  it("uses Kolkata midnight for the day", () => {
    expect(istDate(new Date("2026-12-15T18:29:59Z"))).toBe("2026-12-15");
    expect(istDate(new Date("2026-12-15T18:30:00Z"))).toBe("2026-12-16");
  });

  it("shows a stamp in Kolkata time", () => {
    expect(istStamp("2026-12-16T03:30:00Z")).toBe("2026-12-16 09:00");
    expect(istStamp("")).toBe("");
  });

  it("validates dates", () => {
    expect(isDate("2026-02-28")).toBe(true);
    expect(isDate("2026-02-30")).toBe(false);
    expect(isDate("2026-2-3")).toBe(false);
    expect(isDate("")).toBe(false);
  });

  it("does date arithmetic", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(daysBetween("2026-12-01", "2026-12-16")).toBe(15);
    expect(lastDayOfMonth(2026, 2)).toBe("2026-02-28");
    expect(lastDayOfMonth(2028, 2)).toBe("2028-02-29");
  });

  it("starts the week on Monday", () => {
    expect(weekStart("2026-12-16")).toBe("2026-12-14"); // Wednesday
    expect(weekStart("2026-12-14")).toBe("2026-12-14"); // Monday
    expect(weekStart("2026-12-20")).toBe("2026-12-14"); // Sunday
  });
});

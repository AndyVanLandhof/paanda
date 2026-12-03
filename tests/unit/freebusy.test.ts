import { describe, expect, it } from "vitest";
import { checkBusy, findFree } from "@/lib/voice/freebusy";
import { ev } from "./fixtures";

const ctx = { me: "Andy", partner: "Sam" };
const SAT_PM = { start: "2026-12-05T12:00", end: "2026-12-05T17:00" };
const slots = (list: { start: string; end: string }[]) => list.map((s) => `${s.start.slice(11)}-${s.end.slice(11)}`);

describe("findFree", () => {
  it("one person: Andy's football blocks him, not Sam", () => {
    const cal = [ev("2026-12-05", "Football", { time: "14:00", end: "15:30", people: ["Andy"] })];
    expect(slots(findFree(cal, SAT_PM, "me", ctx))).toEqual(["12:00-14:00", "15:30-17:00"]);
    expect(slots(findFree(cal, SAT_PM, "partner", ctx))).toEqual(["12:00-17:00"]);
  });

  it("both of us: either person's events block shared free time", () => {
    const cal = [
      ev("2026-12-05", "Football", { time: "14:00", end: "15:00", people: ["Andy"] }),
      ev("2026-12-05", "Hair", { time: "12:30", end: "13:00", people: ["Sam"] }),
    ];
    expect(slots(findFree(cal, SAT_PM, "both", ctx))).toEqual(["12:00-12:30", "13:00-14:00", "15:00-17:00"]);
  });

  it("events for nobody in particular are for both of us", () => {
    const cal = [ev("2026-12-05", "Lunch with Mum", { time: "12:00", end: "14:00" })];
    expect(slots(findFree(cal, SAT_PM, "me", ctx))).toEqual(["14:00-17:00"]);
    expect(slots(findFree(cal, SAT_PM, "partner", ctx))).toEqual(["14:00-17:00"]);
  });

  it("back-to-back events leave no gap between them", () => {
    const cal = [
      ev("2026-12-05", "A", { time: "12:00", end: "13:00" }),
      ev("2026-12-05", "B", { time: "13:00", end: "14:00" }),
      ev("2026-12-05", "C", { time: "14:00", end: "16:00" }),
    ];
    expect(slots(findFree(cal, SAT_PM, "both", ctx))).toEqual(["16:00-17:00"]);
  });

  it("an all-day event blocks the whole day", () => {
    const cal = [ev("2026-12-05", "Wedding", { allDay: true })];
    expect(findFree(cal, SAT_PM, "both", ctx)).toEqual([]);
  });

  it("an untimed afternoon entry from the kitchen calendar blocks the afternoon", () => {
    const cal = [ev("2026-12-05", "Party", { slot: "afternoon" })];
    expect(findFree(cal, SAT_PM, "both", ctx)).toEqual([]);
  });

  it("a timed event with no end takes an hour; gaps shorter than min_duration are dropped", () => {
    const cal = [
      ev("2026-12-05", "Call", { time: "12:20" }),
      ev("2026-12-05", "Walk", { time: "13:40", end: "16:50" }),
    ];
    expect(slots(findFree(cal, SAT_PM, "both", { ...ctx, minDuration: 30 }))).toEqual([]);
    expect(slots(findFree(cal, SAT_PM, "both", { ...ctx, minDuration: 15 }))).toEqual(["12:00-12:20", "13:20-13:40"]);
  });

  it("across several days, only waking hours (08:00–22:00) count", () => {
    const cal = [ev("2026-12-05", "Out", { allDay: true })];
    const r = findFree(cal, { start: "2026-12-05T00:00", end: "2026-12-07T00:00" }, "both", ctx);
    expect(r).toEqual([{ start: "2026-12-06T08:00", end: "2026-12-06T22:00" }]);
  });
});

describe("checkBusy", () => {
  const cal = [
    ev("2026-12-04", "Football", { time: "19:00", end: "21:00", people: ["Andy"] }),
    ev("2026-12-04", "Book club", { time: "20:00", end: "21:00", people: ["Sam"] }),
    ev("2026-12-04", "Bins", { allDay: true }),
  ];
  const fri7 = { start: "2026-12-04T19:00", end: "2026-12-04T20:00" };
  it("finds clashes for me only", () => {
    expect(checkBusy(cal, fri7, "me", ctx).map((e) => e.text)).toEqual(["Football", "Bins"]);
  });
  it("finds clashes for both", () => {
    expect(checkBusy(cal, { start: "2026-12-04T20:00", end: "2026-12-04T20:30" }, "both", ctx).map((e) => e.text)).toEqual(["Football", "Book club", "Bins"]);
  });
  it("touching but not overlapping is not a clash", () => {
    expect(checkBusy(cal.slice(0, 1), { start: "2026-12-04T21:00", end: "2026-12-04T22:00" }, "me", ctx)).toEqual([]);
  });
});

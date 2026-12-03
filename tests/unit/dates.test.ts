import { describe, expect, it } from "vitest";
import { localNow, resolveWhen } from "@/lib/voice/dates";

const TZ = "Europe/London";
// Thursday 3 December 2026, 15:00 in London (GMT)
const THU = new Date("2026-12-03T15:00:00Z");
// Sunday 6 December 2026, 10:00
const SUN = new Date("2026-12-06T10:00:00Z");
// Saturday 5 December 2026, 09:00
const SAT = new Date("2026-12-05T09:00:00Z");

function range(phrase: string, now = THU) {
  const r = resolveWhen(phrase, now, TZ);
  if (!r.ok) throw new Error(`${phrase}: ${"error" in r ? r.error : r.question}`);
  return [r.range.start, r.range.end, r.range.timed] as const;
}

describe("resolveWhen: fixed meanings (now = Thu 3 Dec 2026 15:00)", () => {
  it.each([
    ["today", "2026-12-03T00:00", "2026-12-04T00:00", false],
    ["tomorrow", "2026-12-04T00:00", "2026-12-05T00:00", false],
    ["day after tomorrow", "2026-12-05T00:00", "2026-12-06T00:00", false],
    ["tonight", "2026-12-03T18:00", "2026-12-03T22:00", false],
    ["tomorrow evening", "2026-12-04T18:00", "2026-12-04T22:00", false],
    ["tomorrow morning", "2026-12-04T08:00", "2026-12-04T12:00", false],
    ["after work", "2026-12-03T17:30", "2026-12-03T22:00", false],
    ["friday after work", "2026-12-04T17:30", "2026-12-04T22:00", false],
    ["saturday afternoon", "2026-12-05T12:00", "2026-12-05T17:00", false],
    ["Saturday lunchtime", "2026-12-05T12:00", "2026-12-05T14:00", false],
    ["this weekend", "2026-12-05T00:00", "2026-12-07T00:00", false],
    ["this week", "2026-12-03T00:00", "2026-12-07T00:00", false],
    ["next week", "2026-12-07T00:00", "2026-12-14T00:00", false],
    ["thursday", "2026-12-03T00:00", "2026-12-04T00:00", false],
    ["on monday", "2026-12-07T00:00", "2026-12-08T00:00", false],
    ["next tuesday", "2026-12-08T00:00", "2026-12-09T00:00", false],
    ["next thursday", "2026-12-10T00:00", "2026-12-11T00:00", false],
    ["the 14th", "2026-12-14T00:00", "2026-12-15T00:00", false],
    ["the 2nd", "2027-01-02T00:00", "2027-01-03T00:00", false],
    ["14th of march", "2027-03-14T00:00", "2027-03-15T00:00", false],
    ["march 14", "2027-03-14T00:00", "2027-03-15T00:00", false],
    ["2026-12-20", "2026-12-20T00:00", "2026-12-21T00:00", false],
  ])("%s", (phrase, start, end, timed) => {
    expect(range(phrase)).toEqual([start, end, timed]);
  });
});

describe("resolveWhen: times", () => {
  it.each([
    ["next tuesday at 10am", "2026-12-08T10:00", "2026-12-08T11:00"],
    ["tuesday at 3", "2026-12-08T15:00", "2026-12-08T16:00"], // 1–6 means pm
    ["saturday from 2 till 5", "2026-12-05T14:00", "2026-12-05T17:00"],
    ["saturday 2-5pm", "2026-12-05T14:00", "2026-12-05T17:00"],
    ["friday at 7pm", "2026-12-04T19:00", "2026-12-04T20:00"],
    ["friday at seven in the evening", "2026-12-04T19:00", "2026-12-04T20:00"],
    ["tomorrow morning at 9", "2026-12-04T09:00", "2026-12-04T10:00"],
    ["friday at 19:30", "2026-12-04T19:30", "2026-12-04T20:30"],
    ["friday at half past seven pm", "2026-12-04T19:30", "2026-12-04T20:30"],
    ["monday at noon for 2 hours", "2026-12-07T12:00", "2026-12-07T14:00"],
    ["monday 10am for half an hour", "2026-12-07T10:00", "2026-12-07T10:30"],
    ["sunday from 10 till 2", "2026-12-06T10:00", "2026-12-06T14:00"],
    ["2026-12-08T10:00 to 11:30", "2026-12-08T10:00", "2026-12-08T11:30"],
  ])("%s", (phrase, start, end) => {
    expect(range(phrase).slice(0, 2)).toEqual([start, end]);
  });
});

describe("resolveWhen: ambiguity is asked about, not guessed", () => {
  it("'next Friday' on a Thursday: tomorrow or the week after", () => {
    const r = resolveWhen("next friday", THU, TZ);
    expect(r.ok).toBe(false);
    if (r.ok || !("ambiguous" in r)) throw new Error("expected ambiguity");
    expect(r.ambiguous.map((x) => x.start.slice(0, 10))).toEqual(["2026-12-04", "2026-12-11"]);
    expect(r.question).toMatch(/Friday the 4th/);
  });
  it("'next Friday' on a Saturday is just the coming Friday", () => {
    expect(range("next friday", SAT).slice(0, 1)).toEqual(["2026-12-11T00:00"]);
  });
  it("a bare 7–11 o'clock with no clue asks morning or evening", () => {
    const r = resolveWhen("friday at 8", THU, TZ);
    expect(r.ok).toBe(false);
    if (r.ok || !("ambiguous" in r)) throw new Error("expected ambiguity");
    expect(r.ambiguous.map((x) => x.start)).toEqual(["2026-12-04T08:00", "2026-12-04T20:00"]);
  });
  it("'next weekend' on a weekday asks which", () => {
    const r = resolveWhen("next weekend", THU, TZ);
    expect(r.ok).toBe(false);
  });
  it("gibberish is an error, not a guess", () => {
    expect(resolveWhen("whenever", THU, TZ).ok).toBe(false);
  });
});

describe("resolveWhen: week boundaries", () => {
  it("on Sunday, 'this week' is just today and 'next week' starts tomorrow", () => {
    expect(range("this week", SUN)).toEqual(["2026-12-06T00:00", "2026-12-07T00:00", false]);
    expect(range("next week", SUN)).toEqual(["2026-12-07T00:00", "2026-12-14T00:00", false]);
  });
  it("on Sunday, 'monday' is tomorrow and 'sunday' is today", () => {
    expect(range("monday", SUN)[0]).toBe("2026-12-07T00:00");
    expect(range("sunday", SUN)[0]).toBe("2026-12-06T00:00");
  });
  it("on Saturday, 'this weekend' starts today", () => {
    expect(range("this weekend", SAT)).toEqual(["2026-12-05T00:00", "2026-12-07T00:00", false]);
  });
  it("across a year end", () => {
    expect(range("next week", new Date("2026-12-30T12:00:00Z"))).toEqual(["2027-01-04T00:00", "2027-01-11T00:00", false]);
    expect(range("tomorrow", new Date("2026-12-31T12:00:00Z"))[0]).toBe("2027-01-01T00:00");
  });
});

describe("resolveWhen: clock changes (Europe/London)", () => {
  // Clocks go back at 02:00 BST on Sunday 25 October 2026 (01:00 UTC).
  it("local date is right either side of the change", () => {
    expect(localNow(new Date("2026-10-24T23:30:00Z"), TZ)).toMatchObject({ date: "2026-10-25", minutes: 30 }); // 00:30 BST
    expect(localNow(new Date("2026-10-25T01:30:00Z"), TZ)).toMatchObject({ date: "2026-10-25", minutes: 90 }); // 01:30 GMT
  });
  it("'tomorrow at 10am' is wall-clock 10:00 after the clocks go back", () => {
    expect(range("tomorrow at 10am", new Date("2026-10-24T20:00:00Z")).slice(0, 2)).toEqual(["2026-10-25T10:00", "2026-10-25T11:00"]);
  });
  it("late on Saturday in BST, 'today' is still Saturday", () => {
    // 23:30 BST on Sat 24 Oct = 22:30 UTC
    expect(range("today", new Date("2026-10-24T22:30:00Z"))[0]).toBe("2026-10-24T00:00");
  });
  it("spring forward: 'tonight' on 29 March is 18:00–22:00 local", () => {
    expect(range("tonight", new Date("2026-03-29T12:00:00Z"))).toEqual(["2026-03-29T18:00", "2026-03-29T22:00", false]);
  });
});

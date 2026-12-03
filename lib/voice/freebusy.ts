import type { Entry } from "../types";
import { addDays, at, toMinutes } from "./dates";

/**
 * Free/busy computed in code from the real entries.
 * - all-day entries block the whole day
 * - timed entries block start–end (an hour if no end)
 * - untimed entries (e.g. from the kitchen calendar) block their section of the day:
 *   morning 08:00–12:00, afternoon 12:00–17:00, evening 18:00–22:00
 * - free time is only looked for between 08:00 and 22:00 ("waking hours")
 * - the app has no travel time, so buffer defaults to 0 minutes
 */

export type Whom = "me" | "partner" | "both";

export const SLOT_WINDOWS = { morning: [480, 720], afternoon: [720, 1020], evening: [1080, 1320] } as const;
export const WAKING = [480, 1320] as const;

export interface Interval {
  start: string; // local YYYY-MM-DDTHH:MM
  end: string;
}

export function entryInterval(e: Entry): Interval {
  if (e.allDay) return { start: at(e.date, 0), end: at(e.date, 1440) };
  if (e.time) {
    const s = toMinutes(e.time);
    let en = e.end ? toMinutes(e.end) : s + 60;
    if (en <= s) en = s + 60;
    return { start: at(e.date, s), end: at(e.date, en) };
  }
  const [s, en] = SLOT_WINDOWS[e.slot];
  return { start: at(e.date, s), end: at(e.date, en) };
}

/** Is this entry on the calendar of the person/people asked about? Empty people = both of us. */
export function concerns(e: Entry, whom: Whom, me: string | null, partner: string | null): boolean {
  const people = (e.people ?? []).map((p) => p.toLowerCase());
  if (people.length === 0 || whom === "both") return true;
  const target = whom === "me" ? me : partner;
  return target ? people.includes(target.toLowerCase()) : true;
}

const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;

export interface Ctx {
  me: string | null;
  partner: string | null;
  bufferMinutes?: number;
}

export function checkBusy(entries: Entry[], range: Interval, whom: Whom, ctx: Ctx): Entry[] {
  const buf = ctx.bufferMinutes ?? 0;
  return entries
    .filter((e) => concerns(e, whom, ctx.me, ctx.partner))
    .filter((e) => overlaps(pad(entryInterval(e), buf), range));
}

export function findFree(entries: Entry[], range: Interval, whom: Whom, ctx: Ctx & { minDuration?: number }): Interval[] {
  const minDur = ctx.minDuration ?? 30;
  const buf = ctx.bufferMinutes ?? 0;
  const busy = entries
    .filter((e) => concerns(e, whom, ctx.me, ctx.partner))
    .map((e) => pad(entryInterval(e), buf))
    .sort((a, b) => a.start.localeCompare(b.start));

  const free: Interval[] = [];
  for (let d = range.start.slice(0, 10); d <= range.end.slice(0, 10); d = addDays(d, 1)) {
    const dayStart = later(range.start, at(d, WAKING[0]));
    const dayEnd = earlier(range.end, at(d, WAKING[1]));
    if (dayStart >= dayEnd) continue;
    let cursor = dayStart;
    for (const b of busy) {
      if (b.end <= cursor || b.start >= dayEnd) continue;
      if (b.start > cursor) push(free, cursor, earlier(b.start, dayEnd), minDur);
      if (b.end > cursor) cursor = b.end;
      if (cursor >= dayEnd) break;
    }
    if (cursor < dayEnd) push(free, cursor, dayEnd, minDur);
  }
  return free;
}

function push(list: Interval[], start: string, end: string, min: number) {
  if (minutesBetween(start, end) >= min) list.push({ start, end });
}

export function minutesBetween(a: string, b: string): number {
  return (Date.parse(b + ":00Z") - Date.parse(a + ":00Z")) / 60000;
}

function pad(i: Interval, buf: number): Interval {
  if (!buf) return i;
  const shift = (t: string, m: number) => new Date(Date.parse(t + ":00Z") + m * 60000).toISOString().slice(0, 16);
  return { start: shift(i.start, -buf), end: shift(i.end, buf) };
}

const later = (a: string, b: string) => (a > b ? a : b);
const earlier = (a: string, b: string) => (a < b ? a : b);

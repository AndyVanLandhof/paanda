import { ordinal, toMinutes, weekdayOf } from "./dates";

/** Natural spoken forms: "Saturday the 12th from 2 till 5", "10am", "half 7"-free, plain and clear. */

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function sayTime(minutes: number, withPeriod = true): string {
  const m = minutes % 1440;
  if (m === 720) return "midday";
  if (m === 0) return "midnight";
  const h24 = Math.floor(m / 60);
  const mm = m % 60;
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  const base = mm === 0 ? `${h}` : `${h}:${String(mm).padStart(2, "0")}`;
  if (!withPeriod) return base;
  // Afternoon hours read naturally without am/pm ("2 till 5"); mornings and evenings get one.
  if (h24 < 12) return `${base}am`;
  if (h24 >= 18) return `${base}pm`;
  return base;
}

export function sayDay(date: string, today?: string): string {
  if (today) {
    if (date === today) return "today";
    const t = new Date(today + "T00:00Z").getTime();
    const d = new Date(date + "T00:00Z").getTime();
    if (d - t === 86400000) return "tomorrow";
  }
  return `${DAY_NAMES[weekdayOf(date)]} the ${ordinal(Number(date.slice(8, 10)))}`;
}

/** "Saturday the 12th from 2 till 5", "tomorrow at 10am till 11am" */
export function sayRange(start: string, end: string, today?: string): string {
  const d = start.slice(0, 10);
  const s = toMinutes(start.slice(11, 16));
  const endDate = end.slice(0, 10);
  const e = toMinutes(end.slice(11, 16)) + (endDate > d ? 1440 : 0);
  if (s === 0 && e === 1440) return `all day ${sayDay(d, today)}`;
  const sameHalf = (s < 720) === (e < 720);
  const from = sayTime(s, !sameHalf || s < 720 || s >= 1080);
  return `${sayDay(d, today)} from ${from} till ${sayTime(e)}`;
}

export function sayList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

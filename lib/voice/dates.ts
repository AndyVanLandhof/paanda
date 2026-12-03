/**
 * Turns spoken date/time phrases into concrete local ranges, in code, with fixed meanings.
 * The assistant never does date arithmetic itself: it passes the person's words here.
 *
 * Fixed meanings:
 *   morning 08:00–12:00 · lunchtime 12:00–14:00 · afternoon 12:00–17:00
 *   after work 17:30–22:00 · evening / tonight / night 18:00–22:00
 *   a day = 00:00–24:00 · weeks run Monday–Sunday · weekend = Saturday–Sunday
 *   a bare hour 1–6 means pm; 7–11 with no am/pm or part of day is ambiguous (we ask)
 *   "next Friday" is ambiguous when this week's Friday is still to come (we ask)
 *   a timed event with no end lasts an hour
 *
 * Times are local wall-clock times ("YYYY-MM-DDTHH:MM") in the household time zone,
 * so clock changes don't shift anything.
 */

export interface Range {
  /** inclusive, local "YYYY-MM-DDTHH:MM" */
  start: string;
  /** exclusive, local "YYYY-MM-DDTHH:MM" (midnight is the next day's 00:00) */
  end: string;
  /** true when a clock time was given (an appointment), not just a day or part of day */
  timed: boolean;
}

export type Resolved =
  | { ok: true; range: Range }
  | { ok: false; ambiguous: Range[]; question: string }
  | { ok: false; error: string };

// ---------- local time helpers ----------

export interface LocalNow {
  date: string; // YYYY-MM-DD
  minutes: number; // minutes since local midnight
  weekday: number; // 0 = Monday … 6 = Sunday
}

export function localNow(instant: Date, timeZone: string): LocalNow {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday: weekdayOf(date) };
}

const pad = (n: number) => String(n).padStart(2, "0");

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** 0 = Monday … 6 = Sunday */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

export function at(date: string, minutes: number): string {
  if (minutes >= 1440) return `${addDays(date, Math.floor(minutes / 1440))}T${hm(minutes % 1440)}`;
  return `${date}T${hm(minutes)}`;
}

export const hm = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
export const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

// ---------- vocabulary ----------

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const DAY_RE = "(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)";
const dayIndex = (s: string) => DAYS.findIndex((d) => d.startsWith(s.slice(0, 3)));

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const monthIndex = (s: string) => MONTHS.findIndex((m) => m.startsWith(s.slice(0, 3)));

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  a: 1, an: 1, half: 0.5,
};

type Part = { from: number; to: number; pm: boolean | null; name: string };
const PARTS: [RegExp, Part][] = [
  [/\bafter work\b/, { from: 17 * 60 + 30, to: 22 * 60, pm: true, name: "after work" }],
  [/\b(lunch ?time|over lunch|at lunch)\b/, { from: 12 * 60, to: 14 * 60, pm: true, name: "lunchtime" }],
  [/\b(in the )?mornings?\b/, { from: 8 * 60, to: 12 * 60, pm: false, name: "morning" }],
  [/\b(in the )?afternoons?\b/, { from: 12 * 60, to: 17 * 60, pm: true, name: "afternoon" }],
  [/\b(in the )?(evenings?|night)\b/, { from: 18 * 60, to: 22 * 60, pm: true, name: "evening" }],
  [/\ball day\b|\bwhole day\b/, { from: 0, to: 1440, pm: null, name: "all day" }],
];

// ---------- the resolver ----------

interface DaySpan {
  first: string;
  last: string; // inclusive
}

type DayResult = { span: DaySpan } | { options: DaySpan[]; question: string } | null;

export function resolveWhen(phrase: string, now: Date, timeZone: string, opts: { defaultDate?: string } = {}): Resolved {
  const today = localNow(now, timeZone);
  let s = ` ${phrase.toLowerCase().replace(/[,!?]/g, " ").replace(/\s+/g, " ").trim()} `;

  // ISO date-times the model may pass straight through
  const iso = s.match(/(\d{4}-\d{2}-\d{2})(?:[t ](\d{2}:\d{2}))?(?:\s*(?:to|-|–)\s*(?:(\d{4}-\d{2}-\d{2})[t ])?(\d{2}:\d{2}))?/);

  // tonight → today evening
  if (/\btonight\b/.test(s)) s = s.replace(/\btonight\b/, " today evening ");

  // ---- part of day ----
  let part: Part | null = null;
  for (const [re, p] of PARTS) {
    if (re.test(s)) {
      part = p;
      s = s.replace(re, " ");
      break;
    }
  }

  // ---- day(s) ----
  let day: DayResult = null;
  if (iso) {
    day = { span: { first: iso[1], last: iso[3] ?? iso[1] } };
    s = s.replace(iso[0], " ");
  } else {
    const r = takeDays(s, today);
    day = r.day;
    s = r.rest;
  }

  // ---- times ----
  let times: TimeResult;
  if (iso?.[2]) {
    const st = toMinutes(iso[2]);
    const en = iso[4] ? toMinutes(iso[4]) : null;
    times = { kind: "ok", options: [{ start: st, end: en }] };
  } else {
    times = takeTimes(s, part);
  }
  if (times.kind === "error") return { ok: false, error: times.error };

  if (!day && !part && times.kind === "none") {
    return { ok: false, error: `I couldn't work out a date from "${phrase}".` };
  }
  if (!day) day = { span: { first: opts.defaultDate ?? today.date, last: opts.defaultDate ?? today.date } };

  // Build every combination of day options × time options.
  const daySpans = "span" in day ? [day.span] : day.options;
  const timeOpts = times.kind === "ok" ? times.options : [null];
  const ranges: Range[] = [];
  for (const span of daySpans) {
    for (const t of timeOpts) {
      if (t) {
        const end = t.end ?? t.start + (t.duration ?? 60);
        ranges.push({ start: at(span.first, t.start), end: at(span.last, end > t.start ? end : end + 1440), timed: true });
      } else if (part) {
        ranges.push({ start: at(span.first, part.from), end: at(span.last, part.to), timed: false });
      } else {
        ranges.push({ start: at(span.first, 0), end: at(span.last, 1440), timed: false });
      }
    }
  }

  if (ranges.length === 1) return { ok: true, range: ranges[0] };
  const question =
    "options" in day && timeOpts.length === 1
      ? day.question
      : times.kind === "ok" && times.options.length > 1 && daySpans.length === 1
        ? times.question ?? "Morning or evening?"
        : "Which one do you mean?";
  return { ok: false, ambiguous: ranges, question };
}

// ---------- days ----------

function takeDays(s: string, today: LocalNow): { day: DayResult; rest: string } {
  const t = today.date;
  const sundayThisWeek = addDays(t, 6 - today.weekday);
  const take = (re: RegExp, fn: (m: RegExpMatchArray) => DayResult) => {
    const m = s.match(re);
    if (!m) return null;
    return { day: fn(m), rest: s.replace(m[0], " ") };
  };
  const one = (d: string): DayResult => ({ span: { first: d, last: d } });

  return (
    take(/\b(the )?day after tomorrow\b/, () => one(addDays(t, 2))) ??
    take(/\btomorrow\b/, () => one(addDays(t, 1))) ??
    take(/\btoday\b/, () => one(t)) ??
    take(/\byesterday\b/, () => one(addDays(t, -1))) ??
    take(/\bnext weekend\b/, () => {
      const thisSat = addDays(t, 5 - today.weekday);
      const following = { first: addDays(thisSat, 7), last: addDays(thisSat, 8) };
      if (today.weekday >= 5) return { span: following };
      return {
        options: [{ first: thisSat, last: addDays(thisSat, 1) }, following],
        question: "This coming weekend, or the one after?",
      };
    }) ??
    take(/\b(this|the) weekend\b|\bweekend\b/, () => {
      const sat = addDays(t, 5 - today.weekday);
      return { span: { first: today.weekday >= 5 ? t : sat, last: sundayThisWeek } };
    }) ??
    take(/\b(this|the) week\b/, () => ({ span: { first: t, last: sundayThisWeek } })) ??
    take(/\bnext week\b/, () => ({ span: { first: addDays(sundayThisWeek, 1), last: addDays(sundayThisWeek, 7) } })) ??
    take(/\bin (\w+) days?\b/, (m) => {
      const n = Number(m[1]) || NUMBER_WORDS[m[1]];
      return n ? one(addDays(t, n)) : null;
    }) ??
    take(new RegExp(`\\b(next|this|this coming|coming|on|last)? ?${DAY_RE}\\b`), (m) => {
      const target = dayIndex(m[2]);
      const ahead = (target - today.weekday + 7) % 7; // 0 = today
      const nearest = addDays(t, ahead);
      const mod = m[1] ?? "";
      if (mod === "last") return one(addDays(t, ahead === 0 ? -7 : ahead - 7));
      if (mod === "next") {
        if (ahead === 0) return one(addDays(t, 7));
        // This week's one is still to come: "next Friday" could mean either.
        if (nearest <= sundayThisWeek) {
          const name = DAYS[target][0].toUpperCase() + DAYS[target].slice(1);
          return {
            options: [{ first: nearest, last: nearest }, { first: addDays(nearest, 7), last: addDays(nearest, 7) }],
            question: `This ${name} the ${ordinal(Number(nearest.slice(8)))}, or the one after?`,
          };
        }
        return one(nearest);
      }
      return one(nearest);
    }) ??
    take(new RegExp(`\\b(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH_RE}\\b|\\b${MONTH_RE} (?:the )?(\\d{1,2})(?:st|nd|rd|th)?\\b`), (m) => {
      const dayNum = Number(m[1] ?? m[4]);
      const month = monthIndex(m[2] ?? m[3]);
      let year = Number(t.slice(0, 4));
      let d = `${year}-${pad(month + 1)}-${pad(dayNum)}`;
      if (d < t) d = `${++year}-${pad(month + 1)}-${pad(dayNum)}`;
      return validDate(d) ? one(d) : null;
    }) ??
    take(/\b(?:on )?the (\d{1,2})(?:st|nd|rd|th)\b|\b(\d{1,2})(?:st|nd|rd|th)\b/, (m) => {
      const dayNum = Number(m[1] ?? m[2]);
      let [y, mo] = t.split("-").map(Number);
      for (let i = 0; i < 13; i++) {
        const d = `${y}-${pad(mo)}-${pad(dayNum)}`;
        if (d >= t && validDate(d)) return one(d);
        mo++;
        if (mo > 12) (mo = 1), y++;
      }
      return null;
    }) ?? { day: null, rest: s }
  );
}

function validDate(d: string) {
  const [y, m, day] = d.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, day));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === day;
}

export function ordinal(n: number) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
}

// ---------- times ----------

interface TimeOpt {
  start: number;
  end: number | null;
  duration?: number;
}
type TimeResult =
  | { kind: "none" }
  | { kind: "error"; error: string }
  | { kind: "ok"; options: TimeOpt[]; question?: string };

const NUM = "(\\d{1,2}(?::\\d{2}|\\.\\d{2})?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midday)";
const SUFFIX = "\\s*(am|pm|a\\.m\\.|p\\.m\\.|o'?clock)?";

interface Clock {
  h: number;
  m: number;
  ampm: "am" | "pm" | null;
}

function parseClock(raw: string, suffix?: string, prefix?: string): Clock | null {
  let h: number, m = 0;
  if (raw === "noon" || raw === "midday") return { h: 12, m: 0, ampm: "pm" };
  if (/^\d/.test(raw)) {
    const [a, b] = raw.split(/[:.]/);
    h = Number(a);
    m = b ? Number(b) : 0;
  } else h = NUMBER_WORDS[raw];
  if (h === undefined || h > 23 || m > 59) return null;
  if (prefix === "half past") m = 30;
  if (prefix === "quarter past") m = 15;
  if (prefix === "quarter to") (h = h - 1), (m = 45);
  const sfx = suffix?.replace(/\./g, "");
  return { h, m, ampm: sfx === "am" ? "am" : sfx === "pm" ? "pm" : null };
}

/** All the 24h readings a clock time could have, given any part of day. */
function readings(c: Clock, part: Part | null): number[] {
  const base = c.h * 60 + c.m;
  if (c.h >= 13 || c.h === 0) return [base];
  if (c.ampm === "am") return [c.h === 12 ? c.m : base];
  if (c.ampm === "pm") return [c.h === 12 ? base : base + 720];
  if (part?.pm === true) return [c.h === 12 ? base : base + 720];
  if (part?.pm === false) return [c.h === 12 ? base : base];
  if (c.h === 12) return [base];
  if (c.h <= 6) return [base + 720];
  return [base, base + 720]; // 7–11: morning or evening?
}

function takeTimes(s: string, part: Part | null): TimeResult {
  // duration: "for an hour", "for 2 hours", "for 30 minutes", "for half an hour"
  let duration: number | undefined;
  const dur = s.match(/\bfor (half an hour|an hour and a half|(\w+|\d+(?:\.\d+)?) (hours?|hrs?|minutes?|mins?))\b/);
  if (dur) {
    if (dur[1] === "half an hour") duration = 30;
    else if (dur[1] === "an hour and a half") duration = 90;
    else {
      const n = Number(dur[2]) || NUMBER_WORDS[dur[2]];
      if (n) duration = Math.round(n * (dur[3].startsWith("h") ? 60 : 1));
    }
    s = s.replace(dur[0], " ");
  }

  const PREFIX = "(?:(half past|quarter past|quarter to) )?";
  const clockRe = new RegExp(`${PREFIX}${NUM}${SUFFIX}`);
  const rangeRe = new RegExp(
    `\\b(?:from |between )?${PREFIX}${NUM}${SUFFIX}\\s*(?:-|–|to|till|til|until|and)\\s*${PREFIX}${NUM}${SUFFIX}(?=\\s|$)`,
  );
  const single = new RegExp(`(?:\\bat |\\bby |\\bfrom |\\baround |\\babout |^|\\s)${PREFIX}${NUM}${SUFFIX}(?=\\s|$)`);

  const rm = s.match(rangeRe);
  let startC: Clock | null = null;
  let endC: Clock | null = null;
  if (rm) {
    startC = parseClock(rm[2], rm[3] ?? rm[6], rm[1]);
    endC = parseClock(rm[5], rm[6], rm[4]);
    // "2 till 5pm": the am/pm on the end applies to the start too when it fits
    if (startC && endC && !startC.ampm && endC.ampm) {
      const shared = { ...startC, ampm: endC.ampm };
      const sMin = readings(shared, null)[0];
      const eMin = readings(endC, null)[0];
      if (sMin < eMin) startC = shared;
    }
  } else {
    const sm = s.match(single);
    if (sm) startC = parseClock(sm[2], sm[3], sm[1]);
  }
  if (!startC) {
    if (rm || s.match(single)) return { kind: "error", error: "I didn't catch the time." };
    return duration ? { kind: "error", error: "I need a start time as well as how long." } : { kind: "none" };
  }
  void clockRe;

  const starts = readings(startC, part);
  const options: TimeOpt[] = [];
  for (const st of starts) {
    let end: number | null = null;
    if (endC) {
      const ends = readings(endC, part).flatMap((e) => [e, e + 720]).filter((e) => e > st && e <= 1440 && e - st <= 12 * 60);
      if (ends.length === 0) continue;
      end = endC.ampm ? ends.find((e) => readings(endC!, null).includes(e % 1440)) ?? ends[0] : ends[0];
    }
    options.push({ start: st, end, duration });
  }
  if (options.length === 0) return { kind: "error", error: "That end time is before the start time." };
  if (options.length === 1) return { kind: "ok", options };
  const h = startC.h;
  return { kind: "ok", options, question: `${h} in the morning or ${h} in the evening?` };
}

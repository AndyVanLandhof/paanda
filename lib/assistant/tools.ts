import type Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "crypto";
import { z } from "zod";
import { lastUndoable } from "../calendar";
import { getEntry, listEntries } from "../store";
import type { Entry, Slot } from "../types";
import { addDays, resolveWhen, toMinutes, type Range } from "../voice/dates";
import type { Draft } from "../voice/draft";
import { checkBusy, entryInterval, findFree, minutesBetween, type Whom } from "../voice/freebusy";
import { sayList, sayRange, sayTime, sayDay } from "../voice/say";

/** Context for one request: who is talking, and "now". */
export interface ToolCtx {
  me: string | null;
  partner: string | null;
  now: Date;
  tz: string;
}

/** What the app shows alongside the spoken answer: the events or free slots, never the transcript. */
export type Card =
  | { kind: "events"; title: string; items: { id: string; title: string; when: string; for: string }[] }
  | { kind: "free"; title: string; items: { when: string }[] }
  | { kind: "draft"; title: string; lines: string[] }
  | { kind: "saved"; title: string; lines: string[] };

/** What the conversation is about, so "what about Sunday?" and "move it to 8" work. */
export interface Subject {
  events?: { id: string; title: string; when: string }[];
  range?: { start: string; end: string; spoken: string };
}

export interface ToolOutcome {
  result: unknown; // returned to the model
  card?: Card;
  subject?: Subject;
  draft?: Draft; // a write was prepared: stop and ask for a yes
  question?: string; // what to say to ask for the yes
}

// ---------- tool definitions ----------

const WHO = { type: "string", enum: ["me", "partner", "both"], description: "me = the person talking; partner = the other person; both = the two of us" };
const WHEN = (what: string) => ({
  type: "string",
  description: `${what}, in the person's own words (e.g. "saturday afternoon", "next tuesday at 10am", "this week", "tomorrow evening"). Do not work out dates yourself.`,
});

export const TOOLS: Anthropic.Tool[] = [
  {
    name: "list_events",
    description: "List what's on the calendar in a period.",
    input_schema: {
      type: "object",
      properties: { from: WHEN("The day or period"), to: WHEN("Optional end of the period"), who: WHO },
      required: ["from"],
      additionalProperties: false,
    },
  },
  {
    name: "find_free",
    description: "Find free time in a period, computed from the calendar (08:00–22:00 each day).",
    input_schema: {
      type: "object",
      properties: {
        from: WHEN("The day or period to look in"),
        to: WHEN("Optional end of the period"),
        who: WHO,
        min_duration: { type: "integer", description: "Shortest useful gap in minutes (default 30)" },
      },
      required: ["from", "who"],
      additionalProperties: false,
    },
  },
  {
    name: "check_busy",
    description: "Check whether a specific time clashes with anything.",
    input_schema: {
      type: "object",
      properties: { start: WHEN("The time to check"), end: WHEN("Optional end time"), who: WHO },
      required: ["start", "who"],
      additionalProperties: false,
    },
  },
  {
    name: "add_event",
    description: "Prepare a new event. Nothing is saved: the app reads it back and waits for a spoken yes.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short title, e.g. 'Dentist', 'Dinner with Sam'" },
        start: WHEN("When it starts (day and time)"),
        end: WHEN("Optional end time"),
        who: WHO,
        all_day: { type: "boolean", description: "True only for all-day things like holidays" },
        location: { type: "string" },
        notes: { type: "string" },
      },
      required: ["title", "start", "who"],
      additionalProperties: false,
    },
  },
  {
    name: "update_event",
    description: "Prepare a change to an existing event (by id from list_events or the remembered subject). Nothing is saved until a spoken yes.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "string" },
        changes: {
          type: "object",
          properties: {
            title: { type: "string" },
            start: WHEN("New start; a time alone keeps the same day"),
            end: WHEN("New end time"),
            who: WHO,
            location: { type: "string" },
            notes: { type: "string" },
          },
          additionalProperties: false,
        },
      },
      required: ["id", "changes"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_event",
    description: "Prepare deleting an event (by id). Nothing is deleted until a spoken yes.",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  },
  {
    name: "undo_last_change",
    description: "Prepare undoing the most recent change ('undo that'). Nothing changes until a spoken yes.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
];

// ---------- input validation ----------

const whoSchema = z.enum(["me", "partner", "both"]);
const schemas = {
  list_events: z.object({ from: z.string(), to: z.string().optional(), who: whoSchema.optional() }),
  find_free: z.object({ from: z.string(), to: z.string().optional(), who: whoSchema, min_duration: z.number().int().positive().max(720).optional() }),
  check_busy: z.object({ start: z.string(), end: z.string().optional(), who: whoSchema }),
  add_event: z.object({
    title: z.string().min(1).max(200),
    start: z.string(),
    end: z.string().optional(),
    who: whoSchema,
    all_day: z.boolean().optional(),
    location: z.string().max(200).optional(),
    notes: z.string().max(500).optional(),
  }),
  update_event: z.object({
    id: z.string(),
    changes: z.object({
      title: z.string().min(1).max(200).optional(),
      start: z.string().optional(),
      end: z.string().optional(),
      who: whoSchema.optional(),
      location: z.string().max(200).optional(),
      notes: z.string().max(500).optional(),
    }),
  }),
  delete_event: z.object({ id: z.string() }),
  undo_last_change: z.object({}).passthrough(),
};

// ---------- helpers ----------

type Res = { ok: true; range: Range } | { ok: false; out: ToolOutcome };

function resolve(phrase: string, ctx: ToolCtx, defaultDate?: string): Res {
  const r = resolveWhen(phrase, ctx.now, ctx.tz, { defaultDate });
  if (r.ok) return r;
  if ("ambiguous" in r) {
    return {
      ok: false,
      out: { result: { ambiguous: true, ask_the_person: r.question, options: r.ambiguous.map((o) => sayRange(o.start, o.end, today(ctx))) } },
    };
  }
  return { ok: false, out: { result: { error: r.error, ask_the_person: "Which day or time do you mean?" } } };
}

function span(from: string, to: string | undefined, ctx: ToolCtx): Res {
  const a = resolve(from, ctx);
  if (!a.ok || !to) return a;
  const b = resolve(to, ctx, a.range.start.slice(0, 10));
  if (!b.ok) return b;
  return { ok: true, range: { start: a.range.start, end: b.range.timed ? b.range.start : b.range.end, timed: a.range.timed } };
}

const today = (ctx: ToolCtx) => new Intl.DateTimeFormat("en-CA", { timeZone: ctx.tz }).format(ctx.now);

function forWhom(e: Entry, ctx: ToolCtx): string {
  const p = e.people ?? [];
  if (p.length === 0) return "both";
  if (ctx.me && p.some((x) => x.toLowerCase() === ctx.me!.toLowerCase())) return p.length > 1 ? "both" : "you";
  return p.join(" and ");
}

const peopleFor = (who: Whom, ctx: ToolCtx): string[] =>
  who === "me" && ctx.me ? [ctx.me] : who === "partner" && ctx.partner ? [ctx.partner] : [];

const whomPhrase = (who: Whom, ctx: ToolCtx) => (who === "me" ? "you" : who === "partner" ? (ctx.partner ?? "your partner") : "both of you");

export function sayEntry(e: Entry, ctx: ToolCtx): string {
  const i = entryInterval(e);
  if (e.allDay) return `all day ${sayDay(e.date, today(ctx))}`;
  if (!e.time) return `${sayDay(e.date, today(ctx))} ${e.slot === "evening" ? "evening" : e.slot}`;
  if (!e.end) return `${sayDay(e.date, today(ctx))} at ${sayTime(toMinutes(e.time))}`;
  return sayRange(i.start, i.end, today(ctx));
}

function clashSentence(clashes: Entry[], ctx: ToolCtx): string | null {
  if (clashes.length === 0) return null;
  const parts = clashes.slice(0, 2).map((c) => {
    const w = forWhom(c, ctx);
    const owner = w === "you" ? "You've" : w === "both" ? "You've both" : `${w}'s`;
    return `${owner} got ${c.text} then`;
  });
  return `${parts.join(", and ")}.`;
}

function slotOf(minutes: number): Slot {
  return minutes < 720 ? "morning" : minutes < 1020 ? "afternoon" : "evening";
}

/** Turn a resolved range into the entry's date/time fields. */
function placeFields(r: Range, allDay?: boolean) {
  const date = r.start.slice(0, 10);
  if (allDay || (!r.timed && r.start.endsWith("00:00") && minutesBetween(r.start, r.end) >= 1440)) {
    return { date, time: null, end: null, allDay: true, slot: "morning" as Slot };
  }
  const s = toMinutes(r.start.slice(11));
  if (!r.timed) return { date, time: null, end: null, allDay: false, slot: slotOf(s) };
  const endDate = r.end.slice(0, 10);
  const e = endDate > date ? "23:59" : r.end.slice(11);
  return { date, time: r.start.slice(11), end: e, allDay: false, slot: slotOf(s) };
}

const summarise = (e: Entry, ctx: ToolCtx) => ({ id: e.id, title: e.text, when: sayEntry(e, ctx), for: forWhom(e, ctx) });

function makeDraft(kind: Draft["kind"], by: string | null, readback: string, payload: unknown): Draft {
  return { id: randomUUID(), kind, by, createdAt: Date.now(), readback, payload };
}

// ---------- the tools themselves ----------

export async function runTool(name: string, rawInput: unknown, ctx: ToolCtx): Promise<ToolOutcome> {
  const schema = schemas[name as keyof typeof schemas];
  if (!schema) return { result: { error: `Unknown tool ${name}` } };
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) return { result: { error: "Invalid input", details: parsed.error.issues.map((i) => i.message) } };
  const input = parsed.data as Record<string, unknown>;
  const all = await listEntries();

  switch (name) {
    case "list_events": {
      const { from, to, who = "both" } = input as z.infer<typeof schemas.list_events>;
      const r = span(from, to, ctx);
      if (!r.ok) return r.out;
      const events = checkBusy(all, r.range, who, ctx).slice(0, 25);
      const spoken = sayPeriod(r.range, ctx);
      const items = events.map((e) => summarise(e, ctx));
      return {
        result: { period: spoken, count: events.length, events: items },
        card: { kind: "events", title: capital(spoken), items },
        subject: { events: items.map(({ id, title, when }) => ({ id, title, when })), range: { ...r.range, spoken } },
      };
    }

    case "find_free": {
      const { from, to, who, min_duration } = input as z.infer<typeof schemas.find_free>;
      const r = span(from, to, ctx);
      if (!r.ok) return r.out;
      const free = findFree(all, r.range, who, { ...ctx, minDuration: min_duration });
      const spoken = sayPeriod(r.range, ctx);
      const items = free.slice(0, 12).map((f) => ({ when: sayRange(f.start, f.end, today(ctx)) }));
      const busy = checkBusy(all, r.range, who, ctx).map((e) => summarise(e, ctx));
      return {
        result: { period: spoken, for: whomPhrase(who, ctx), free_slots: items, completely_free: busy.length === 0, busy_with: busy },
        card: { kind: "free", title: `Free ${spoken}`, items },
        subject: { range: { ...r.range, spoken }, events: busy.map(({ id, title, when }) => ({ id, title, when })) },
      };
    }

    case "check_busy": {
      const { start, end, who } = input as z.infer<typeof schemas.check_busy>;
      const r = span(start, end, ctx);
      if (!r.ok) return r.out;
      const clashes = checkBusy(all, r.range, who, ctx).map((e) => summarise(e, ctx));
      return { result: { time: sayRange(r.range.start, r.range.end, today(ctx)), busy: clashes.length > 0, clashes } };
    }

    case "add_event": {
      const a = input as z.infer<typeof schemas.add_event>;
      const r = span(a.start, a.end, ctx);
      if (!r.ok) return r.out;
      const place = placeFields(r.range, a.all_day);
      const entry = {
        ...place,
        text: a.title,
        people: peopleFor(a.who, ctx),
        location: a.location ?? null,
        notes: a.notes ?? null,
      };
      const probe = { ...entry, id: "_", source: "assistant", who: ctx.me, createdAt: "", updatedAt: "" } as Entry;
      const clashes = checkBusy(all, entryInterval(probe), a.who, ctx);
      const when = sayEntry(probe, ctx);
      const readback = `${a.title}, ${when}${a.location ? ` at ${a.location}` : ""}, for ${whomPhrase(a.who, ctx)}`;
      const clash = clashSentence(clashes, ctx);
      const question = clash ? `${readback}. ${clash} Add it anyway?` : `${readback}. Shall I add it?`;
      return {
        result: { prepared: true, readback },
        draft: makeDraft("add", ctx.me, readback, entry),
        question,
        card: { kind: "draft", title: "Add?", lines: [readback, ...(clash ? [clash] : [])] },
      };
    }

    case "update_event": {
      const { id, changes } = input as z.infer<typeof schemas.update_event>;
      const current = await getEntry(id);
      if (!current) return { result: { error: "No event with that id. Use list_events to find it." } };
      const next: Entry = { ...current };
      if (changes.title) next.text = changes.title;
      if (changes.location !== undefined) next.location = changes.location;
      if (changes.notes !== undefined) next.notes = changes.notes;
      if (changes.who) next.people = peopleFor(changes.who, ctx);
      if (changes.start) {
        const r = resolveWhen(changes.start, ctx.now, ctx.tz, { defaultDate: current.date });
        let range: Range;
        if (r.ok) range = r.range;
        else if ("ambiguous" in r && current.time) {
          // "move it to 8": pick the reading nearest the event's current time (dinner at 7 → 8pm)
          const orig = toMinutes(current.time);
          range = [...r.ambiguous].sort(
            (x, y) => Math.abs(toMinutes(x.start.slice(11)) - orig) - Math.abs(toMinutes(y.start.slice(11)) - orig),
          )[0];
        } else {
          const again = resolve(changes.start, ctx, current.date);
          return again.ok ? { result: { error: "Couldn't place that time." } } : again.out;
        }
        if (range.timed && !changes.end && current.time && current.end) {
          // keep the same length
          const len = toMinutes(current.end) - toMinutes(current.time);
          const s = toMinutes(range.start.slice(11));
          range = { ...range, end: `${range.start.slice(0, 10)}T${String(Math.floor((s + len) / 60) % 24).padStart(2, "0")}:${String((s + len) % 60).padStart(2, "0")}` };
          if (s + len >= 1440) range.end = `${addDays(range.start.slice(0, 10), 1)}T00:00`;
        }
        Object.assign(next, placeFields(range));
      }
      if (changes.end && next.time) {
        const r = resolveWhen(changes.end, ctx.now, ctx.tz, { defaultDate: next.date });
        if (r.ok && r.range.timed) next.end = r.range.start.slice(11);
      }
      const whom: Whom = (next.people ?? []).length === 0 ? "both" : next.people!.some((p) => p === ctx.me) ? "me" : "partner";
      const clashes = checkBusy(all.filter((e) => e.id !== id), entryInterval(next), whom, ctx);
      const readback =
        changes.start || changes.end ? `${current.text}, moved to ${sayEntry(next, ctx)}` : `${next.text}, ${sayEntry(next, ctx)}, updated`;
      const clash = clashSentence(clashes, ctx);
      const question = clash ? `${readback}. ${clash} Change it anyway?` : `${readback}. Shall I change it?`;
      return {
        result: { prepared: true, readback },
        draft: makeDraft("update", ctx.me, readback, next),
        question,
        card: { kind: "draft", title: "Change?", lines: [readback, ...(clash ? [clash] : [])] },
      };
    }

    case "delete_event": {
      const { id } = input as z.infer<typeof schemas.delete_event>;
      const current = await getEntry(id);
      if (!current) return { result: { error: "No event with that id. Use list_events to find it." } };
      const readback = `${current.text}, ${sayEntry(current, ctx)}`;
      return {
        result: { prepared: true, readback },
        draft: makeDraft("delete", ctx.me, readback, { id }),
        question: `Delete ${readback}?`,
        card: { kind: "draft", title: "Delete?", lines: [readback] },
      };
    }

    case "undo_last_change": {
      const c = await lastUndoable(ctx.me);
      if (!c) return { result: { nothing_to_undo: true } };
      const e = (c.after ?? c.before)!;
      const verb = c.kind === "add" ? "adding" : c.kind === "delete" ? "deleting" : "the change to";
      const readback = `Undo ${verb} ${e.text}, ${sayEntry(c.before ?? e, ctx)}`;
      return {
        result: { prepared: true, readback },
        draft: makeDraft("undo", ctx.me, readback, { changeId: c.id }),
        question: `${readback}?`,
        card: { kind: "draft", title: "Undo?", lines: [readback] },
      };
    }
  }
  return { result: { error: "Unknown tool" } };
}

function sayPeriod(r: Range, ctx: ToolCtx): string {
  const t = today(ctx);
  const d1 = r.start.slice(0, 10);
  const days = Math.round(minutesBetween(r.start, r.end) / 1440);
  if (!r.timed && r.start.endsWith("T00:00") && r.end.endsWith("T00:00")) {
    if (days <= 1) return sayDay(d1, t);
    return `${sayDay(d1, t)} to ${sayDay(addDays(r.end.slice(0, 10), -1), t)}`;
  }
  return sayRange(r.start, r.end, t);
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export { sayList };

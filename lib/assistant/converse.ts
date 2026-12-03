import Anthropic from "@anthropic-ai/sdk";
import { addEntries, removeEntry, undoChange, updateEntry } from "../calendar";
import { kvDel, kvGet, kvSet, recentChanges } from "../store";
import type { Entry } from "../types";
import { localNow, hm } from "../voice/dates";
import { decide, DRAFT_TTL_MS, type Draft } from "../voice/draft";
import { runTool, TOOLS, type Card, type Subject, type ToolCtx } from "./tools";
import { randomUUID } from "crypto";

export const MODEL = "claude-haiku-5-5";

export interface Turn {
  role: "user" | "assistant";
  text: string;
}

export interface ConverseInput {
  text: string;
  me: string | null;
  partner: string | null;
  history: Turn[]; // last ~10 turns, oldest first
  subject: Subject | null;
  draftId: string | null;
  tz: string;
  now?: Date;
}

export type Event =
  | { type: "say"; text: string } // one sentence, ready to speak
  | { type: "card"; card: Card }
  | { type: "done"; draftId: string | null; subject: Subject | null; reply: string; changed: boolean };

const draftKey = (id: string) => `draft:${id}`;

export async function saveDraft(d: Draft) {
  await kvSet(draftKey(d.id), d, Math.ceil(DRAFT_TTL_MS / 1000) + 5);
}

/** Apply a confirmed draft. This is the only place the assistant writes to the calendar. */
async function commit(d: Draft): Promise<{ say: string; card: Card }> {
  const now = new Date().toISOString();
  switch (d.kind) {
    case "add": {
      const p = d.payload as Omit<Entry, "id" | "source" | "who" | "createdAt" | "updatedAt">;
      const entry: Entry = { ...p, id: randomUUID(), source: "assistant", who: d.by, createdAt: now, updatedAt: now };
      await addEntries([entry], d.by);
      return { say: "Done, it's in.", card: { kind: "saved", title: "Added", lines: [d.readback] } };
    }
    case "update": {
      await updateEntry(d.payload as Entry, d.by);
      return { say: "Done, I've changed it.", card: { kind: "saved", title: "Changed", lines: [d.readback] } };
    }
    case "delete": {
      await removeEntry((d.payload as { id: string }).id, d.by);
      return { say: "Done, it's gone.", card: { kind: "saved", title: "Deleted", lines: [d.readback] } };
    }
    case "undo": {
      const c = (await recentChanges(50)).find((x) => x.id === (d.payload as { changeId: string }).changeId);
      if (!c || c.undone) return { say: "That's already been undone.", card: { kind: "saved", title: "Nothing to undo", lines: [] } };
      await undoChange(c, d.by);
      return { say: "Done, undone.", card: { kind: "saved", title: "Undone", lines: [d.readback] } };
    }
  }
}

function systemPrompt(input: ConverseInput, now: Date): string {
  const me = input.me ?? "the person speaking";
  const partner = input.partner ?? "their partner";
  const local = localNow(now, input.tz);
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: input.tz, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now);
  return `You are the voice assistant for a shared calendar kept by a couple, ${me} and ${partner}. You are talking to ${me}, on ${me}'s phone. "I"/"me" means ${me}; "${partner}"/"my partner"/"my wife"/"my husband" means ${partner}; "we"/"us" means both of them.

It is ${day}, ${hm(local.minutes)}, time zone ${input.tz}.

Only state what the tools return. Never guess an event or a free slot. Check the calendar with a tool before answering any question about it, even if you think you know.

Dates and times: pass the person's own words for days and times to the tools (for example "saturday afternoon", "next tuesday at 10am", "this week"). Never work out dates yourself. You may add am or pm when the event makes it obvious (dinner is pm, breakfast is am). If a tool says a phrase is ambiguous, ask the person the question it gives you, word for word.

Changes: add_event, update_event, delete_event and undo_last_change only prepare a draft. The app reads it back and asks for a spoken yes itself, so do not ask for confirmation and never say anything has been saved. To change or delete something, find it first (list_events, or the ids in the remembered context). If something is unclear (no time for an appointment, or which event), ask one short question instead of guessing.

Your words are spoken aloud. Answer in one or two short sentences, with no lists, markdown or emoji. Say times naturally, using the spoken forms the tools give you ("Saturday from 2 till 5"). Don't describe what you are doing; just answer.`;
}

function contextBlock(input: ConverseInput, editedDraft: Draft | null): string {
  const lines: string[] = [];
  if (input.subject?.range) lines.push(`Recently talked about: ${input.subject.range.spoken}.`);
  if (input.subject?.events?.length) {
    lines.push(`Events recently mentioned: ${input.subject.events.map((e) => `"${e.title}" (${e.when}, id ${e.id})`).join("; ")}.`);
  }
  if (editedDraft) {
    lines.push(
      `You had prepared: "${editedDraft.readback}" (a ${editedDraft.kind}), but they did not say yes, so it was not saved and is now cancelled. If their reply changes it, prepare a new one with the change.`,
    );
  }
  return lines.length ? `[Context for you, not said aloud]\n${lines.join("\n")}` : "";
}

function buildMessages(input: ConverseInput, editedDraft: Draft | null): Anthropic.MessageParam[] {
  const msgs: Anthropic.MessageParam[] = [];
  for (const t of input.history.slice(-10)) {
    const last = msgs[msgs.length - 1];
    if (last && last.role === t.role) last.content = `${last.content}\n${t.text}`;
    else msgs.push({ role: t.role, content: t.text });
  }
  while (msgs[0]?.role === "assistant") msgs.shift();

  const lastSaid = [...input.history].reverse().find((t) => t.role === "assistant")?.text;
  const replying = Boolean(editedDraft) || Boolean(lastSaid && /\?\s*$/.test(lastSaid));
  const framed = replying && lastSaid ? `THE USER IS REPLYING TO YOU. You just said: "${lastSaid}". Their reply: "${input.text}"` : input.text;
  const ctx = contextBlock(input, editedDraft);
  const content: Anthropic.TextBlockParam[] = [...(ctx ? [{ type: "text" as const, text: ctx }] : []), { type: "text", text: framed }];

  if (msgs[msgs.length - 1]?.role === "user") msgs.push({ role: "assistant", content: "(no reply)" });
  msgs.push({ role: "user", content });
  return msgs;
}

/** Split streamed text into speakable sentences as soon as each one is complete. */
export class SentenceSplitter {
  private buf = "";
  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    let m: RegExpMatchArray | null;
    while ((m = this.buf.match(/^([\s\S]*?[.!?])(\s+)/))) {
      const s = m[1].trim();
      if (s) out.push(s);
      this.buf = this.buf.slice(m[0].length);
    }
    return out;
  }
  flush(): string[] {
    const s = this.buf.trim();
    this.buf = "";
    return s ? [s] : [];
  }
}

let client: Anthropic | null = null;
const anthropic = () => (client ??= new Anthropic());

/**
 * One utterance in, spoken sentences and a card out.
 * A pending draft is settled first, in code: only a clear yes saves it.
 */
export async function* converse(input: ConverseInput): AsyncGenerator<Event> {
  const now = input.now ?? new Date();
  const draft = input.draftId ? await kvGet<Draft>(draftKey(input.draftId)) : null;
  const decision = decide(draft, input.text, now.getTime());
  let editedDraft: Draft | null = null;

  if (draft) await kvDel(draftKey(draft.id)); // a draft gets exactly one reply

  switch (decision.type) {
    case "commit": {
      const { say, card } = await commit(draft!);
      yield { type: "card", card };
      yield { type: "say", text: say };
      yield { type: "done", draftId: null, subject: input.subject, reply: say, changed: true };
      return;
    }
    case "cancel": {
      const say = "OK, I've left it.";
      yield { type: "say", text: say };
      yield { type: "done", draftId: null, subject: input.subject, reply: say, changed: false };
      return;
    }
    case "expired":
      if (decision.saidYes) {
        const say = "Sorry, that took too long, so I didn't save it. Say it again if you still want it.";
        yield { type: "say", text: say };
        yield { type: "done", draftId: null, subject: input.subject, reply: say, changed: false };
        return;
      }
      break;
    case "edit":
      editedDraft = draft;
      break;
  }

  // ---- the model, with tools ----
  const ctx: ToolCtx = { me: input.me, partner: input.partner, now, tz: input.tz };
  const messages = buildMessages(input, editedDraft);
  const system = systemPrompt(input, now);
  let subject: Subject | null = input.subject;
  let spoken = "";
  let newDraft: Draft | null = null;

  for (let step = 0; step < 6; step++) {
    const splitter = new SentenceSplitter();
    const pending: string[] = [];
    const stream = anthropic().messages.stream({
      model: MODEL,
      max_tokens: 4096,
      system,
      tools: TOOLS,
      output_config: { effort: "low" },
      messages,
    });
    stream.on("text", (delta) => pending.push(...splitter.push(delta)));

    // Drain sentences while the stream runs, so speech starts before the turn ends.
    const done = stream.finalMessage();
    let finished = false;
    done.then(
      () => (finished = true),
      () => (finished = true),
    );
    while (!finished) {
      while (pending.length) {
        const s = pending.shift()!;
        spoken += (spoken ? " " : "") + s;
        yield { type: "say", text: s };
      }
      await Promise.race([done.catch(() => undefined), new Promise((r) => setTimeout(r, 40))]);
    }
    const message = await done;
    pending.push(...splitter.flush());
    for (const s of pending) {
      spoken += (spoken ? " " : "") + s;
      yield { type: "say", text: s };
    }

    if (message.stop_reason === "refusal") {
      const say = "Sorry, I can't help with that one.";
      yield { type: "say", text: say };
      spoken += ` ${say}`;
      break;
    }
    const uses = message.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (uses.length === 0 || message.stop_reason === "max_tokens") break;

    messages.push({ role: "assistant", content: message.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const use of uses) {
      const out = await runTool(use.name, use.input, ctx);
      if (out.card) yield { type: "card", card: out.card };
      if (out.subject) subject = { ...subject, ...out.subject };
      if (out.draft && !newDraft) {
        newDraft = out.draft;
        await saveDraft(newDraft);
        yield { type: "say", text: out.question! };
        spoken += (spoken ? " " : "") + out.question;
      }
      results.push({ type: "tool_result", tool_use_id: use.id, content: JSON.stringify(out.result) });
    }
    if (newDraft) break; // the read-back question ends the turn; nothing more from the model
    messages.push({ role: "user", content: results });
  }

  if (!spoken) {
    spoken = "Sorry, I didn't get that.";
    yield { type: "say", text: spoken };
  }
  yield { type: "done", draftId: newDraft?.id ?? null, subject, reply: spoken, changed: false };
}


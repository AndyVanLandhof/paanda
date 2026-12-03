import { beforeEach, describe, expect, it, vi } from "vitest";
import os from "os";
import path from "path";
import fs from "fs";

process.env.PAANDA_DATA_FILE = path.join(os.tmpdir(), `paanda-test-${process.pid}.json`);

// The model must never be reached on the yes/no/expired paths; fail loudly if it is.
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      stream: () => {
        throw new Error("model was called");
      },
    };
  },
}));

const { decide, DRAFT_TTL_MS } = await import("@/lib/voice/draft");
const { converse, saveDraft } = await import("@/lib/assistant/converse");
const { runTool } = await import("@/lib/assistant/tools");
const { listEntries } = await import("@/lib/store");

const ctx = { me: "Andy", partner: "Sam", now: new Date("2026-12-03T15:00:00Z"), tz: "Europe/London" };

async function prepareDinner() {
  const out = await runTool("add_event", { title: "Dinner with Sam", start: "friday at 7pm", who: "both" }, ctx);
  expect(out.draft).toBeDefined();
  await saveDraft(out.draft!);
  return out;
}

async function reply(text: string, draftId: string, now = new Date()) {
  const events = [];
  for await (const e of converse({ text, me: "Andy", partner: "Sam", history: [], subject: null, draftId, tz: "Europe/London", now })) {
    events.push(e);
  }
  return events;
}

beforeEach(() => fs.rmSync(process.env.PAANDA_DATA_FILE!, { force: true }));

describe("decide()", () => {
  const d = { id: "x", kind: "add" as const, by: "Andy", createdAt: 1_000, readback: "r", payload: {} };
  it("no draft: nothing to decide", () => expect(decide(null, "yes", 2_000).type).toBe("none"));
  it("yes in time commits", () => expect(decide(d, "yes please", 2_000).type).toBe("commit"));
  it("no cancels", () => expect(decide(d, "no thanks", 2_000).type).toBe("cancel"));
  it("anything else edits", () => expect(decide(d, "make it 8 instead", 2_000).type).toBe("edit"));
  it("after 60 s it has expired, even with a yes", () =>
    expect(decide(d, "yes", 1_000 + DRAFT_TTL_MS + 1)).toEqual({ type: "expired", saidYes: true }));
});

describe("the assistant's write path: nothing is saved without a spoken yes", () => {
  it("preparing an add saves nothing and reads it back with a question", async () => {
    const out = await prepareDinner();
    expect(out.question).toBe("Dinner with Sam, tomorrow from 7pm till 8pm, for both of you. Shall I add it?");
    expect(await listEntries()).toEqual([]);
  });

  it("yes saves it, logged with who made it", async () => {
    const { draft } = await prepareDinner();
    const events = await reply("yes", draft!.id);
    expect(events.map((e) => e.type)).toContain("say");
    const saved = await listEntries();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ text: "Dinner with Sam", date: "2026-12-04", time: "19:00", who: "Andy", source: "assistant" });
  });

  it("no cancels: nothing saved", async () => {
    const { draft } = await prepareDinner();
    await reply("no", draft!.id);
    expect(await listEntries()).toEqual([]);
  });

  it("a yes after 60 seconds saves nothing", async () => {
    const { draft } = await prepareDinner();
    const events = await reply("yes", draft!.id, new Date(Date.now() + DRAFT_TTL_MS + 5_000));
    expect(await listEntries()).toEqual([]);
    expect(events.find((e) => e.type === "say")).toMatchObject({ text: expect.stringMatching(/took too long/) });
  });

  it("a draft gets one answer: a second yes does nothing", async () => {
    const { draft } = await prepareDinner();
    await reply("no", draft!.id);
    await expect(reply("yes", draft!.id)).rejects.toThrow("model was called"); // no draft left, so it's a normal request
    expect(await listEntries()).toEqual([]);
  });

  it("a clash is said plainly before asking", async () => {
    const first = await prepareDinner();
    await reply("yes", first.draft!.id);
    const out = await runTool("add_event", { title: "Football", start: "friday 7pm", who: "me" }, ctx);
    expect(out.question).toMatch(/You've both got Dinner with Sam then\. Add it anyway\?$/);
  });

  it("undo is also a draft, and reverts on yes", async () => {
    const { draft } = await prepareDinner();
    await reply("yes", draft!.id);
    const undo = await runTool("undo_last_change", {}, ctx);
    expect(undo.question).toMatch(/^Undo adding Dinner with Sam/);
    await saveDraft(undo.draft!);
    expect(await listEntries()).toHaveLength(1);
    await reply("yep", undo.draft!.id);
    expect(await listEntries()).toEqual([]);
  });
});

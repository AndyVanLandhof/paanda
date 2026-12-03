import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { isDate, isSlot, type Draft } from "./types";

const client = new Anthropic();
const MODEL = "claude-opus-5-5";

const DraftsSchema = z.object({
  entries: z.array(
    z.object({
      date: z.string().describe("YYYY-MM-DD"),
      slot: z.enum(["morning", "afternoon", "evening"]),
      text: z.string().describe("Short calendar entry, as the person would write it"),
      time: z.string().nullable().describe("24h HH:MM if a specific time was given, else null"),
      unsure: z.boolean().describe("true if the date or wording is a guess"),
    }),
  ),
});

const SLOT_RULES = `Each day has three sections:
- morning: before 12:00
- afternoon: 12:00 to 17:00
- evening: after 17:00
If a time is given, choose the section from the time. If not, pick the section that best fits the activity (e.g. "dinner with Sam" → evening, "school run" → morning). If nothing suggests a section, use morning.`;

function context(today: string, weekday: string) {
  return `Today is ${weekday} ${today}. Resolve relative dates ("tomorrow", "next Friday", "the 14th") against today. A date with no year means the next occurrence on or after today, unless it clearly refers to something already past this year.`;
}

function clean(raw: z.infer<typeof DraftsSchema> | null): Draft[] {
  if (!raw) return [];
  return raw.entries
    .filter((e) => isDate(e.date) && isSlot(e.slot) && e.text.trim())
    .map((e) => ({
      date: e.date,
      slot: e.slot,
      text: e.text.trim(),
      time: e.time && /^\d{1,2}:\d{2}$/.test(e.time) ? e.time.padStart(5, "0") : null,
      unsure: e.unsure,
    }));
}

async function run(content: Anthropic.Beta.BetaContentBlockParam[], system: string, effort: "low" | "medium") {
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    output_config: { effort, format: betaZodOutputFormat(DraftsSchema) },
    messages: [{ role: "user", content }],
  });
  if (response.stop_reason === "refusal") throw new Error("Claude declined to read this.");
  return clean(response.parsed_output);
}

/** Turn typed or dictated text into calendar entries. */
export function parseText(text: string, today: string, weekday: string, viewing: string) {
  const system = `You turn a person's typed or dictated note into entries for a shared family calendar.
${context(today, weekday)}
${SLOT_RULES}
Write each entry's text briefly and naturally, without the date or time (those are stored separately). One note may contain several entries, or one event that repeats on several days: make one entry per day. If the note gives no date at all, use ${viewing} (the day they have open in the app).`;
  return run([{ type: "text", text }], system, "low");
}

/** Read a photo of a handwritten wall calendar into entries. */
export function scanPhoto(imageBase64: string, mediaType: "image/jpeg" | "image/png" | "image/webp", today: string, weekday: string, hint?: string) {
  const system = `You read photos of a handwritten family wall calendar (usually a year planner with a row or column per day) and list every entry written on it.
${context(today, weekday)}
Work out the month and year from the calendar's headings; if the year isn't visible, assume the current one (or next year for months already past, if the calendar looks like it covers next year).
${SLOT_RULES}
Copy each entry's wording faithfully, correcting only obvious spelling. Ignore printed content such as public holidays, week numbers and moon phases. Set unsure to true when the handwriting or the day it sits on is hard to read. Return an empty list if you can't find any handwritten entries.`;
  return run(
    [
      { type: "image", source: { type: "base64", media_type: mediaType, data: imageBase64 } },
      { type: "text", text: hint?.trim() ? `Note from the person who took the photo: ${hint}` : "List the handwritten entries on this calendar." },
    ],
    system,
    "medium",
  );
}

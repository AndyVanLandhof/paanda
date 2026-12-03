/**
 * End-to-end, with the REAL ElevenLabs realtime service and the REAL model.
 * Needs ELEVENLABS_API_KEY and ANTHROPIC_API_KEY, and a network that allows WebSockets
 * to api.elevenlabs.io. Recordings: scripts/make-recordings.sh (Mac) or .mjs (Linux).
 */
import { expect, test } from "@playwright/test";
import { resolveWhen } from "../../lib/voice/dates";
import { findFree } from "../../lib/voice/freebusy";
import { sayRange } from "../../lib/voice/say";
import { ev } from "../unit/fixtures";
import { events, fakeMicrophone, inOrder, seed, stored } from "./helpers";

test.skip(
  !process.env.ANTHROPIC_API_KEY || !process.env.ELEVENLABS_API_KEY,
  "Needs ANTHROPIC_API_KEY and ELEVENLABS_API_KEY (real services)",
);

const TZ = "Europe/London";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
const dayOf = (phrase: string) => {
  const r = resolveWhen(phrase, new Date(), TZ);
  if (!r.ok) throw new Error(`can't resolve ${phrase}`);
  return r.range.start.slice(0, 10);
};

test("asks 'are we free on Saturday afternoon?' and answers from find_free, out loud only", async ({ page }) => {
  const sat = dayOf("saturday");
  const calendar = [ev(sat, "Football", { time: "14:00", end: "15:30", people: ["Andy"] })];
  seed(calendar);
  const expected = findFree(calendar, { start: `${sat}T12:00`, end: `${sat}T17:00` }, "both", { me: "Andy", partner: "Sam" }).map((f) =>
    sayRange(f.start, f.end, today()),
  );

  await fakeMicrophone(page, "free-saturday.wav");
  const answered = page.waitForResponse((r) => r.url().endsWith("/api/assistant"), { timeout: 60_000 });
  const spoke = page.waitForRequest((r) => r.url().includes("/api/speak"), { timeout: 70_000 });
  await page.goto("/");

  const res = await answered;
  const request = JSON.parse(res.request().postData() ?? "{}");
  expect(request.text).toMatch(/free on saturday afternoon/i);

  const evs = events(await res.text());
  const card = evs.find((e) => e.type === "card" && e.card?.kind === "free")?.card;
  expect(card?.items?.map((i) => i.when)).toEqual(expected);
  const reply = evs.filter((e) => e.type === "say").map((e) => e.text).join(" ");
  expect(reply).toMatch(/3:30/); // the gap after football
  await spoke; // it was spoken

  await expect
    .poll(async () => inOrder(await page.evaluate(() => (window as unknown as { __badge: string[] }).__badge), ["ready", "hearing", "ready"]), {
      timeout: 20_000,
    })
    .toBe(true);

  // Nothing is shown as text: not the question, not the spoken answer.
  const body = await page.locator("body").innerText();
  expect(body).not.toMatch(/are we free/i);
  for (const e of evs.filter((e) => e.type === "say")) expect(body).not.toContain(e.text!);
});

test("'Add dinner with Sam on Friday at seven' is saved only after the spoken yes", async ({ page }) => {
  seed([]);
  await fakeMicrophone(page, "add-dinner-yes.wav");
  const first = page.waitForResponse((r) => r.url().endsWith("/api/assistant"), { timeout: 60_000 });
  await page.goto("/");

  const draft = events(await (await first).text());
  expect(draft.find((e) => e.type === "done")?.draftId).toBeTruthy();
  expect(draft.filter((e) => e.type === "say").map((e) => e.text).join(" ")).toMatch(/Shall I add it\?|Add it anyway\?/);
  expect(stored()).toEqual([]); // read back, not saved

  const second = await page.waitForResponse((r) => r.url().endsWith("/api/assistant"), { timeout: 60_000 });
  expect(JSON.parse(second.request().postData() ?? "{}").text).toMatch(/^yes/i);
  await second.text();
  const saved = stored();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ date: dayOf("friday"), time: "19:00", who: "Andy" });
  expect(saved[0].text).toMatch(/dinner/i);
});

test("without the yes, nothing is created", async ({ page }) => {
  seed([]);
  await fakeMicrophone(page, "add-dinner-no-yes.wav");
  const first = page.waitForResponse((r) => r.url().endsWith("/api/assistant"), { timeout: 60_000 });
  await page.goto("/");
  await (await first).text();
  await page.waitForTimeout(25_000); // the rest of the recording is silence
  expect(stored()).toEqual([]);
});

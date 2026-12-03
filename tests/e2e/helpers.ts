import type { Page } from "@playwright/test";
import fs from "fs";
import path from "path";
import { DATA_FILE } from "../../playwright.config";
import type { Entry } from "../../lib/types";

export { DATA_FILE };

/**
 * Replace getUserMedia so the app's "microphone" plays a WAV file, and record the
 * listening badge's states as they change.
 */
export async function fakeMicrophone(page: Page, wav: string) {
  const file = path.join(__dirname, "audio", wav);
  await page.route("**/__test-audio/**", (route) =>
    route.fulfill({ body: fs.readFileSync(file), contentType: "audio/wav" }),
  );
  await page.addInitScript(() => {
    localStorage.setItem("paanda:who", "Andy");
    const w = window as unknown as { __badge: string[]; __micStarted?: number };
    w.__badge = [];
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext();
      const buf = await (await fetch("/__test-audio/mic.wav")).arrayBuffer();
      const audio = await ctx.decodeAudioData(buf);
      const src = ctx.createBufferSource();
      src.buffer = audio;
      const dest = ctx.createMediaStreamDestination();
      src.connect(dest);
      src.start();
      w.__micStarted = Date.now();
      return dest.stream;
    };
    const watch = () => {
      const s = document.querySelector(".listen-badge")?.getAttribute("data-state") ?? "none";
      if (w.__badge[w.__badge.length - 1] !== s) w.__badge.push(s);
    };
    new MutationObserver(watch).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state"] });
  });
}

export function seed(entries: Entry[]) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(Object.fromEntries(entries.map((e) => [e.id, e])), null, 2));
}

export function stored(): Entry[] {
  try {
    return Object.values(JSON.parse(fs.readFileSync(DATA_FILE, "utf8")));
  } catch {
    return [];
  }
}

/** Parse an /api/assistant NDJSON body into its events. */
export function events(body: string): { type: string; text?: string; card?: { kind: string; items?: { when: string }[] }; draftId?: string | null }[] {
  return body
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** True if `want` appears in order (not necessarily adjacent) within `seq`. */
export function inOrder(seq: string[], want: string[]) {
  let i = 0;
  for (const s of seq) if (s === want[i]) i++;
  return i === want.length;
}

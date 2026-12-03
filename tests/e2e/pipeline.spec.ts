/**
 * The browser audio pipeline, end to end, where the realtime WebSocket can't be reached
 * (e.g. a sandbox whose proxy blocks WebSocket upgrades).
 *
 * Real: the app page, getUserMedia → AudioWorklet → 16 kHz Int16 100 ms chunks, the WebSocket
 * protocol and query parameters, the listening badge, and the transcription itself — the captured
 * audio is sent to ElevenLabs speech-to-text (batch, over HTTPS).
 * Stand-in: a local WebSocket server plays the part of the realtime endpoint, replaying that real
 * transcript as partial/committed messages. The assistant call is stopped at the network
 * (no model is called here), so this test checks hearing, not answering.
 */
import { expect, test } from "@playwright/test";
import { WebSocketServer, type WebSocket } from "ws";
import { fakeMicrophone, inOrder, seed } from "./helpers";

test.skip(!process.env.ELEVENLABS_API_KEY, "Needs ELEVENLABS_API_KEY for the batch transcription check");

const WS_PORT = 3211;

async function transcribe(pcm: Buffer): Promise<string> {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  const form = new FormData();
  form.append("model_id", "scribe_v2");
  form.append("language_code", "en");
  form.append("file", new Blob([Buffer.concat([h, pcm])], { type: "audio/wav" }), "captured.wav");
  const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
    method: "POST",
    headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY! },
    body: form,
  });
  if (!res.ok) throw new Error(`speech-to-text ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { text: string }).text;
}

test("microphone audio is captured at 16 kHz in 100 ms chunks, is real speech, and drives the badge", async ({ page }) => {
  seed([]);
  const chunks: Buffer[] = [];
  const shapes: Record<string, unknown>[] = [];
  let query: URLSearchParams | null = null;
  let socket: WebSocket | null = null;
  const wss = new WebSocketServer({ port: WS_PORT });
  wss.on("connection", (ws, req) => {
    socket = ws;
    query = new URL(req.url ?? "", "http://x").searchParams;
    ws.send(JSON.stringify({ message_type: "session_started", session_id: "local", config: {} }));
    ws.on("message", (data) => {
      const m = JSON.parse(String(data));
      if (shapes.length < 3) shapes.push({ ...m, audio_base_64: undefined });
      if (m.message_type === "input_audio_chunk") chunks.push(Buffer.from(m.audio_base_64, "base64"));
    });
  });

  try {
    await page.route("**/api/listen", (r) =>
      r.fulfill({ json: { available: true, token: "local-test", url: `ws://localhost:${WS_PORT}/v1/speech-to-text/realtime` } }),
    );
    await page.route("**/api/config", (r) => r.fulfill({ json: { people: ["Andy", "Sam"], voice: true } }));
    const assistant = page.waitForRequest((r) => r.url().endsWith("/api/assistant"), { timeout: 60_000 });
    await page.route("**/api/assistant", (r) => r.abort()); // no model in this test
    await fakeMicrophone(page, "free-saturday.wav");
    await page.goto("/");

    // The recording is 5 s silence, the question, then silence: wait for ~10 s of audio.
    await expect.poll(() => chunks.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(100);

    // Protocol and format
    expect(query!.get("model_id")).toBe("scribe_v2_realtime");
    expect(query!.get("audio_format")).toBe("pcm_16000");
    expect(query!.get("commit_strategy")).toBe("vad");
    expect(query!.get("vad_silence_threshold_secs")).toBe("0.9");
    expect(query!.get("language_code")).toBe("en");
    expect(query!.get("filter_background_audio")).toBe("true");
    expect(query!.get("token")).toBe("local-test");
    expect(query!.getAll("keyterms")).toEqual(expect.arrayContaining(["Andy", "Sam", "dinner"]));
    expect(shapes[0]).toMatchObject({ message_type: "input_audio_chunk", commit: false, sample_rate: 16000 });
    expect(new Set(chunks.map((c) => c.length))).toEqual(new Set([3200])); // 1600 samples × 2 bytes = 100 ms

    // The captured audio really is the question: real ElevenLabs transcription.
    const heard = await transcribe(Buffer.concat(chunks));
    console.log("ElevenLabs heard:", JSON.stringify(heard));
    expect(heard).toMatch(/are we free on saturday afternoon/i);

    // Replay it the way the realtime service would; the app should hear it and pass it on.
    const words = heard.split(/\s+/);
    for (let n = 1; n <= words.length; n++) {
      socket!.send(JSON.stringify({ message_type: "partial_transcript", text: words.slice(0, n).join(" ") }));
      await page.waitForTimeout(120);
    }
    socket!.send(JSON.stringify({ message_type: "committed_transcript", text: heard }));
    const req = await assistant;
    expect(JSON.parse(req.postData() ?? "{}")).toMatchObject({ text: heard, who: "Andy" });

    const badge = await page.evaluate(() => (window as unknown as { __badge: string[] }).__badge);
    console.log("badge states:", badge.join(" → "));
    expect(inOrder(badge, ["ready", "hearing", "ready"])).toBe(true);

    // Never shows the words.
    expect(await page.locator("body").innerText()).not.toMatch(/are we free/i);

    // Noise ("um") is dropped: no request is made.
    let extra = 0;
    page.on("request", (r) => r.url().endsWith("/api/assistant") && extra++);
    socket!.send(JSON.stringify({ message_type: "committed_transcript", text: "um" }));
    await page.waitForTimeout(500);
    expect(extra).toBe(0); // noise is dropped
  } finally {
    wss.close();
  }
});

test("hidden page releases the microphone; visible again reconnects", async ({ page }) => {
  seed([]);
  let connections = 0;
  const wss = new WebSocketServer({ port: WS_PORT });
  wss.on("connection", (ws) => {
    connections++;
    ws.send(JSON.stringify({ message_type: "session_started", session_id: "local", config: {} }));
  });
  try {
    await page.route("**/api/listen", (r) =>
      r.fulfill({ json: { available: true, token: "t", url: `ws://localhost:${WS_PORT}/v1/speech-to-text/realtime` } }),
    );
    await page.route("**/api/config", (r) => r.fulfill({ json: { people: ["Andy", "Sam"], voice: true } }));
    await fakeMicrophone(page, "free-saturday.wav");
    await page.goto("/");
    await expect(page.locator(".listen-badge")).toHaveAttribute("data-state", "ready");
    expect(connections).toBe(1);

    const setVisibility = (v: "hidden" | "visible") =>
      page.evaluate((v) => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });
        document.dispatchEvent(new Event("visibilitychange"));
      }, v);

    await setVisibility("hidden");
    await expect(page.locator(".listen-badge")).toHaveCount(0); // off: mic released, badge gone
    await setVisibility("visible");
    await expect(page.locator(".listen-badge")).toHaveAttribute("data-state", "ready");
    expect(connections).toBe(2);
  } finally {
    wss.close();
  }
});

test("with no ElevenLabs key the feature is hidden", async ({ page }) => {
  await page.route("**/api/listen", (r) => r.fulfill({ json: { available: false } }));
  await page.route("**/api/config", (r) => r.fulfill({ json: { people: ["Andy", "Sam"], voice: true } }));
  await fakeMicrophone(page, "free-saturday.wav");
  await page.goto("/");
  await page.waitForTimeout(1500);
  await expect(page.locator(".listen-badge")).toHaveCount(0);
});

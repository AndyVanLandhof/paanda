// Make the end-to-end test recordings with ElevenLabs text-to-speech (works on Linux).
// Same scripts as make-recordings.sh: silence, a sentence, silence. 16 kHz mono 16-bit WAV.
// Usage: ELEVENLABS_API_KEY=... node scripts/make-recordings.mjs
import { writeFileSync, mkdirSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "tests", "e2e", "audio");
const KEY = process.env.ELEVENLABS_API_KEY;
const VOICE = process.env.RECORDING_VOICE_ID || "JBFqnCBsd6RMkjVDRZzb";
const RATE = 16000;

const RECORDINGS = {
  "free-saturday": [5000, "Are we free on Saturday afternoon?", 12000],
  "add-dinner-yes": [5000, "Add dinner with Sam on Friday at seven.", 15000, "Yes.", 10000],
  "add-dinner-no-yes": [5000, "Add dinner with Sam on Friday at seven.", 25000],
};

async function speak(text) {
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}?output_format=pcm_16000`, {
    method: "POST",
    headers: { "xi-api-key": KEY ?? "", "Content-Type": "application/json" },
    body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }),
  });
  if (!res.ok) throw new Error(`TTS ${res.status}: ${await res.text()}`);
  return Buffer.from(await res.arrayBuffer());
}

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

mkdirSync(OUT, { recursive: true });
for (const [name, parts] of Object.entries(RECORDINGS)) {
  const chunks = [];
  for (const p of parts) chunks.push(typeof p === "number" ? Buffer.alloc(Math.round((p / 1000) * RATE) * 2) : await speak(p));
  writeFileSync(join(OUT, `${name}.wav`), wav(Buffer.concat(chunks)));
  console.log(`${name}.wav`);
}

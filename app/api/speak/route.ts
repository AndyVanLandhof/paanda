import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/store";

export const dynamic = "force-dynamic";

const VOICE = process.env.ELEVENLABS_VOICE_ID || "JBFqnCBsd6RMkjVDRZzb";

/** Streams one sentence of speech (ElevenLabs Flash). GET so an <audio> element can play it directly. */
export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return new Response("Voice not configured", { status: 404 });
  const text = (new URL(req.url).searchParams.get("t") ?? "").slice(0, 500).trim();
  if (!text) return new Response("No text", { status: 400 });
  if (!(await rateLimit("speak", 600, 3600))) return new Response("Too many requests", { status: 429 });

  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}/stream?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }),
  });
  if (!res.ok || !res.body) {
    console.error("ElevenLabs TTS failed", res.status, await res.text().catch(() => ""));
    return new Response("Speech failed", { status: 502 });
  }
  return new Response(res.body, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
}

import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/store";

export const dynamic = "force-dynamic";

const WS_URL = "wss://api.elevenlabs.io/v1/speech-to-text/realtime";

/** A single-use token for ElevenLabs realtime speech-to-text. The API key never leaves the server. */
export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key || !process.env.ANTHROPIC_API_KEY) return NextResponse.json({ available: false });

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const limit = Number(process.env.LISTEN_RATE_LIMIT || 60); // tokens per hour per address
  if (!(await rateLimit(`listen:${ip}`, limit, 3600))) {
    return NextResponse.json({ available: true, error: "rate_limited" }, { status: 429 });
  }

  const res = await fetch(
    "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe?max_session_duration_seconds=900",
    { method: "POST", headers: { "xi-api-key": key }, cache: "no-store" },
  );
  if (!res.ok) {
    console.error("ElevenLabs token failed", res.status, await res.text().catch(() => ""));
    return NextResponse.json({ available: true, error: "token_failed" }, { status: 502 });
  }
  const { token } = (await res.json()) as { token: string };
  return NextResponse.json({ available: true, token, url: WS_URL }, { headers: { "Cache-Control": "no-store" } });
}

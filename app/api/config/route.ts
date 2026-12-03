import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { household } from "@/lib/household";

export const dynamic = "force-dynamic";

export async function GET() {
  const denied = await requireAuth();
  if (denied) return denied;
  return NextResponse.json({
    people: household(),
    voice: Boolean(process.env.ELEVENLABS_API_KEY) && Boolean(process.env.ANTHROPIC_API_KEY),
  });
}

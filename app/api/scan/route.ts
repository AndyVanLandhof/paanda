import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { scanPhoto } from "@/lib/claude";
import { isDate } from "@/lib/types";

export const maxDuration = 300;

const TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

/** { image: dataURL, today, weekday, hint? } -> { drafts } */
export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const { image, today, weekday, hint } = await req.json().catch(() => ({}));
  const match = typeof image === "string" ? image.match(/^data:(image\/[a-z]+);base64,(.+)$/) : null;
  const mediaType = match?.[1] as (typeof TYPES)[number] | undefined;
  if (!match || !mediaType || !TYPES.includes(mediaType) || !isDate(today)) {
    return NextResponse.json({ error: "Missing photo or date" }, { status: 400 });
  }
  try {
    const drafts = await scanPhoto(match[2], mediaType, today, String(weekday ?? ""), typeof hint === "string" ? hint.slice(0, 500) : undefined);
    return NextResponse.json({ drafts });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Couldn't read the photo just now — try again." }, { status: 502 });
  }
}

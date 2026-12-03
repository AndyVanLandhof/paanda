import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { parseText } from "@/lib/claude";
import { isDate } from "@/lib/types";

export const maxDuration = 60;

/** { text, today: "YYYY-MM-DD", weekday, viewing: day on screen } -> { drafts } */
export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const { text, today, weekday, viewing } = await req.json().catch(() => ({}));
  if (typeof text !== "string" || !text.trim() || !isDate(today)) {
    return NextResponse.json({ error: "Missing text or date" }, { status: 400 });
  }
  try {
    const drafts = await parseText(text.slice(0, 4000), today, String(weekday ?? ""), isDate(viewing) ? viewing : today);
    return NextResponse.json({ drafts });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Couldn't understand that just now — try again." }, { status: 502 });
  }
}

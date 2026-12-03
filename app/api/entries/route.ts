import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { requireAuth } from "@/lib/auth";
import { listEntries } from "@/lib/store";
import { addEntries } from "@/lib/calendar";
import { isDate, isSlot, type Entry, type Source } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const { searchParams } = new URL(req.url);
  const from = searchParams.get("from") ?? undefined;
  const to = searchParams.get("to") ?? undefined;
  return NextResponse.json({ entries: await listEntries(from, to) }, { headers: { "Cache-Control": "no-store" } });
}

/** Create one or more entries: { entries: [{date, slot, text, time?}], source, who } */
export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  const items: unknown[] = Array.isArray(body?.entries) ? body.entries : [];
  const source: Source = ["typed", "voice", "photo"].includes(body?.source) ? body.source : "typed";
  const who = typeof body?.who === "string" && body.who.trim() ? body.who.trim().slice(0, 40) : null;
  const now = new Date().toISOString();

  const entries: Entry[] = [];
  for (const raw of items) {
    const i = raw as Record<string, unknown>;
    if (!isDate(i.date) || !isSlot(i.slot) || typeof i.text !== "string" || !i.text.trim()) continue;
    entries.push({
      id: randomUUID(),
      date: i.date,
      slot: i.slot,
      text: i.text.trim().slice(0, 500),
      time: typeof i.time === "string" && /^\d{2}:\d{2}$/.test(i.time) ? i.time : null,
      source,
      who,
      createdAt: now,
      updatedAt: now,
    });
  }
  if (entries.length === 0) return NextResponse.json({ error: "Nothing to save" }, { status: 400 });
  await addEntries(entries, who);
  return NextResponse.json({ entries });
}

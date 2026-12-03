import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { getEntry } from "@/lib/store";
import { removeEntry, updateEntry } from "@/lib/calendar";
import { isDate, isSlot } from "@/lib/types";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Ctx) {
  const denied = await requireAuth();
  if (denied) return denied;
  const { id } = await params;
  const entry = await getEntry(id);
  if (!entry) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  if (isDate(body.date)) entry.date = body.date;
  if (isSlot(body.slot)) entry.slot = body.slot;
  if (typeof body.text === "string" && body.text.trim()) entry.text = body.text.trim().slice(0, 500);
  if (body.time === null || (typeof body.time === "string" && /^\d{2}:\d{2}$/.test(body.time))) entry.time = body.time;
  if (body.end === null || (typeof body.end === "string" && /^\d{2}:\d{2}$/.test(body.end))) entry.end = body.end;
  await updateEntry(entry, typeof body.who === "string" ? body.who : null);
  return NextResponse.json({ entry });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const denied = await requireAuth();
  if (denied) return denied;
  const { id } = await params;
  await removeEntry(id, new URL(req.url).searchParams.get("who"));
  return NextResponse.json({ ok: true });
}

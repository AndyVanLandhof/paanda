import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { deleteEntry, getEntry, saveEntries } from "@/lib/store";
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
  entry.updatedAt = new Date().toISOString();
  await saveEntries([entry]);
  return NextResponse.json({ entry });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const denied = await requireAuth();
  if (denied) return denied;
  const { id } = await params;
  await deleteEntry(id);
  return NextResponse.json({ ok: true });
}

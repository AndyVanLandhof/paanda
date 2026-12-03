import { randomUUID } from "crypto";
import { deleteEntry, getEntry, logChange, markUndone, recentChanges, saveEntries } from "./store";
import type { Change, Entry } from "./types";

/** Every write goes through here so it is logged with who made it and can be undone. */

async function log(kind: Change["kind"], by: string | null, before: Entry | null, after: Entry | null) {
  const c: Change = {
    id: randomUUID(),
    at: new Date().toISOString(),
    by,
    kind,
    entryId: (after ?? before)!.id,
    before,
    after,
  };
  await logChange(c);
  return c;
}

export async function addEntries(entries: Entry[], by: string | null) {
  await saveEntries(entries);
  for (const e of entries) await log("add", by, null, e);
}

export async function updateEntry(next: Entry, by: string | null) {
  const before = await getEntry(next.id);
  next.updatedAt = new Date().toISOString();
  await saveEntries([next]);
  await log("update", by, before, next);
  return next;
}

export async function removeEntry(id: string, by: string | null) {
  const before = await getEntry(id);
  if (!before) return null;
  await deleteEntry(id);
  await log("delete", by, before, null);
  return before;
}

/** The most recent change that can still be undone, preferring this person's own. */
export async function lastUndoable(by: string | null): Promise<Change | null> {
  const list = (await recentChanges(50)).filter((c) => !c.undone && c.kind !== "undo");
  return list.find((c) => by && c.by === by) ?? list[0] ?? null;
}

export async function undoChange(c: Change, by: string | null) {
  if (c.kind === "add" && c.after) await deleteEntry(c.after.id);
  else if (c.before) await saveEntries([c.before]); // update or delete: put the old version back
  await markUndone(c.id);
  await log("undo", by, c.after, c.before ?? c.after);
}

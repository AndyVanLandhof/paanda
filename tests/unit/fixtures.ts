import type { Entry, Slot } from "@/lib/types";

let n = 0;
export function ev(date: string, text: string, opts: Partial<Entry> & { slot?: Slot } = {}): Entry {
  const time = opts.time ?? null;
  const slot: Slot = opts.slot ?? (time ? (time < "12:00" ? "morning" : time < "17:00" ? "afternoon" : "evening") : "morning");
  return {
    id: `e${++n}`,
    date,
    slot,
    text,
    time,
    end: opts.end ?? null,
    allDay: opts.allDay ?? false,
    people: opts.people ?? [],
    source: "typed",
    who: "Andy",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  };
}

export const SLOTS = ["morning", "afternoon", "evening"] as const;
export type Slot = (typeof SLOTS)[number];

export type Source = "typed" | "voice" | "photo" | "assistant";

export interface Entry {
  id: string;
  date: string; // YYYY-MM-DD
  slot: Slot;
  text: string;
  time: string | null; // "HH:MM" if a time was given
  end?: string | null; // "HH:MM" end time, if known
  allDay?: boolean;
  /** Who it's for. Missing or empty = both of us. */
  people?: string[];
  location?: string | null;
  notes?: string | null;
  source: Source;
  who: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A suggested entry from Claude, before the user confirms it. */
export interface Draft {
  date: string;
  slot: Slot;
  text: string;
  time: string | null;
  unsure?: boolean;
}

export const isDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

export const isSlot = (s: unknown): s is Slot =>
  typeof s === "string" && (SLOTS as readonly string[]).includes(s);

export const normalise = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** A saved change, so it can be undone ("undo that"). */
export interface Change {
  id: string;
  at: string;
  by: string | null;
  kind: "add" | "update" | "delete" | "undo";
  entryId: string;
  before: Entry | null;
  after: Entry | null;
  undone?: boolean;
}

import { classifyReply } from "./filters";

/** A change the assistant has proposed but not saved. Only a spoken yes saves it. */
export interface Draft {
  id: string;
  kind: "add" | "update" | "delete" | "undo";
  by: string | null;
  createdAt: number; // ms
  /** what the assistant read back, e.g. "Dentist, Tuesday the 9th from 10am till 11am, for you" */
  readback: string;
  /** what to do on yes (shape depends on kind) */
  payload: unknown;
}

export const DRAFT_TTL_MS = 60_000;

export type Decision =
  | { type: "none" } // no draft pending: handle normally
  | { type: "commit" } // clear yes, in time: save it
  | { type: "cancel" } // clear no: drop it
  | { type: "expired"; saidYes: boolean } // too late: drop it; tell them if they said yes
  | { type: "edit" }; // anything else: drop it and treat the words as a new request about it

export function decide(draft: Draft | null, utterance: string, now: number): Decision {
  if (!draft) return { type: "none" };
  const reply = classifyReply(utterance);
  if (now - draft.createdAt > DRAFT_TTL_MS) return { type: "expired", saidYes: reply === "yes" };
  if (reply === "yes") return { type: "commit" };
  if (reply === "no") return { type: "cancel" };
  return { type: "edit" };
}

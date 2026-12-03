/** Deciding what to do with what the microphone heard. Pure functions, shared by browser and tests. */

const FILLERS = new Set(["um", "umm", "uh", "uhh", "er", "erm", "hmm", "hm", "mm", "mmm", "ah", "oh", "eh", "huh", "uh-huh", "mhm"]);

export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9'\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

export const realWords = (text: string) => words(text).filter((w) => !FILLERS.has(w));

/** Nothing but "um", "uh", coughs or punctuation. */
export const isNoise = (text: string) => realWords(text).length === 0;

const ASIDES = new Set([
  "thanks", "thank you", "thanks a lot", "thank you very much", "cheers", "ok", "okay", "ok thanks", "okay thanks",
  "great", "great thanks", "cool", "nice", "lovely", "perfect", "brilliant", "good", "alright", "all right", "right",
  "got it", "fine", "sounds good", "yeah", "yes", "yep", "mm hmm", "sure", "ok cool", "okay cool", "awesome", "ta",
]);

/** A conversational aside that isn't a request ("thanks", "ok", "great"). */
export function isAside(text: string): boolean {
  return ASIDES.has(realWords(text).join(" "));
}

export interface Spoken {
  text: string;
  /** when playback finished (ms); undefined while still playing or held */
  endedAt?: number;
}

/**
 * Echo: the assistant's own voice coming back through the speaker.
 * If 60% or more of the heard words were spoken by the assistant in the last 3 seconds, it's echo.
 */
export function isEcho(heard: string, spoken: Spoken[], now: number, windowMs = 3000): boolean {
  const heardWords = realWords(heard);
  if (heardWords.length === 0) return false;
  const recent = new Set(
    spoken.filter((s) => s.endedAt === undefined || now - s.endedAt <= windowMs).flatMap((s) => realWords(s.text)),
  );
  if (recent.size === 0) return false;
  const matched = heardWords.filter((w) => recent.has(w)).length;
  return matched / heardWords.length >= 0.6;
}

// ---------- yes / no ----------

const YES_CORE = new Set(["yes", "yeah", "yep", "yup", "ya", "yea", "sure", "ok", "okay", "alright", "absolutely", "definitely", "correct", "fine"]);
const YES_PHRASES = ["go ahead", "do it", "add it", "save it", "please do", "that's right", "thats right", "that's fine", "sounds good", "go for it", "move it", "delete it", "undo it"];
const YES_EXTRA = new Set(["please", "thanks", "thank", "you", "that's", "thats", "it", "great", "perfect", "lovely", "good", "go", "ahead", "do", "right", "that", "is"]);
const NO_WORDS = new Set(["no", "nope", "nah", "cancel", "don't", "dont", "stop", "never", "mind", "forget", "it", "thanks", "thank", "you", "leave", "not", "actually", "wait"]);
const NO_CORE = new Set(["no", "nope", "nah", "cancel", "don't", "dont", "never", "forget", "leave"]);

export type Reply = "yes" | "no" | "other";

/** A clear yes, a clear no, or anything else (which edits or replaces the draft). */
export function classifyReply(text: string): Reply {
  let w = realWords(text).join(" ");
  if (!w) return "other";
  let hadPhrase = false;
  for (const p of YES_PHRASES) {
    if (w.includes(p)) {
      w = w.replace(p, " ");
      hadPhrase = true;
    }
  }
  const rest = w.split(/\s+/).filter(Boolean);
  const hasNo = rest.some((x) => NO_CORE.has(x));
  if (!hasNo && rest.every((x) => YES_CORE.has(x) || YES_EXTRA.has(x)) && (hadPhrase || rest.some((x) => YES_CORE.has(x)))) {
    return "yes";
  }
  if (hasNo && rest.every((x) => NO_WORDS.has(x))) return "no";
  return "other";
}

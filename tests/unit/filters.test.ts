import { describe, expect, it } from "vitest";
import { classifyReply, isAside, isEcho, isNoise } from "@/lib/voice/filters";

describe("noise", () => {
  it.each(["um", "Uh, er...", "hmm", ""])("'%s' is noise", (t) => expect(isNoise(t)).toBe(true));
  it("a request is not noise", () => expect(isNoise("um, are we free tomorrow")).toBe(false));
});

describe("asides", () => {
  it.each(["Thanks", "thank you!", "OK", "great", "Cool.", "lovely"])("'%s' is an aside", (t) => expect(isAside(t)).toBe(true));
  it.each(["thanks, and what about Sunday?", "ok add football on Monday", "are we free"])("'%s' is not", (t) =>
    expect(isAside(t)).toBe(false),
  );
});

describe("echo", () => {
  const now = 100_000;
  const spoken = [{ text: "You're both free on Saturday from 2 till 5.", endedAt: now - 1000 }];
  it("the assistant's own words coming back are echo", () => {
    expect(isEcho("both free on Saturday from 2 till 5", spoken, now)).toBe(true);
  });
  it("a new question that shares a word or two is not echo", () => {
    expect(isEcho("what about Sunday morning then", spoken, now)).toBe(false);
  });
  it("after 3 seconds it is no longer treated as echo", () => {
    expect(isEcho("both free on Saturday from 2 till 5", spoken, now + 3000)).toBe(false);
  });
  it("still playing (or paused) counts as recent", () => {
    expect(isEcho("free on saturday", [{ text: "You're free on Saturday" }], now)).toBe(true);
  });
});

describe("yes / no", () => {
  it.each(["yes", "Yes please.", "yep", "yeah go ahead", "go ahead", "do it", "sure", "ok", "okay thanks", "yes that's right", "add it"])(
    "'%s' is a yes",
    (t) => expect(classifyReply(t)).toBe("yes"),
  );
  it.each(["no", "No thanks", "nope", "cancel", "don't", "never mind", "forget it"])("'%s' is a no", (t) =>
    expect(classifyReply(t)).toBe("no"),
  );
  it.each(["yes but make it 11", "no, make it 11", "what about Sunday", "maybe", "yes and also add football", "um"])(
    "'%s' is neither",
    (t) => expect(classifyReply(t)).toBe("other"),
  );
});

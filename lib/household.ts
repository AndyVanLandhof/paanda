/**
 * The two people who share the calendar, from HOUSEHOLD="Andy,Sam".
 * "Me" is whoever is signed in on this phone (chosen once, kept on the device).
 */
export function household(): string[] {
  return (process.env.HOUSEHOLD ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 2);
}

export function partnerOf(me: string | null | undefined, people = household()): string | null {
  if (!me) return null;
  return people.find((p) => p.toLowerCase() !== me.toLowerCase()) ?? null;
}

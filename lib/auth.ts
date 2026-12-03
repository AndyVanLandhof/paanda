import { createHash } from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

export const COOKIE = "paanda_auth";

export function tokenFor(passcode: string) {
  return createHash("sha256").update(`paanda:${passcode}`).digest("hex");
}

/** Returns a 401 response if the request isn't signed in, otherwise null. */
export async function requireAuth(): Promise<NextResponse | null> {
  const passcode = process.env.APP_PASSCODE;
  if (!passcode) return null; // no passcode configured (local dev)
  const jar = await cookies();
  if (jar.get(COOKIE)?.value === tokenFor(passcode)) return null;
  return NextResponse.json({ error: "unauthorised" }, { status: 401 });
}

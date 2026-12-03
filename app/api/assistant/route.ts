import { requireAuth } from "@/lib/auth";
import { converse, type Turn } from "@/lib/assistant/converse";
import type { Subject } from "@/lib/assistant/tools";
import { household, partnerOf } from "@/lib/household";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One spoken request in; newline-delimited JSON events out:
 * {"type":"say","text":...} as each sentence is ready, {"type":"card",...}, then {"type":"done",...}.
 * Nothing here is stored except drafts (60 s) and the change log for confirmed changes.
 */
export async function POST(req: Request) {
  const denied = await requireAuth();
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  const text = typeof body?.text === "string" ? body.text.trim().slice(0, 1000) : "";
  if (!text) return new Response("No text", { status: 400 });

  const people = household();
  const me = typeof body.who === "string" && body.who.trim() && body.who !== "–" ? body.who.trim() : null;
  const history: Turn[] = Array.isArray(body.history)
    ? body.history
        .filter((t: Turn) => (t?.role === "user" || t?.role === "assistant") && typeof t.text === "string")
        .slice(-10)
        .map((t: Turn) => ({ role: t.role, text: t.text.slice(0, 1000) }))
    : [];
  const tz = typeof body.tz === "string" && body.tz ? body.tz : process.env.TIMEZONE || "Europe/London";

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (o: unknown) => controller.enqueue(enc.encode(JSON.stringify(o) + "\n"));
      try {
        for await (const ev of converse({
          text,
          me,
          partner: partnerOf(me, people),
          history,
          subject: (body.subject as Subject) ?? null,
          draftId: typeof body.draftId === "string" ? body.draftId : null,
          tz,
        })) {
          send(ev);
        }
      } catch (err) {
        console.error("assistant failed", err);
        send({ type: "say", text: "Sorry, something went wrong. Try again in a moment." });
        send({ type: "done", draftId: null, subject: body.subject ?? null, reply: "", changed: false, error: true });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
}

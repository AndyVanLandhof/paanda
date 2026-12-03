"use client";

import { useEffect, useRef, useState } from "react";
import type { Card, Subject } from "@/lib/assistant/tools";
import { createHandsFree, type ListenState } from "@/lib/handsFree";
import { isAside, isEcho, isNoise } from "@/lib/voice/filters";
import { Speaker } from "@/lib/voice/speaker";

interface Turn {
  role: "user" | "assistant";
  text: string;
}

const EVENT_WORDS = ["calendar", "dentist", "doctor", "dinner", "lunch", "breakfast", "football", "swimming", "school", "birthday", "party", "appointment", "weekend", "afternoon", "evening", "tomorrow"];

/**
 * Hands-free assistant: always listening while the app is open and visible.
 * Shows only a listening badge and a small card of events / free slots — never the words.
 * The conversation (last ~10 turns) lives here, in memory, for this session only.
 */
export function VoiceAssistant({ who, people, onChanged }: { who: string; people: string[]; onChanged: () => void }) {
  const [state, setState] = useState<ListenState>("off");
  const [card, setCard] = useState<Card | null>(null);
  const memory = useRef({ history: [] as Turn[], subject: null as Subject | null, draftId: null as string | null, lastReply: "" });
  const speaker = useRef<Speaker | null>(null);
  const inflight = useRef<AbortController | null>(null);
  const cardTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const whoRef = useRef(who);
  whoRef.current = who;

  useEffect(() => {
    const sp = (speaker.current ??= new Speaker());
    const unlock = () => sp.unlock();
    window.addEventListener("pointerdown", unlock, { once: true });

    const askedQuestion = () => Boolean(memory.current.draftId) || /\?\s*$/.test(memory.current.lastReply);

    const send = async (text: string) => {
      inflight.current?.abort();
      const ac = new AbortController();
      inflight.current = ac;
      const m = memory.current;
      const body = {
        text,
        who: whoRef.current,
        history: m.history.slice(-20),
        subject: m.subject,
        draftId: m.draftId,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
      m.history.push({ role: "user", text });
      m.draftId = null; // the server settles it with this reply, whatever it was
      try {
        const res = await fetch("/api/assistant", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: ac.signal,
        });
        if (!res.ok || !res.body) throw new Error(`assistant ${res.status}`);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            if (!line.trim()) continue;
            const ev = JSON.parse(line);
            if (ac.signal.aborted) return;
            if (ev.type === "say") sp.say(ev.text);
            else if (ev.type === "card") showCard(ev.card);
            else if (ev.type === "done") {
              m.draftId = ev.draftId;
              m.subject = ev.subject;
              m.lastReply = ev.reply;
              if (ev.reply) m.history.push({ role: "assistant", text: ev.reply });
              m.history = m.history.slice(-20);
              if (ev.changed) onChanged();
            }
          }
        }
      } catch (err) {
        if (!ac.signal.aborted) {
          console.warn("[assistant]", err);
          sp.say("Sorry, I couldn't reach the calendar just then.");
        }
      }
    };

    const hf = createHandsFree({
      keyterms: [...people, ...EVENT_WORDS],
      isEcho: (t) => isEcho(t, sp.spoken, Date.now()),
      onState: setState,
      onSpeechStart: () => sp.hold(),
      onFalseStart: () => sp.resume(),
      onUtterance: (text) => {
        if (isNoise(text) || isEcho(text, sp.spoken, Date.now())) return sp.resume();
        // "thanks", "ok", "great": ignore, unless we just asked a question (then it's the answer)
        if (isAside(text) && !askedQuestion()) return sp.resume();
        sp.stopAll();
        void send(text);
      },
    });
    hf.start();
    return () => {
      hf.stop();
      sp.stopAll();
      inflight.current?.abort();
      window.removeEventListener("pointerdown", unlock);
    };
    // people only change on sign-in
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people.join(",")]);

  function showCard(c: Card) {
    setCard(c);
    if (cardTimer.current) clearTimeout(cardTimer.current);
    cardTimer.current = setTimeout(() => setCard(null), 45_000);
  }

  if (state === "off" || state === "unavailable") return null;

  return (
    <>
      <ListeningBadge state={state} />
      {card && <AnswerCard card={card} onClose={() => setCard(null)} />}
    </>
  );
}

export function ListeningBadge({ state }: { state: ListenState }) {
  const hearing = state === "hearing";
  const label = hearing ? "Listening…" : state === "ready" ? "Listening for you" : state === "error" ? "Microphone off" : "Starting…";
  return (
    <div className={`listen-badge ${state}`} data-state={state} role="status" aria-live="polite" aria-label={label}>
      {hearing ? (
        <>
          <span className="bars" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          <span>Listening…</span>
        </>
      ) : (
        <span className="dot" aria-hidden />
      )}
    </div>
  );
}

function AnswerCard({ card, onClose }: { card: Card; onClose: () => void }) {
  return (
    <div className={`answer-card ${card.kind}`} data-kind={card.kind} onClick={onClose}>
      <div className="answer-title">{card.title}</div>
      {card.kind === "events" &&
        (card.items.length ? (
          <ul>
            {card.items.map((i) => (
              <li key={i.id}>
                <span className="when">{i.when}</span> {i.title}
                {i.for !== "both" && <span className="for"> · {i.for}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p>Nothing on</p>
        ))}
      {card.kind === "free" &&
        (card.items.length ? (
          <ul>
            {card.items.map((i, n) => (
              <li key={n}>{i.when}</li>
            ))}
          </ul>
        ) : (
          <p>No free time</p>
        ))}
      {(card.kind === "draft" || card.kind === "saved") && (
        <ul>
          {card.lines.map((l, n) => (
            <li key={n}>{l}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

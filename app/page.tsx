"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SLOTS, normalise, type Draft, type Entry, type Slot, type Source } from "@/lib/types";
import { VoiceAssistant } from "./VoiceAssistant";

// ---------- date helpers (always the phone's local time) ----------
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fromIso = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (s: string, n: number) => {
  const d = fromIso(s);
  d.setDate(d.getDate() + n);
  return iso(d);
};
const weekday = (s: string) => fromIso(s).toLocaleDateString(undefined, { weekday: "long" });
const longDate = (s: string) => fromIso(s).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
const addMonths = (s: string, n: number) => {
  const d = fromIso(s);
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d.getDate(), last));
  return iso(target);
};
/** Weeks run Monday to Sunday (the same as "this week" when you talk to the calendar). */
const mondayOf = (s: string) => addDays(s, -((fromIso(s).getDay() + 6) % 7));
const monthKey = (s: string) => s.slice(0, 7);
const dayMonth = (s: string) => fromIso(s).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const shortDate = (s: string) => fromIso(s).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

type View = "day" | "week" | "month";
const SLOT_ORDER: Record<Slot, number> = { morning: 0, afternoon: 1, evening: 2 };
const byTime = (a: Entry, b: Entry) =>
  SLOT_ORDER[a.slot] - SLOT_ORDER[b.slot] || (a.time ?? "99").localeCompare(b.time ?? "99");

const SLOT_LABEL: Record<Slot, string> = { morning: "Morning", afternoon: "Afternoon", evening: "Evening" };

// ---------- api ----------
class Unauthorised extends Error {}
async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (res.status === 401) throw new Unauthorised();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Something went wrong");
  return data as T;
}

// Shrink a photo before upload so it's fast and under size limits.
async function resizeImage(file: File, maxSide = 2400): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.88);
}

type ReviewDraft = Draft & { keep: boolean; duplicate: boolean };
type Sheet =
  | { kind: "edit"; entry: Entry }
  | { kind: "add"; slot: Slot }
  | { kind: "review"; drafts: ReviewDraft[]; source: Source }
  | null;

// Minimal typing for the browser speech API.
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};

export default function Home() {
  const [today, setToday] = useState(() => iso(new Date()));
  const [day, setDay] = useState(today);
  const [view, setView] = useState<View>("day");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [who, setWho] = useState<string>("");
  const [people, setPeople] = useState<string[]>([]);
  const [voiceAvailable, setVoiceAvailable] = useState(false);
  const [talk, setTalk] = useState(true);
  const [settings, setSettings] = useState(false);
  const [text, setText] = useState("");
  const [source, setSource] = useState<Source>("typed");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [listening, setListening] = useState(false);
  const [speechOk, setSpeechOk] = useState(false);
  const recRef = useRef<Recognition | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const touchX = useRef<number | null>(null);

  useEffect(() => {
    setWho(localStorage.getItem("paanda:who") ?? "");
    setTalk(localStorage.getItem("paanda:talk") !== "off");
    const v = localStorage.getItem("paanda:view");
    if (v === "week" || v === "month") setView(v);
    setSpeechOk(typeof window !== "undefined" && ("SpeechRecognition" in window || "webkitSpeechRecognition" in window));
  }, []);

  // ---------- keep up to date ----------
  const refresh = useCallback(async () => {
    try {
      const { entries } = await api<{ entries: Entry[] }>("/api/entries");
      setEntries(entries);
      setAuthed((was) => {
        if (!was) {
          api<{ people: string[]; voice: boolean }>("/api/config")
            .then((c) => {
              setPeople(c.people);
              setVoiceAvailable(c.voice);
            })
            .catch(() => undefined);
        }
        return true;
      });
    } catch (e) {
      if (e instanceof Unauthorised) setAuthed(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      // If the app was left open overnight, jump to the new "today".
      const now = iso(new Date());
      setToday((prev) => {
        if (prev !== now) setDay((d) => (d === prev ? now : d));
        return now;
      });
      refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), 30_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      clearInterval(timer);
    };
  }, [refresh]);

  const dayEntries = useMemo(() => entries.filter((e) => e.date === day), [entries, day]);
  const byDate = useMemo(() => {
    const m = new Map<string, Entry[]>();
    for (const e of entries) m.set(e.date, [...(m.get(e.date) ?? []), e]);
    for (const list of m.values()) list.sort(byTime);
    return m;
  }, [entries]);

  const showView = (v: View) => {
    setView(v);
    localStorage.setItem("paanda:view", v);
  };
  /** Back or forward by a day, a week or a month, whichever is showing. */
  const step = (n: number) =>
    setDay((d) => (view === "month" ? addMonths(d, n) : addDays(d, view === "week" ? 7 * n : n)));
  const openDay = (d: string) => {
    setDay(d);
    showView("day");
  };

  const handle = (e: unknown) => {
    if (e instanceof Unauthorised) setAuthed(false);
    else setError(e instanceof Error ? e.message : "Something went wrong");
  };

  // ---------- review drafts from Claude ----------
  const openReview = (drafts: Draft[], src: Source) => {
    if (drafts.length === 0) {
      setError(src === "photo" ? "I couldn't find any handwritten entries in that photo." : "I couldn't find a calendar entry in that.");
      return;
    }
    const existing = new Set(entries.map((e) => `${e.date}|${normalise(e.text)}`));
    setSheet({
      kind: "review",
      source: src,
      drafts: drafts.map((d) => {
        const duplicate = existing.has(`${d.date}|${normalise(d.text)}`);
        return { ...d, duplicate, keep: !duplicate };
      }),
    });
  };

  const submitText = async () => {
    const t = text.trim();
    if (!t) return;
    recRef.current?.stop();
    setBusy("Working that out…");
    setError(null);
    try {
      const { drafts } = await api<{ drafts: Draft[] }>("/api/parse", {
        method: "POST",
        body: JSON.stringify({ text: t, today, weekday: weekday(today), viewing: day }),
      });
      openReview(drafts, source);
    } catch (e) {
      handle(e);
    } finally {
      setBusy(null);
    }
  };

  const onPhoto = async (file: File | undefined) => {
    if (!file) return;
    setBusy("Reading the kitchen calendar… (this can take a minute)");
    setError(null);
    try {
      const image = await resizeImage(file);
      const { drafts } = await api<{ drafts: Draft[] }>("/api/scan", {
        method: "POST",
        body: JSON.stringify({ image, today, weekday: weekday(today), hint: text.trim() || undefined }),
      });
      openReview(drafts, "photo");
    } catch (e) {
      handle(e);
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const saveDrafts = async (drafts: ReviewDraft[], src: Source) => {
    const keep = drafts.filter((d) => d.keep && d.text.trim());
    if (keep.length === 0) return setSheet(null);
    setBusy("Saving…");
    try {
      const { entries: added } = await api<{ entries: Entry[] }>("/api/entries", {
        method: "POST",
        body: JSON.stringify({ entries: keep, source: src, who }),
      });
      setEntries((prev) => [...prev, ...added]);
      setSheet(null);
      setText("");
      setSource("typed");
      // Jump to the first new entry's day if it's a single-day addition.
      const days = new Set(added.map((a) => a.date));
      if (days.size === 1) setDay(added[0].date);
      refresh();
    } catch (e) {
      handle(e);
    } finally {
      setBusy(null);
    }
  };

  // ---------- voice ----------
  const toggleMic = () => {
    if (listening) {
      recRef.current?.stop();
      return;
    }
    const W = window as unknown as Record<string, new () => Recognition>;
    const Ctor = W.SpeechRecognition ?? W.webkitSpeechRecognition;
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = navigator.language || "en-GB";
    rec.interimResults = true;
    rec.continuous = false;
    const before = text ? text.trimEnd() + " " : "";
    rec.onresult = (e) => {
      let said = "";
      for (let i = 0; i < e.results.length; i++) said += e.results[i][0].transcript;
      setText(before + said);
      setSource("voice");
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  // ---------- render ----------
  if (authed === false) return <Login onDone={refresh} />;

  const isToday = day === today;
  const thisWeek = mondayOf(day) === mondayOf(today);
  const thisMonth = monthKey(day) === monthKey(today);

  return (
    <main
      className="app"
      onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touchX.current === null || sheet) return;
        const dx = e.changedTouches[0].clientX - touchX.current;
        if (Math.abs(dx) > 70) step(dx < 0 ? 1 : -1);
        touchX.current = null;
      }}
    >
      <header className="dayhead">
        <button className="arrow" aria-label={`Previous ${view}`} onClick={() => step(-1)}>‹</button>
        <button className={`viewbtn ${view === "week" ? "on" : ""}`} aria-pressed={view === "week"} onClick={() => showView(view === "week" ? "day" : "week")}>
          Week
        </button>
        <button className="daytitle" onClick={() => setDay(today)} title="Back to today">
          {view === "day" && (
            <>
              <span className="weekday">{weekday(day)}</span>
              <span className="date">{longDate(day)}</span>
              <span className={`todaytag ${isToday ? "" : "away"}`}>{isToday ? "Today" : "Tap for today"}</span>
            </>
          )}
          {view === "week" && (
            <>
              <span className="weekday range">{dayMonth(mondayOf(day))} – {dayMonth(addDays(mondayOf(day), 6))}</span>
              <span className="date">{fromIso(addDays(mondayOf(day), 6)).getFullYear()}</span>
              <span className={`todaytag ${thisWeek ? "" : "away"}`}>{thisWeek ? "This week" : "Tap for this week"}</span>
            </>
          )}
          {view === "month" && (
            <>
              <span className="weekday">{fromIso(day).toLocaleDateString(undefined, { month: "long" })}</span>
              <span className="date">{fromIso(day).getFullYear()}</span>
              <span className={`todaytag ${thisMonth ? "" : "away"}`}>{thisMonth ? "This month" : "Tap for this month"}</span>
            </>
          )}
        </button>
        <button className={`viewbtn ${view === "month" ? "on" : ""}`} aria-pressed={view === "month"} onClick={() => showView(view === "month" ? "day" : "month")}>
          Month
        </button>
        <button className="arrow" aria-label={`Next ${view}`} onClick={() => step(1)}>›</button>
        <button className="gear" aria-label="Settings" onClick={() => setSettings(true)}>⚙︎</button>
      </header>

      {view === "week" && <WeekView start={mondayOf(day)} today={today} byDate={byDate} onOpen={openDay} />}
      {view === "month" && <MonthView anchor={day} today={today} byDate={byDate} onOpen={openDay} />}

      {view === "day" && <section className="slots">
        {SLOTS.map((slot) => {
          const items = dayEntries.filter((e) => e.slot === slot);
          return (
            <div key={slot} className={`slot ${slot}`}>
              <div className="slothead">
                <h2>{SLOT_LABEL[slot]}</h2>
                <button className="plus" aria-label={`Add to ${slot}`} onClick={() => setSheet({ kind: "add", slot })}>+</button>
              </div>
              {items.length === 0 ? (
                <p className="empty">Nothing yet</p>
              ) : (
                <ul>
                  {items.map((e) => (
                    <li key={e.id} onClick={() => setSheet({ kind: "edit", entry: e })}>
                      {e.time && <span className="time">{e.time}</span>}
                      <span className="text">{e.text}</span>
                      {e.source === "photo" && <span className="badge" title="From the kitchen calendar">📷</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </section>}

      {error && (
        <div className="toast" onClick={() => setError(null)}>
          {error}
        </div>
      )}

      <footer className="composer">
        <textarea
          rows={1}
          value={text}
          placeholder={listening ? "Listening…" : "Add… “Dentist Tue 3pm”"}
          onChange={(e) => {
            setText(e.target.value);
            if (!e.target.value) setSource("typed");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submitText();
            }
          }}
        />
        {speechOk && (
          <button className={`round ${listening ? "live" : ""}`} aria-label="Speak an entry" onClick={toggleMic}>
            🎤
          </button>
        )}
        <button className="round" aria-label="Photo of the kitchen calendar" onClick={() => fileRef.current?.click()}>
          📷
        </button>
        {text.trim() && (
          <button className="round send" aria-label="Add" onClick={submitText}>
            ↑
          </button>
        )}
        <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => onPhoto(e.target.files?.[0])} />
      </footer>

      {busy && (
        <div className="busy">
          <div className="spinner" />
          <p>{busy}</p>
        </div>
      )}

      {sheet && (
        <div className="backdrop" onClick={() => setSheet(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            {sheet.kind === "review" && (
              <Review
                drafts={sheet.drafts}
                source={sheet.source}
                onCancel={() => setSheet(null)}
                onSave={(d) => saveDrafts(d, sheet.source)}
              />
            )}
            {sheet.kind === "add" && (
              <QuickAdd
                slot={sheet.slot}
                day={day}
                onCancel={() => setSheet(null)}
                onSave={(t) => saveDrafts([{ date: day, slot: sheet.slot, text: t, time: null, keep: true, duplicate: false }], "typed")}
              />
            )}
            {sheet.kind === "edit" && (
              <EditEntry
                entry={sheet.entry}
                onCancel={() => setSheet(null)}
                onSaved={(updated) => {
                  setEntries((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
                  setSheet(null);
                }}
                onDeleted={(id) => {
                  setEntries((prev) => prev.filter((e) => e.id !== id));
                  setSheet(null);
                }}
                onError={handle}
              />
            )}
          </div>
        </div>
      )}

      {authed && !who && <WhoAreYou people={people} onPick={(n) => { localStorage.setItem("paanda:who", n); setWho(n); }} />}

      {authed && who && voiceAvailable && talk && !busy && (
        <VoiceAssistant who={who} people={people} onChanged={refresh} />
      )}

      {settings && (
        <div className="backdrop" onClick={() => setSettings(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <h3>Settings</h3>
            {voiceAvailable && (
              <label className="switch-row">
                <span>
                  Talk to the calendar
                  <span className="muted small"> Listens while the app is open. Nothing is recorded.</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={talk}
                  onChange={(e) => {
                    setTalk(e.target.checked);
                    localStorage.setItem("paanda:talk", e.target.checked ? "on" : "off");
                  }}
                />
              </label>
            )}
            <p className="muted small">This phone belongs to {who && who !== "–" ? who : "nobody yet"}.</p>
            <div className="actions">
              <button className="secondary" onClick={() => { localStorage.removeItem("paanda:who"); setWho(""); setSettings(false); }}>Change name</button>
              <button onClick={() => setSettings(false)}>Done</button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

// ---------- sub-components ----------

function WeekView({ start, today, byDate, onOpen }: { start: string; today: string; byDate: Map<string, Entry[]>; onOpen: (d: string) => void }) {
  return (
    <section className="week">
      {Array.from({ length: 7 }, (_, i) => addDays(start, i)).map((d) => {
        const items = byDate.get(d) ?? [];
        return (
          <button key={d} className={`weekday-row ${d === today ? "today" : ""}`} onClick={() => onOpen(d)}>
            <span className="wd">
              <span>{fromIso(d).toLocaleDateString(undefined, { weekday: "short" })}</span>
              <b>{fromIso(d).getDate()}</b>
            </span>
            {items.length ? (
              <ul>
                {items.map((e) => (
                  <li key={e.id}>
                    <i className={`pip ${e.slot}`} aria-label={SLOT_LABEL[e.slot]} />
                    {e.time && <span className="time">{e.time}</span>}
                    <span className="text">{e.text}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="empty">—</span>
            )}
          </button>
        );
      })}
    </section>
  );
}

function MonthView({ anchor, today, byDate, onOpen }: { anchor: string; today: string; byDate: Map<string, Entry[]>; onOpen: (d: string) => void }) {
  const first = `${monthKey(anchor)}-01`;
  const start = mondayOf(first);
  const last = addDays(addMonths(first, 1), -1);
  const weeks = Math.ceil((Math.round((fromIso(last).getTime() - fromIso(start).getTime()) / 86_400_000) + 1) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i));
  const heads = days.slice(0, 7).map((d) => fromIso(d).toLocaleDateString(undefined, { weekday: "narrow" }));
  return (
    <section className="month">
      <div className="month-grid heads">
        {heads.map((h, i) => (
          <span key={i}>{h}</span>
        ))}
      </div>
      <div className="month-grid">
        {days.map((d) => {
          const items = byDate.get(d) ?? [];
          const out = monthKey(d) !== monthKey(anchor);
          return (
            <button
              key={d}
              className={`mday ${out ? "out" : ""} ${d === today ? "today" : ""}`}
              onClick={() => onOpen(d)}
              aria-label={`${longDate(d)}: ${items.length ? items.map((e) => e.text).join(", ") : "nothing on"}`}
            >
              <span className="num">{fromIso(d).getDate()}</span>
              {items.slice(0, 3).map((e) => (
                <span key={e.id} className={`chip ${e.slot}`}>{e.text}</span>
              ))}
              {items.length > 3 && <span className="more">+{items.length - 3}</span>}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  return (
    <main className="login">
      <h1>Paanda</h1>
      <p>Our family calendar</p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api("/api/login", { method: "POST", body: JSON.stringify({ passcode: code }) });
            onDone();
          } catch (e) {
            setErr(e instanceof Error ? e.message : "Wrong passcode");
          }
        }}
      >
        <input type="password" inputMode="text" autoFocus placeholder="Passcode" value={code} onChange={(e) => setCode(e.target.value)} />
        <button type="submit">Open</button>
        {err && <p className="err">{err}</p>}
      </form>
    </main>
  );
}

function WhoAreYou({ people, onPick }: { people: string[]; onPick: (name: string) => void }) {
  const [name, setName] = useState("");
  if (people.length === 2) {
    return (
      <div className="backdrop">
        <div className="sheet">
          <h3>Whose phone is this?</h3>
          <p className="muted">So the calendar knows who “me” is.</p>
          <div className="actions" style={{ justifyContent: "stretch" }}>
            {people.map((p) => (
              <button key={p} style={{ flex: 1 }} onClick={() => onPick(p)}>{p}</button>
            ))}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="backdrop">
      <div className="sheet">
        <h3>Who's using this phone?</h3>
        <p className="muted">Just so you can tell who added what.</p>
        <input autoFocus placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} />
        <div className="actions">
          <button className="secondary" onClick={() => onPick("–")}>Skip</button>
          <button disabled={!name.trim()} onClick={() => onPick(name.trim())}>Save</button>
        </div>
      </div>
    </div>
  );
}

function Review({
  drafts: initial,
  source,
  onSave,
  onCancel,
}: {
  drafts: ReviewDraft[];
  source: Source;
  onSave: (d: ReviewDraft[]) => void;
  onCancel: () => void;
}) {
  const [drafts, setDrafts] = useState(initial);
  const update = (i: number, patch: Partial<ReviewDraft>) => setDrafts((ds) => ds.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const count = drafts.filter((d) => d.keep).length;
  return (
    <>
      <h3>{source === "photo" ? `Found ${drafts.length} on the kitchen calendar` : "Add this?"}</h3>
      {source === "photo" && <p className="muted">Untick anything that's wrong. Ones already in the app are unticked.</p>}
      <ul className="drafts">
        {drafts.map((d, i) => (
          <li key={i} className={d.keep ? "" : "off"}>
            <input type="checkbox" checked={d.keep} onChange={(e) => update(i, { keep: e.target.checked })} />
            <div className="draftbody">
              <input className="drafttext" value={d.text} onChange={(e) => update(i, { text: e.target.value })} />
              <div className="draftmeta">
                <input type="date" value={d.date} onChange={(e) => e.target.value && update(i, { date: e.target.value })} />
                <select value={d.slot} onChange={(e) => update(i, { slot: e.target.value as Slot })}>
                  {SLOTS.map((s) => (
                    <option key={s} value={s}>{SLOT_LABEL[s]}</option>
                  ))}
                </select>
                {d.time && <span className="time">{d.time}</span>}
              </div>
              <div className="flags">
                <span className="muted">{shortDate(d.date)}</span>
                {d.unsure && <span className="flag">check this</span>}
                {d.duplicate && <span className="flag dup">already added</span>}
              </div>
            </div>
          </li>
        ))}
      </ul>
      <div className="actions">
        <button className="secondary" onClick={onCancel}>Cancel</button>
        <button disabled={count === 0} onClick={() => onSave(drafts)}>Add {count}</button>
      </div>
    </>
  );
}

function QuickAdd({ slot, day, onSave, onCancel }: { slot: Slot; day: string; onSave: (t: string) => void; onCancel: () => void }) {
  const [t, setT] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (t.trim()) onSave(t.trim());
      }}
    >
      <h3>{SLOT_LABEL[slot]}, {shortDate(day)}</h3>
      <input autoFocus placeholder="What's on?" value={t} onChange={(e) => setT(e.target.value)} />
      <div className="actions">
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        <button type="submit" disabled={!t.trim()}>Add</button>
      </div>
    </form>
  );
}

function EditEntry({
  entry,
  onSaved,
  onDeleted,
  onCancel,
  onError,
}: {
  entry: Entry;
  onSaved: (e: Entry) => void;
  onDeleted: (id: string) => void;
  onCancel: () => void;
  onError: (e: unknown) => void;
}) {
  const [text, setText] = useState(entry.text);
  const [date, setDate] = useState(entry.date);
  const [slot, setSlot] = useState<Slot>(entry.slot);
  const [time, setTime] = useState(entry.time ?? "");
  const save = async () => {
    try {
      const { entry: updated } = await api<{ entry: Entry }>(`/api/entries/${entry.id}`, {
        method: "PATCH",
        body: JSON.stringify({ text, date, slot, time: time || null }),
      });
      onSaved(updated);
    } catch (e) {
      onError(e);
    }
  };
  const remove = async () => {
    if (!confirm("Delete this entry?")) return;
    try {
      await api(`/api/entries/${entry.id}`, { method: "DELETE" });
      onDeleted(entry.id);
    } catch (e) {
      onError(e);
    }
  };
  const added = new Date(entry.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return (
    <>
      <h3>Edit</h3>
      <input value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row">
        <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
      </div>
      <div className="segmented">
        {SLOTS.map((s) => (
          <button key={s} className={s === slot ? "on" : ""} onClick={() => setSlot(s)}>
            {SLOT_LABEL[s]}
          </button>
        ))}
      </div>
      <p className="muted small">
        Added {added}
        {entry.who && entry.who !== "–" ? ` by ${entry.who}` : ""}
        {entry.source === "photo" ? " from the kitchen calendar" : entry.source === "voice" ? " by voice" : ""}
      </p>
      <div className="actions">
        <button className="danger" onClick={remove}>Delete</button>
        <span style={{ flex: 1 }} />
        <button className="secondary" onClick={onCancel}>Cancel</button>
        <button onClick={save} disabled={!text.trim()}>Save</button>
      </div>
    </>
  );
}

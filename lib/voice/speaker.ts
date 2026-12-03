"use client";

import type { Spoken } from "./filters";

/**
 * Speaks the assistant's replies sentence by sentence (ElevenLabs Flash via /api/speak).
 * Each sentence's audio is fetched as soon as it arrives, so later ones are ready in time.
 *   hold()    pause mid-word when someone starts talking
 *   resume()  carry on after noise or a "yeah"
 *   stopAll() drop everything when a real request arrives
 */
export class Speaker {
  private audio: HTMLAudioElement | null = null;
  private queue: { text: string; url: Promise<string | null> }[] = [];
  private current: Spoken | null = null;
  private playing = false;
  private held = false;
  private generation = 0;
  private log: Spoken[] = [];
  onIdle?: () => void;

  private el(): HTMLAudioElement {
    if (!this.audio) {
      this.audio = new Audio();
      this.audio.preload = "auto";
    }
    return this.audio;
  }

  /** iOS only lets audio play after a tap: call this from any tap to unlock the element. */
  unlock() {
    const a = this.el();
    if (this.playing) return;
    a.src = silentWav();
    a.play().then(() => a.pause()).catch(() => undefined);
  }

  say(text: string) {
    const gen = this.generation;
    const url = fetch(`/api/speak?t=${encodeURIComponent(text)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b && gen === this.generation ? URL.createObjectURL(b) : null))
      .catch(() => null);
    this.queue.push({ text, url });
    if (!this.playing) void this.next();
  }

  private async next(): Promise<void> {
    const item = this.queue.shift();
    if (!item) {
      this.playing = false;
      this.onIdle?.();
      return;
    }
    this.playing = true;
    const gen = this.generation;
    const entry: Spoken = { text: item.text };
    this.current = entry;
    this.remember(entry);
    const url = await item.url;
    if (gen !== this.generation) return;
    if (!url) {
      entry.endedAt = Date.now();
      return this.next();
    }
    const a = this.el();
    a.src = url;
    const finish = () => {
      a.onended = a.onerror = null;
      URL.revokeObjectURL(url);
      entry.endedAt = Date.now();
      if (gen === this.generation) void this.next();
    };
    a.onended = finish;
    a.onerror = finish;
    if (this.held) return; // resume() will start it
    await a.play().catch(finish);
  }

  hold() {
    if (!this.playing || this.held) return;
    this.held = true;
    this.audio?.pause();
  }

  resume() {
    if (!this.held) return;
    this.held = false;
    if (this.playing && this.audio?.src) this.audio.play().catch(() => undefined);
  }

  stopAll() {
    this.generation++;
    this.queue = [];
    this.held = false;
    this.playing = false;
    if (this.audio) {
      this.audio.onended = this.audio.onerror = null;
      this.audio.pause();
    }
    if (this.current && this.current.endedAt === undefined) this.current.endedAt = Date.now();
    this.current = null;
  }

  get busy() {
    return this.playing;
  }

  /** What was said recently (for spotting our own voice coming back through the mic). */
  get spoken(): Spoken[] {
    return this.log;
  }

  private remember(s: Spoken) {
    this.log.push(s);
    if (this.log.length > 12) this.log.shift();
  }
}

/** A 50 ms silent WAV, used to unlock audio on iOS. */
function silentWav(): string {
  const n = 800, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * 2, true);
  let bin = "";
  new Uint8Array(buf).forEach((b) => (bin += String.fromCharCode(b)));
  return `data:audio/wav;base64,${btoa(bin)}`;
}

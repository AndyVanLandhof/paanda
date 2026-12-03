"use client";

import { realWords } from "./voice/filters";

/**
 * Hands-free listening with ElevenLabs Scribe v2 Realtime.
 * Mic → AudioWorklet (16 kHz Int16, 100 ms chunks) → WebSocket → partial / committed transcripts.
 * No audio is stored anywhere; transcripts only go to the callbacks.
 */

export type ListenState = "off" | "starting" | "ready" | "hearing" | "unavailable" | "error";

export interface HandsFreeOptions {
  keyterms: string[];
  /** 3+ real words heard (not echo): hold the assistant's voice */
  onSpeechStart: () => void;
  /** a finished sentence */
  onUtterance: (text: string) => void;
  /** speech started but no sentence arrived within 5 s */
  onFalseStart: () => void;
  onState: (s: ListenState) => void;
  /** is this the assistant's own voice coming back through the speaker? */
  isEcho: (text: string) => boolean;
}

const SAMPLE_RATE = 16000;
const CHUNK = 1600; // 100 ms at 16 kHz
const FALSE_START_MS = 5000;
const HEARING_IDLE_MS = 1800;

// Resamples to 16 kHz (linear) and posts 100 ms Int16 chunks.
const WORKLET = `
class PaandaTap extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / ${SAMPLE_RATE}; this.pos = 0; this.buf = new Int16Array(${CHUNK}); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (; this.pos < ch.length; this.pos += this.ratio) {
      const i = Math.floor(this.pos), f = this.pos - i;
      const a = ch[i], b = i + 1 < ch.length ? ch[i + 1] : a;
      let s = a + (b - a) * f;
      s = s < -1 ? -1 : s > 1 ? 1 : s;
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === ${CHUNK}) { this.port.postMessage(this.buf.buffer, [this.buf.buffer]); this.buf = new Int16Array(${CHUNK}); this.n = 0; }
    }
    this.pos -= ch.length;
    return true;
  }
}
registerProcessor("paanda-tap", PaandaTap);
`;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function createHandsFree(opts: HandsFreeOptions) {
  let enabled = false;
  let ws: WebSocket | null = null;
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  let node: AudioWorkletNode | null = null;
  let attempts = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let falseStartTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let speechStarted = false;
  let state: ListenState = "off";
  let generation = 0;

  const setState = (s: ListenState) => {
    if (s !== state) {
      state = s;
      opts.onState(s);
    }
  };

  const resumeOnTap = () => {
    const resume = () => ctx?.state === "suspended" && ctx.resume();
    window.addEventListener("pointerdown", resume, { once: true });
    window.addEventListener("touchend", resume, { once: true });
  };

  async function openAudio(): Promise<void> {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    try {
      ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
      ctx.createMediaStreamSource(stream); // some browsers refuse a mic at a different rate
    } catch {
      await ctx?.close().catch(() => undefined);
      ctx = new AudioContext(); // the worklet resamples instead
    }
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const source = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, "paanda-tap", { numberOfInputs: 1, numberOfOutputs: 1 });
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(node).connect(mute).connect(ctx.destination); // keeps the graph running, silently
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
      if (ws?.readyState !== WebSocket.OPEN) return;
      ws.send(
        JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: toBase64(e.data), commit: false, sample_rate: SAMPLE_RATE }),
      );
    };
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => undefined);
      if (ctx.state === "suspended") resumeOnTap(); // Safari: needs a tap
    }
  }

  function clearSpeechTimers() {
    if (falseStartTimer) clearTimeout(falseStartTimer);
    if (idleTimer) clearTimeout(idleTimer);
    falseStartTimer = idleTimer = null;
  }

  function onMessage(raw: string) {
    let msg: { message_type?: string; text?: string; error?: string };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    switch (msg.message_type) {
      case "session_started":
        attempts = 0;
        setState("ready");
        return;
      case "partial_transcript": {
        const text = msg.text ?? "";
        const n = realWords(text).length;
        if (n === 0 || opts.isEcho(text)) return;
        setState("hearing");
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => !speechStarted && setState("ready"), HEARING_IDLE_MS);
        if (n >= 3 && !speechStarted) {
          speechStarted = true;
          opts.onSpeechStart();
          falseStartTimer = setTimeout(() => {
            speechStarted = false;
            setState("ready");
            opts.onFalseStart();
          }, FALSE_START_MS);
        }
        return;
      }
      case "committed_transcript": {
        const text = (msg.text ?? "").trim();
        clearSpeechTimers();
        const wasStarted = speechStarted;
        speechStarted = false;
        setState("ready");
        if (text) opts.onUtterance(text);
        else if (wasStarted) opts.onFalseStart();
        return;
      }
      default:
        if (msg.message_type && /error|exceeded|limit|throttled|unaccepted|overflow|exhausted/.test(msg.message_type)) {
          console.warn("[handsFree]", msg.message_type, msg.error);
        }
    }
  }

  async function connect() {
    const gen = ++generation;
    setState("starting");
    try {
      const res = await fetch("/api/listen", { method: "POST", cache: "no-store" });
      const data = (await res.json()) as { available?: boolean; token?: string; url?: string };
      if (gen !== generation) return;
      if (data.available === false) {
        setState("unavailable");
        return;
      }
      if (!res.ok || !data.token || !data.url) throw new Error(`listen ${res.status}`);
      if (!ctx) await openAudio();
      if (gen !== generation) return;

      const q = new URLSearchParams({
        token: data.token,
        model_id: "scribe_v2_realtime",
        audio_format: "pcm_16000",
        commit_strategy: "vad",
        vad_silence_threshold_secs: "0.9",
        language_code: "en",
        filter_background_audio: "true",
      });
      for (const k of opts.keyterms) q.append("keyterms", k);
      const sock = new WebSocket(`${data.url}?${q}`);
      ws = sock;
      sock.onmessage = (e) => typeof e.data === "string" && onMessage(e.data);
      sock.onclose = () => {
        if (ws === sock) ws = null;
        clearSpeechTimers();
        speechStarted = false;
        if (enabled && gen === generation && document.visibilityState === "visible") scheduleReconnect();
      };
    } catch (err) {
      if (gen !== generation) return;
      console.warn("[handsFree] connect failed", err);
      if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError")) {
        setState("error"); // microphone refused: don't keep asking
        return;
      }
      scheduleReconnect();
    }
  }

  function scheduleReconnect() {
    if (retryTimer) return;
    setState("starting");
    const delay = Math.min(30_000, 1000 * 2 ** attempts) + Math.random() * 500;
    attempts++;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (enabled && document.visibilityState === "visible") connect();
    }, delay);
  }

  /** Close the socket and release the microphone. */
  function teardown() {
    generation++;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    clearSpeechTimers();
    speechStarted = false;
    ws?.close();
    ws = null;
    node?.port.close();
    node = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    ctx?.close().catch(() => undefined);
    ctx = null;
  }

  const onVisibility = () => {
    if (!enabled) return;
    if (document.visibilityState === "visible") {
      attempts = 0;
      connect();
    } else {
      teardown();
      setState("off");
    }
  };

  return {
    start() {
      if (enabled) return;
      enabled = true;
      document.addEventListener("visibilitychange", onVisibility);
      if (document.visibilityState === "visible") connect();
    },
    stop() {
      enabled = false;
      document.removeEventListener("visibilitychange", onVisibility);
      teardown();
      setState("off");
    },
    get state() {
      return state;
    },
  };
}

export type HandsFree = ReturnType<typeof createHandsFree>;

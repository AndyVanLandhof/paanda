import { Redis } from "@upstash/redis";
import { promises as fs } from "fs";
import path from "path";
import type { Change, Entry } from "./types";

const KEY = "paanda:entries";

// Vercel's Upstash integration names these KV_REST_API_*, with the custom prefix if one was set (STORAGE_*).
const env = process.env;
const url = env.KV_REST_API_URL || env.STORAGE_KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
const token = env.KV_REST_API_TOKEN || env.STORAGE_KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
const redis = url && token ? new Redis({ url, token }) : null;

// Local development fallback: a JSON file.
const FILE = process.env.PAANDA_DATA_FILE || path.join(process.cwd(), ".data", "entries.json");

async function readFile(): Promise<Record<string, Entry>> {
  try {
    return JSON.parse(await fs.readFile(/*turbopackIgnore: true*/ FILE, "utf8"));
  } catch {
    return {};
  }
}

async function writeFile(all: Record<string, Entry>) {
  await fs.mkdir(/*turbopackIgnore: true*/ path.dirname(FILE), { recursive: true });
  await fs.writeFile(/*turbopackIgnore: true*/ FILE, JSON.stringify(all, null, 2));
}

export async function listEntries(from?: string, to?: string): Promise<Entry[]> {
  let all: Entry[];
  if (redis) {
    const map = (await redis.hgetall<Record<string, Entry>>(KEY)) ?? {};
    all = Object.values(map);
  } else {
    all = Object.values(await readFile());
  }
  return all
    .filter((e) => (!from || e.date >= from) && (!to || e.date <= to))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "99").localeCompare(b.time ?? "99") || a.createdAt.localeCompare(b.createdAt));
}

export async function getEntry(id: string): Promise<Entry | null> {
  if (redis) return (await redis.hget<Entry>(KEY, id)) ?? null;
  return (await readFile())[id] ?? null;
}

export async function saveEntries(entries: Entry[]) {
  if (entries.length === 0) return;
  if (redis) {
    await redis.hset(KEY, Object.fromEntries(entries.map((e) => [e.id, e])));
  } else {
    const all = await readFile();
    for (const e of entries) all[e.id] = e;
    await writeFile(all);
  }
}

export async function deleteEntry(id: string) {
  if (redis) {
    await redis.hdel(KEY, id);
  } else {
    const all = await readFile();
    delete all[id];
    await writeFile(all);
  }
}

// ---------- change log (for undo) ----------
const LOG = "paanda:changes";
type Mem = { changes: Change[]; kv: Map<string, { v: unknown; exp: number }> };
const mem: Mem = ((globalThis as unknown as { __paanda?: Mem }).__paanda ??= { changes: [], kv: new Map() });

export async function logChange(c: Change) {
  if (redis) {
    await redis.lpush(LOG, c);
    await redis.ltrim(LOG, 0, 199);
  } else {
    mem.changes.unshift(c);
    mem.changes.length = Math.min(mem.changes.length, 200);
  }
}

export async function recentChanges(n = 50): Promise<Change[]> {
  if (redis) return (await redis.lrange<Change>(LOG, 0, n - 1)) ?? [];
  return mem.changes.slice(0, n);
}

export async function markUndone(id: string) {
  if (redis) {
    const list = (await redis.lrange<Change>(LOG, 0, 199)) ?? [];
    const i = list.findIndex((c) => c.id === id);
    if (i >= 0) await redis.lset(LOG, i, { ...list[i], undone: true });
  } else {
    const c = mem.changes.find((c) => c.id === id);
    if (c) c.undone = true;
  }
}

// ---------- short-lived values (drafts, rate limits) ----------
export async function kvSet(key: string, value: unknown, ttlSec: number) {
  if (redis) await redis.set(`paanda:${key}`, value, { ex: ttlSec });
  else mem.kv.set(key, { v: value, exp: Date.now() + ttlSec * 1000 });
}

export async function kvGet<T>(key: string): Promise<T | null> {
  if (redis) return (await redis.get<T>(`paanda:${key}`)) ?? null;
  const hit = mem.kv.get(key);
  if (!hit || hit.exp < Date.now()) return null;
  return hit.v as T;
}

export async function kvDel(key: string) {
  if (redis) await redis.del(`paanda:${key}`);
  else mem.kv.delete(key);
}

/** Fixed-window counter. Returns true if this hit is within the limit. */
export async function rateLimit(key: string, limit: number, windowSec: number): Promise<boolean> {
  const k = `rl:${key}:${Math.floor(Date.now() / 1000 / windowSec)}`;
  if (redis) {
    const n = await redis.incr(`paanda:${k}`);
    if (n === 1) await redis.expire(`paanda:${k}`, windowSec);
    return n <= limit;
  }
  const cur = (await kvGet<number>(k)) ?? 0;
  await kvSet(k, cur + 1, windowSec);
  return cur + 1 <= limit;
}

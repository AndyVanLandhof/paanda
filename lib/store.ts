import { Redis } from "@upstash/redis";
import { promises as fs } from "fs";
import path from "path";
import type { Entry } from "./types";

const KEY = "paanda:entries";

const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const redis = url && token ? new Redis({ url, token }) : null;

// Local development fallback: a JSON file.
const FILE = path.join(process.cwd(), ".data", "entries.json");

async function readFile(): Promise<Record<string, Entry>> {
  try {
    return JSON.parse(await fs.readFile(FILE, "utf8"));
  } catch {
    return {};
  }
}

async function writeFile(all: Record<string, Entry>) {
  await fs.mkdir(path.dirname(FILE), { recursive: true });
  await fs.writeFile(FILE, JSON.stringify(all, null, 2));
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

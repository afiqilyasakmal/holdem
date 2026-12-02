// Room storage: Upstash Redis over its REST API (zero npm deps) or in-memory fallback for local dev.
// Env vars (any of these pairs, set automatically by the Vercel ⇄ Upstash integration):
//   KV_REST_API_URL + KV_REST_API_TOKEN
//   UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
import { ROOM } from '../gameplay/config.js';

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

export const storeKind = URL_ && TOKEN ? 'redis' : 'memory';

const key = (code) => `holdem:room:${code}`;
const lockKey = (code) => `holdem:lock:${code}`;
const LOCK_MS = 4000;
const RELEASE_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

// ------------------------------------------------------------------ redis
async function redis(cmd) {
  const res = await fetch(URL_, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const data = await res.json();
  if (data.error) throw new Error('Redis: ' + data.error);
  return data.result;
}

const redisStore = {
  async get(code) {
    const raw = await redis(['GET', key(code)]);
    return raw ? JSON.parse(raw) : null;
  },
  async set(code, room) {
    await redis(['SET', key(code), JSON.stringify(room), 'EX', String(ROOM.ttlSeconds)]);
  },
  async createIfAbsent(code, room) {
    const r = await redis(['SET', key(code), JSON.stringify(room), 'NX', 'EX', String(ROOM.ttlSeconds)]);
    return r === 'OK';
  },
  async del(code) {
    await redis(['DEL', key(code)]);
  },
  async lock(code) {
    const tok = Math.random().toString(36).slice(2);
    for (let i = 0; i < 40; i++) {
      const ok = await redis(['SET', lockKey(code), tok, 'NX', 'PX', String(LOCK_MS)]);
      if (ok === 'OK') return tok;
      await new Promise((r) => setTimeout(r, 50 + Math.random() * 50));
    }
    throw new Error('Server sibuk, coba lagi');
  },
  async unlock(code, tok) {
    await redis(['EVAL', RELEASE_LUA, '1', lockKey(code), tok]);
  },
};

// ------------------------------------------------------------------ memory (dev only)
const mem = globalThis.__holdemMem || (globalThis.__holdemMem = { rooms: new Map(), locks: new Map() });
const clone = (x) => JSON.parse(JSON.stringify(x));
const memoryStore = {
  async get(code) {
    const e = mem.rooms.get(code);
    if (!e || e.exp < Date.now()) return null;
    return clone(e.room);
  },
  async set(code, room) {
    mem.rooms.set(code, { room: clone(room), exp: Date.now() + ROOM.ttlSeconds * 1000 });
  },
  async createIfAbsent(code, room) {
    if (await this.get(code)) return false;
    await this.set(code, room);
    return true;
  },
  async del(code) {
    mem.rooms.delete(code);
  },
  async lock(code) {
    // promise-chain mutex per room
    const prev = mem.locks.get(code) || Promise.resolve();
    let release;
    const next = new Promise((r) => (release = r));
    mem.locks.set(code, prev.then(() => next));
    await prev;
    return release;
  },
  async unlock(_code, release) {
    release();
  },
};

export const store = storeKind === 'redis' ? redisStore : memoryStore;

/** Run `fn(room)` under the room lock; persists the room if fn returns truthy `save`. */
export async function withRoom(code, fn) {
  const tok = await store.lock(code);
  try {
    const room = await store.get(code);
    const out = await fn(room);
    if (room && out?.save) {
      room.v += 1;
      if (out.deleteRoom) await store.del(code);
      else await store.set(code, room);
    }
    return out;
  } finally {
    await store.unlock(code, tok);
  }
}

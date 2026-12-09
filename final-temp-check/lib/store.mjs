// Storage adapter: Firebase Realtime Database (REST) when configured, otherwise a local
// JSON file (local dev) or /tmp + in-memory (serverless fallback).
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'tempcheck';

export function firebaseConfigured() {
  return Boolean(process.env.FIREBASE_DATABASE_URL && process.env.FIREBASE_DATABASE_URL.trim());
}

export function localStorePath() {
  if (process.env.TEMP_CHECK_STORE_PATH) return process.env.TEMP_CHECK_STORE_PATH;
  if (process.env.VERCEL) return '/tmp/temp-check-store.json';
  return path.join(/*turbopackIgnore: true*/ process.cwd(), 'local-data', 'store.json');
}

// ---------- local ----------
let mem = null;
let writeChain = Promise.resolve();

function emptyState() { return { votes: {}, takes: [] }; }

function loadLocal() {
  if (mem) return mem;
  try { mem = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ localStorePath(), 'utf8')); }
  catch { mem = emptyState(); }
  mem.votes ||= {}; mem.takes ||= [];
  return mem;
}

function persistLocal() {
  const file = localStorePath();
  const snapshot = JSON.stringify(mem);
  writeChain = writeChain.then(() => {
    try {
      fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(/*turbopackIgnore: true*/ tmp, snapshot);
      fs.renameSync(/*turbopackIgnore: true*/ tmp, file);
    } catch (e) {
      // read-only FS: keep in memory only
      console.warn('[store] local persist failed, memory only:', e.message);
    }
  });
  return writeChain;
}

const local = {
  async getState() { return structuredClone(loadLocal()); },
  async addVote(takeId, vote, guess) {
    const s = loadLocal();
    const v = (s.votes[takeId] ||= { agree: 0, disagree: 0, guessSum: 0, guessN: 0 });
    v[vote] += 1;
    if (Number.isFinite(guess)) { v.guessSum += guess; v.guessN += 1; }
    await persistLocal();
    return { ...v };
  },
  async addTake(take) {
    const s = loadLocal();
    s.takes.push(take);
    await persistLocal();
    return take;
  },
  async getDaily(day) { return loadLocal().daily?.[day] || null; },
  async putDaily(day, ids) { const s = loadLocal(); (s.daily ||= {})[day] = ids; await persistLocal(); return ids; },
  _reset() { mem = emptyState(); return persistLocal(); }
};

// ---------- firebase (Realtime Database REST) ----------
function fbUrl(p) {
  const base = process.env.FIREBASE_DATABASE_URL.replace(/\/+$/, '');
  const auth = process.env.FIREBASE_DATABASE_SECRET ? `?auth=${encodeURIComponent(process.env.FIREBASE_DATABASE_SECRET)}` : '';
  return `${base}/${ROOT}/${p}.json${auth}`;
}

async function fb(p, init = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(fbUrl(p), { ...init, headers: { 'content-type': 'application/json' }, signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`Firebase ${res.status}`);
    return await res.json();
  } finally { clearTimeout(t); }
}

const inc = (n = 1) => ({ '.sv': { increment: n } });

const firebase = {
  async getState() {
    const [votes, takes] = await Promise.all([fb('votes'), fb('takes')]);
    return { votes: votes || {}, takes: Object.values(takes || {}).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)) };
  },
  async addVote(takeId, vote, guess) {
    const patch = { [vote]: inc(1) };
    if (Number.isFinite(guess)) { patch.guessSum = inc(guess); patch.guessN = inc(1); }
    await fb(`votes/${takeId}`, { method: 'PATCH', body: JSON.stringify(patch) });
    const v = (await fb(`votes/${takeId}`)) || {};
    return { agree: v.agree || 0, disagree: v.disagree || 0, guessSum: v.guessSum || 0, guessN: v.guessN || 0 };
  },
  async addTake(take) {
    await fb(`takes/${take.id}`, { method: 'PUT', body: JSON.stringify(take) });
    return take;
  },
  async getDaily(day) { const v = await fb(`daily/${day}`); return Array.isArray(v) ? v : null; },
  async putDaily(day, ids) { await fb(`daily/${day}`, { method: 'PUT', body: JSON.stringify(ids) }); return ids; }
};

let lastFirebaseError = null;

async function withFallback(fn) {
  if (!firebaseConfigured()) return fn(local);
  try { const r = await fn(firebase); lastFirebaseError = null; return r; }
  catch (e) {
    lastFirebaseError = e.message;
    console.warn('[store] Firebase failed, using local fallback:', e.message);
    return fn(local);
  }
}

export const store = {
  getState: () => withFallback((s) => s.getState()),
  addVote: (id, vote, guess) => withFallback((s) => s.addVote(id, vote, guess)),
  addTake: (take) => withFallback((s) => s.addTake(take)),
  getDaily: (day) => withFallback((s) => s.getDaily(day)),
  putDaily: (day, ids) => withFallback((s) => s.putDaily(day, ids)),
  resetLocal: () => local._reset()
};

export function storageStatus() {
  if (!firebaseConfigured()) return { mode: 'fallback', backend: process.env.VERCEL ? 'serverless /tmp + memory (resets on cold start)' : 'local JSON file', path: process.env.VERCEL ? undefined : path.relative(process.cwd(), localStorePath()) };
  return { mode: lastFirebaseError ? 'degraded' : 'live', backend: 'Firebase Realtime Database (REST)', lastError: lastFirebaseError || undefined };
}

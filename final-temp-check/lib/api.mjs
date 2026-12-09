// Framework-agnostic API logic. Next.js route handlers in app/api/* are thin wrappers.
import crypto from 'node:crypto';
import { loadSeeds, getSpace, publicSeed } from './seeds.mjs';
import { placeTake } from './placement.mjs';
import { fallbackEmbed, FALLBACK_SOURCE } from './fallback-embed.mjs';
import { fallbackModerate } from './moderation-fallback.mjs';
import { hasOpenAI, openaiModerate, openaiEmbed, OPENAI_SOURCE, EMBED_MODEL, EMBED_DIMS, MODERATION_MODEL } from './openai.mjs';
import { store, storageStatus, firebaseConfigured } from './store.mjs';
import { getRuntimeUserTestTakes } from './usertest.mjs';
import { TOPICS } from './standout.mjs';
import { nextAllowedAt } from './anon.mjs';
import { normText } from './usertest.mjs';
import { pickDaily, nyDay, nyDayStart, dayNumber } from './daily.mjs';

export const MAX_LEN = 140;
export const MIN_LEN = 6;

function embeddingPlan() {
  const { meta } = loadSeeds();
  if (meta.embeddingSource === OPENAI_SOURCE && hasOpenAI()) return { source: OPENAI_SOURCE, mode: 'live' };
  return { source: FALLBACK_SOURCE, mode: 'fallback' };
}

export function health() {
  const { meta, seeds } = loadSeeds();
  const emb = embeddingPlan();
  const openaiKey = hasOpenAI();
  let embeddingNote;
  if (emb.mode === 'live') embeddingNote = `Live ${EMBED_MODEL} (${EMBED_DIMS}d) against OpenAI-baked seeds.`;
  else if (openaiKey) embeddingNote = 'OPENAI_API_KEY is set but seeds were baked with local vectors. Run `npm run build-seeds` to bake real embeddings, then live embedding turns on.';
  else embeddingNote = 'Deterministic local lexical vectors (no OPENAI_API_KEY).';
  const storage = storageStatus();
  return {
    ok: true,
    status: 'green',
    openai: {
      mode: openaiKey && emb.mode === 'live' ? 'live' : openaiKey ? 'partial' : 'fallback',
      keyConfigured: openaiKey,
      moderation: { mode: openaiKey ? 'live' : 'fallback', model: openaiKey ? MODERATION_MODEL : 'local rules' },
      embedding: { mode: emb.mode, source: emb.source, note: embeddingNote }
    },
    firebase: { mode: firebaseConfigured() ? storage.mode : 'fallback', configured: firebaseConfigured(), storage },
    seeds: { count: seeds.length, embeddingSource: meta.embeddingSource, builtAt: meta.builtAt, k: meta.k },
    time: new Date().toISOString()
  };
}

function withCounts(take, votes) {
  const v = votes[take.id] || {};
  const agreeCount = (take.agreeCount || 0) + (v.agree || 0);
  const disagreeCount = (take.disagreeCount || 0) + (v.disagree || 0);
  const total = agreeCount + disagreeCount;
  return { ...take, agreeCount, disagreeCount, agreePct: total ? Math.round((agreeCount / total) * 1000) / 10 : null };
}

async function gather() {
  const { seeds } = loadSeeds();
  const [state, runtimeUT] = await Promise.all([store.getState(), getRuntimeUserTestTakes()]);
  const seedOut = seeds.map((s) => withCounts({ ...publicSeed(s), source: s.source || 'seed' }, state.votes));
  const visitors = state.takes.map((t) => withCounts({ id: t.id, text: t.text, x: t.x, y: t.y, heatPercentile: t.heatPercentile, createdAt: t.createdAt, topic: t.topic || null, kind: 'user', source: 'visitor', agreeCount: 0, disagreeCount: 0 }, state.votes));
  const userTest = runtimeUT.map((t) => withCounts(t, state.votes));
  return { seedOut, visitors, userTest, rawTakes: state.takes };
}


// Today's Temp Check: the same 6 takes for everyone, picked once and frozen for the day.
export async function dailyWarmup(g, now = Date.now()) {
  const day = nyDay(now);
  const all = [...g.seedOut, ...g.visitors, ...g.userTest];
  const byId = new Map(all.map((t) => [t.id, t]));
  let ids = null;
  try { ids = await store.getDaily(day); } catch {}
  if (!ids || ids.length < 6 || !ids.every((id) => byId.has(id))) {
    const recent = new Set();
    for (let k = 1; k <= 7; k++) { try { for (const id of (await store.getDaily(nyDay(now - k * 864e5))) || []) recent.add(id); } catch {} }
    const players = [...g.visitors, ...g.userTest, ...g.seedOut.filter((t) => t.source === 'usertest')];
    const playerIds = new Set(players.map((t) => t.id));
    const seeds = g.seedOut.filter((t) => !playerIds.has(t.id));
    const recentText = new Set([...recent].map((id) => byId.get(id)?.text).filter(Boolean).map(normText));
    ids = pickDaily({ day, seeds, players, recent, recentText, dayStart: nyDayStart(now) }).map((t) => t.id);
    try { await store.putDaily(day, ids); } catch {}
  }
  const visitorIds = new Set([...g.visitors, ...g.userTest].map((t) => t.id));
  return ids.map((id, i) => {
    const t = byId.get(id);
    const fromPlayer = visitorIds.has(id) || t.source === 'usertest';
    return { ...t, source: fromPlayer ? 'player' : 'seed', isWarmup: true, warmupOrder: i + 1, day, dayNo: dayNumber(day) };
  });
}

export async function listTakes({ exclude = [] } = {}) {
  const g = await gather();
  void exclude;
  const warmup = await dailyWarmup(g);
  const userTakes = [...g.visitors, ...g.userTest];
  return { status: 200, body: { seeds: g.seedOut, userTakes, warmup, count: g.seedOut.length + userTakes.length, poolSize: g.visitors.length + g.userTest.length + g.seedOut.filter((s) => s.source === 'usertest').length } };
}

const pub = (t, extra = {}) => ({ id: t.id, text: t.text, x: t.x, y: t.y, heatPercentile: t.heatPercentile, agreeCount: t.agreeCount, disagreeCount: t.disagreeCount, agreePct: t.agreePct, ...extra });

// nearest takes on the map (fallback when no embedding neighbours were stored)
function mapNeighbors(take, pool, n = 3) {
  return pool.filter((t) => t.id !== take.id)
    .map((t) => ({ t, d: Math.hypot(t.x - take.x, t.y - take.y) }))
    .sort((a, b) => a.d - b.d).slice(0, n)
    .map(({ t, d }) => pub(t, { distance: Number(d.toFixed(4)) }));
}

// One take with live counts + its nearest neighbours (each with real crowd agree %).
// Powers the check-back link /?take=<id> and the returning-visitor status card.
export async function getTake(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) return { status: 400, body: { error: 'bad_id' } };
  const g = await gather();
  const all = [...g.seedOut, ...g.visitors, ...g.userTest];
  const take = all.find((t) => t.id === id);
  if (!take) return { status: 404, body: { error: 'not_found', message: 'That take is not on this map (yet).' } };
  const raw = g.rawTakes.find((t) => t.id === id);
  const byId = new Map(all.map((t) => [t.id, t]));
  let neighbors = (raw?.neighbors || []).map((n) => byId.get(n.id) && pub(byId.get(n.id), { similarity: n.similarity })).filter(Boolean).slice(0, 3);
  if (!neighbors.length) neighbors = mapNeighbors(take, g.seedOut);
  const votes = take.agreeCount + take.disagreeCount;
  return { status: 200, body: { take: { ...take, votes, prediction: raw?.prediction ?? null }, neighbors } };
}

// Demo mode always includes one take almost nobody agrees with, so a presenter can show a hot
// reading on purpose (agree with it). Real players get the plain daily set.
export const DEMO_HOT_IDS = ['s233', 's006']; // front row of a theater; cereal with water
export async function warmup({ now = Date.now(), demo = false } = {}) {
  const g = await gather();
  const set = await dailyWarmup(g, now);
  if (!demo || set.some((t) => DEMO_HOT_IDS.includes(t.id))) return { status: 200, body: { warmup: set } };
  const hot = DEMO_HOT_IDS.map((id) => g.seedOut.find((t) => t.id === id)).find(Boolean);
  if (!hot) return { status: 200, body: { warmup: set } };
  const at = Math.min(4, set.length - 1); // fifth: late enough to land, early enough to talk about
  const out = set.map((t, i) => (i === at ? { ...hot, source: 'seed', isWarmup: true, warmupOrder: i + 1, day: t.day, dayNo: t.dayNo } : t));
  return { status: 200, body: { warmup: out } };
}

export async function vote(body) {
  const { takeId, vote: choice } = body || {};
  let guess = body?.guess;
  if (typeof takeId !== 'string' || !takeId) return { status: 400, body: { error: 'takeId is required' } };
  if (choice !== 'agree' && choice !== 'disagree') return { status: 400, body: { error: "vote must be 'agree' or 'disagree'" } };
  if (guess != null) {
    guess = Number(guess);
    if (!Number.isFinite(guess) || guess < 0 || guess > 100) return { status: 400, body: { error: 'guess must be a number 0–100' } };
    guess = Math.round(guess);
  } else guess = undefined;
  const { seeds } = loadSeeds();
  const seed = seeds.find((s) => s.id === takeId);
  let base = seed ? publicSeed(seed) : null;
  if (!base) {
    const ut = (await getRuntimeUserTestTakes()).find((x) => x.id === takeId);
    if (ut) base = { id: ut.id, agreeCount: 0, disagreeCount: 0 };
  }
  if (!base) {
    const st = await store.getState();
    const t = st.takes.find((x) => x.id === takeId);
    if (!t) return { status: 404, body: { error: 'Unknown take' } };
    base = { id: t.id, agreeCount: 0, disagreeCount: 0 };
  }
  // demo mode (?demo=1): the vote shows in the reveal but is not saved, so rehearsals don't skew counts
  let v;
  if (body?.demo === true) {
    const cur = (await store.getState()).votes?.[takeId] || { agree: 0, disagree: 0, guessSum: 0, guessN: 0 };
    v = { ...cur, [choice]: (cur[choice] || 0) + 1 };
  } else v = await store.addVote(takeId, choice, guess);
  const out = withCounts(base, { [takeId]: v });
  return {
    status: 200,
    body: {
      takeId, vote: choice,
      agreeCount: out.agreeCount, disagreeCount: out.disagreeCount, agreePct: out.agreePct,
      crowdGuessAvg: v.guessN ? Math.round((v.guessSum / v.guessN) * 10) / 10 : null
    }
  };
}

export function cleanText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

export async function place(body, { persist = true, anon = null, now = Date.now() } = {}) {
  // one take a day per person (anonymous cookie), turning at the visitor's own midnight.
  // Demo mode (?demo=1, for presenting) skips the limit.
  if (anon && body?.demo !== true) {
    const st = await store.getState();
    const nextAt = nextAllowedAt(st.takes.filter((t) => t.anon === anon), now, body?.tz);
    if (nextAt) return { status: 429, body: { error: 'daily_limit', nextAt, message: 'One temp check a day. Come back tomorrow.' } };
  }
  const text = cleanText(body?.text);
  if (!text) return { status: 400, body: { error: 'empty', message: 'Write a take first.' } };
  if (text.length < MIN_LEN) return { status: 400, body: { error: 'too_short', message: 'A little longer — give it a full thought.' } };
  if (text.length > MAX_LEN) return { status: 400, body: { error: 'too_long', message: `Keep it under ${MAX_LEN} characters.` } };
  let prediction = body?.prediction;
  if (prediction != null) {
    prediction = Number(prediction);
    if (!Number.isFinite(prediction) || prediction < 0 || prediction > 100) return { status: 400, body: { error: 'bad_prediction', message: 'Prediction must be 0–100.' } };
    prediction = Math.round(prediction);
  } else prediction = null;

  // 1. moderation
  let moderation;
  const openaiKey = hasOpenAI();
  try {
    moderation = openaiKey ? { ...(await openaiModerate(text)), mode: 'live' } : { ...fallbackModerate(text), mode: 'fallback' };
  } catch (e) {
    console.warn('[place] OpenAI moderation failed, using local rules:', e.message);
    moderation = { ...fallbackModerate(text), mode: 'fallback-error' };
  }
  if (moderation.flagged) {
    return { status: 422, body: { error: 'moderated', message: "That one can't go on the map. Keep it anonymous and kind — try another take.", categories: moderation.categories, moderation: moderation.mode } };
  }

  // 2. embed
  let plan = embeddingPlan();
  let vec;
  if (plan.mode === 'live') {
    try { vec = await openaiEmbed(text); }
    catch (e) { console.warn('[place] OpenAI embedding failed, using local vectors:', e.message); plan = { source: FALLBACK_SOURCE, mode: 'fallback-error' }; }
  }
  if (!vec) vec = fallbackEmbed(text);

  // 3–5. kNN placement + heat percentile against leave-one-out seed scores
  const { seeds } = loadSeeds();
  const space = getSpace(plan.source === OPENAI_SOURCE ? OPENAI_SOURCE : FALLBACK_SOURCE);
  const id = 'u' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const p = placeTake(vec, seeds, space.vecs, space.sorted, { key: text.toLowerCase() + ':' + id });
  const take = {
    id, text,
    x: Number(p.x.toFixed(6)), y: Number(p.y.toFixed(6)),
    heatPercentile: Number(p.heatPercentile.toFixed(2)),
    rarity: Number(p.rarity.toFixed(6)),
    createdAt: now,
    anon: anon || null,
    embeddingSource: space.source,
    prediction,
    topic: Object.hasOwn(TOPICS, body?.topic) ? body.topic : null,
    neighbors: p.neighbors.slice(0, 3).map((n) => ({ id: seeds[n.index].id, similarity: Number(n.similarity.toFixed(4)) }))
  };
  if (persist) await store.addTake(take);
  // live crowd counts for the neighbours (best effort)
  let counts = {};
  try { counts = (await store.getState()).votes || {}; } catch {}
  return {
    status: 200,
    body: {
      take: { ...take, neighbors: undefined, anon: undefined, kind: 'user', agreeCount: 0, disagreeCount: 0, agreePct: null, votes: 0 },
      neighbors: p.neighbors.map((n) => {
        const sd = seeds[n.index];
        const c = withCounts({ id: sd.id, agreeCount: sd.agreeCount, disagreeCount: sd.disagreeCount }, counts);
        return { id: sd.id, text: sd.text, x: sd.x, y: sd.y, heatPercentile: sd.heatPercentile, agreeCount: c.agreeCount, disagreeCount: c.disagreeCount, agreePct: c.agreePct, similarity: Number(n.similarity.toFixed(4)), weight: Number(n.weight.toFixed(4)) };
      }),
      placement: { k: p.neighbors.length, centroid: p.centroid, push: Number(p.push.toFixed(4)) },
      mode: { moderation: moderation.mode, embedding: plan.mode, storage: storageStatus().mode }
    }
  };
}

// "My Takes": the takes this anonymous cookie wrote (plus ids this browser remembers from
// before the cookie existed), newest first, with live counts, and when today's play unlocks again.
export async function mine({ anon = null, ids = [], now = Date.now(), tz = 0 } = {}) {
  const g = await gather();
  const idSet = new Set(ids.filter((i) => /^u[0-9a-f]{12}$/.test(i)));
  const raw = g.rawTakes.filter((t) => (anon && t.anon === anon) || idSet.has(t.id));
  const byId = new Map(g.visitors.map((t) => [t.id, t]));
  const takes = raw.map((r) => {
    const t = byId.get(r.id);
    return { ...pub(t), topic: t.topic || null, createdAt: r.createdAt, prediction: r.prediction ?? null, votes: t.agreeCount + t.disagreeCount, kind: 'user' };
  }).sort((a, b) => b.createdAt - a.createdAt);
  const nextAt = nextAllowedAt(raw, now, tz);
  return { status: 200, body: { takes, nextAt, canAdd: !nextAt } };
}

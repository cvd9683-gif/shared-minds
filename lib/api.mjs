// Framework-agnostic API logic. Next.js route handlers in app/api/* are thin wrappers.
import crypto from 'node:crypto';
import { loadSeeds, getSpace, publicSeed } from './seeds.mjs';
import { placeTake } from './placement.mjs';
import { fallbackEmbed, FALLBACK_SOURCE } from './fallback-embed.mjs';
import { fallbackModerate } from './moderation-fallback.mjs';
import { hasOpenAI, openaiModerate, openaiEmbed, OPENAI_SOURCE, EMBED_MODEL, EMBED_DIMS, MODERATION_MODEL } from './openai.mjs';
import { store, storageStatus, firebaseConfigured } from './store.mjs';
import { getRuntimeUserTestTakes } from './usertest.mjs';
import { curateWarmup } from './warmup.mjs';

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
  const visitors = state.takes.map((t) => withCounts({ id: t.id, text: t.text, x: t.x, y: t.y, heatPercentile: t.heatPercentile, createdAt: t.createdAt, kind: 'user', source: 'visitor', agreeCount: 0, disagreeCount: 0 }, state.votes));
  const userTest = runtimeUT.map((t) => withCounts(t, state.votes));
  return { seedOut, visitors, userTest };
}

function warmupFrom({ seedOut, visitors, userTest }, exclude = []) {
  const classic = seedOut.filter((s) => s.isWarmup).sort((a, b) => a.warmupOrder - b.warmupOrder);
  const bakedUT = seedOut.filter((s) => s.source === 'usertest');
  const deciding = seedOut.filter((s) => s.isDeciding);
  return curateWarmup({ classic, deciding, visitor: visitors, usertest: [...bakedUT, ...userTest], exclude });
}

export async function listTakes({ exclude = [] } = {}) {
  const g = await gather();
  const warmup = warmupFrom(g, exclude);
  const userTakes = [...g.visitors, ...g.userTest];
  return { status: 200, body: { seeds: g.seedOut, userTakes, warmup, count: g.seedOut.length + userTakes.length, poolSize: g.visitors.length + g.userTest.length + g.seedOut.filter((s) => s.source === 'usertest').length } };
}

export async function warmup({ exclude = [] } = {}) {
  const g = await gather();
  return { status: 200, body: { warmup: warmupFrom(g, exclude) } };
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
  const v = await store.addVote(takeId, choice, guess);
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

export async function place(body, { persist = true } = {}) {
  const text = cleanText(body?.text);
  if (!text) return { status: 400, body: { error: 'empty', message: 'Write a take first.' } };
  if (text.length < MIN_LEN) return { status: 400, body: { error: 'too_short', message: 'A little longer — give it a full thought.' } };
  if (text.length > MAX_LEN) return { status: 400, body: { error: 'too_long', message: `Keep it under ${MAX_LEN} characters.` } };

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
    createdAt: Date.now(),
    embeddingSource: space.source
  };
  if (persist) await store.addTake(take);
  return {
    status: 200,
    body: {
      take: { ...take, kind: 'user', agreeCount: 0, disagreeCount: 0, agreePct: null },
      neighbors: p.neighbors.map((n) => ({ id: seeds[n.index].id, text: seeds[n.index].text, x: seeds[n.index].x, y: seeds[n.index].y, similarity: Number(n.similarity.toFixed(4)), weight: Number(n.weight.toFixed(4)) })),
      placement: { k: p.neighbors.length, centroid: p.centroid, push: Number(p.push.toFixed(4)) },
      mode: { moderation: moderation.mode, embedding: plan.mode, storage: storageStatus().mode }
    }
  };
}

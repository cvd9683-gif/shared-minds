// Unit tests: placement math, heat percentile, fallback embedding, moderation, path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { topK, weightsFor, placeTake, percentileOf, leaveOneOutScores, rarityScore, normalize, encodeVec, decodeVec } from '../lib/placement.mjs';
import { fallbackEmbed, DIMS } from '../lib/fallback-embed.mjs';
import { fallbackModerate } from '../lib/moderation-fallback.mjs';
import { computePath } from '../lib/path.mjs';
import { place, vote, listTakes, health, cleanText } from '../lib/api.mjs';
import { store } from '../lib/store.mjs';

process.env.TEMP_CHECK_STORE_PATH = `/tmp/tc-unit-${process.pid}.json`;
delete process.env.OPENAI_API_KEY;
delete process.env.FIREBASE_DATABASE_URL;

const v = (...xs) => normalize(Float32Array.from(xs));

test('topK returns neighbours sorted by cosine similarity and honours exclude', () => {
  const vecs = [v(1, 0, 0), v(0.9, 0.1, 0), v(0, 1, 0), v(0, 0, 1)];
  const n = topK(v(1, 0.05, 0), vecs, 2);
  assert.deepEqual(n.map((x) => x.index), [0, 1]);
  assert.ok(n[0].similarity >= n[1].similarity);
  assert.deepEqual(topK(vecs[0], vecs, 1, 0).map((x) => x.index), [1]);
});

test('weightsFor uses similarity^p, sums to 1, favours closer neighbours', () => {
  const w = weightsFor([{ similarity: 0.9 }, { similarity: 0.5 }, { similarity: -0.2 }], 4);
  assert.ok(Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.ok(w[0] > w[1] && w[1] > w[2]);
  assert.equal(w[2], 0);
  const eq = weightsFor([{ similarity: 0 }, { similarity: 0 }]);
  assert.deepEqual(eq, [0.5, 0.5]);
});

test('percentileOf maps a rarity score onto the seed leave-one-out distribution', () => {
  const sorted = [0.1, 0.2, 0.3, 0.4];
  assert.equal(percentileOf(sorted, 0.05), 0);
  assert.equal(percentileOf(sorted, 0.99), 100);
  assert.equal(percentileOf(sorted, 0.25), 50);
  assert.equal(percentileOf(sorted, 0.2), 37.5); // tie counts half
});

test('leave-one-out never compares a seed with itself', () => {
  const vecs = [v(1, 0), v(1, 0.01), v(0, 1)];
  const loo = leaveOneOutScores(vecs, 1);
  assert.ok(loo[0] < 0.001 && loo[1] < 0.001);
  assert.ok(loo[2] > 0.9);
  assert.ok(Math.abs(rarityScore([{ similarity: 0.6 }, { similarity: 0.8 }]) - 0.3) < 1e-9);
});

test('placeTake: weighted average of neighbours, heat percentile, outward push for hot takes', () => {
  // two tight clusters + one isolated seed
  const seeds = [{ x: -0.5, y: 0 }, { x: -0.45, y: 0.02 }, { x: -0.52, y: -0.03 }, { x: 0.5, y: 0 }, { x: 0.48, y: 0.05 }, { x: 0.53, y: -0.02 }];
  const vecs = [v(1, 0, 0, 0), v(0.98, 0.05, 0, 0), v(0.97, 0, 0.05, 0), v(0, 1, 0, 0), v(0.05, 0.98, 0, 0), v(0, 0.97, 0.05, 0)];
  const sorted = leaveOneOutScores(vecs, 3).sort((a, b) => a - b);
  const cool = placeTake(v(0.99, 0.02, 0.01, 0), seeds, vecs, sorted, { k: 3, jitter: 0, key: 'a' });
  assert.ok(cool.x < -0.4 && cool.x > -0.6, `cool take lands in left cluster (x=${cool.x})`);
  assert.equal(cool.neighbors.length, 3);
  const hot = placeTake(v(0, 0, 0, 1), seeds, vecs, sorted, { k: 3, jitter: 0, key: 'b' });
  assert.ok(hot.heatPercentile > 90, `orthogonal take is hot (${hot.heatPercentile})`);
  assert.ok(hot.push > cool.push, 'hot takes are pushed further out');
  // deterministic for the same key
  const again = placeTake(v(0.99, 0.02, 0.01, 0), seeds, vecs, sorted, { k: 3, key: 'a' });
  const again2 = placeTake(v(0.99, 0.02, 0.01, 0), seeds, vecs, sorted, { k: 3, key: 'a' });
  assert.deepEqual([again.x, again.y], [again2.x, again2.y]);
  // bounded
  assert.ok(Math.abs(hot.x) <= 1.08 && Math.abs(hot.y) <= 1.08);
});

test('fallback embedding is deterministic, 512d, unit length, and topical', () => {
  const a = fallbackEmbed('Most meetings could have been an email.');
  const b = fallbackEmbed('Most meetings could have been an email.');
  assert.equal(a.length, DIMS);
  assert.deepEqual(Array.from(a), Array.from(b));
  const n = Math.sqrt(a.reduce((s, x) => s + x * x, 0));
  assert.ok(Math.abs(n - 1) < 1e-5);
  const dot = (x, y) => x.reduce((s, xi, i) => s + xi * y[i], 0);
  const meet2 = fallbackEmbed('This meeting should have been a Slack message');
  const food = fallbackEmbed('Pineapple belongs on pizza');
  assert.ok(dot(a, meet2) > dot(a, food), 'same-topic takes are closer');
  assert.deepEqual(Array.from(decodeVec(encodeVec(a))), Array.from(a));
});

test('fallback moderation blocks personal info, links, threats, slurs; allows normal takes', () => {
  assert.equal(fallbackModerate('Cereal tastes better with water').flagged, false);
  assert.equal(fallbackModerate('email me at a@b.com').flagged, true);
  assert.equal(fallbackModerate('call 212 555 0199 now').flagged, true);
  assert.equal(fallbackModerate('see https://x.com').flagged, true);
  assert.equal(fallbackModerate('kys').flagged, true);
});

test('computePath: agree pulls toward the take, disagree pushes away, own take is last', () => {
  const warm = [{ id: 'a', x: 1, y: 0 }, { id: 'b', x: 0, y: 1 }];
  const p = computePath(warm, { a: 'agree', b: 'disagree' }, { x: 0.3, y: 0.3 });
  assert.equal(p.length, 4);
  assert.equal(p[0].kind, 'start');
  assert.ok(Math.abs(p[1].x - 0.5) < 1e-9 && p[1].y === 0, 'agree moves halfway toward');
  const before = Math.hypot(warm[1].x - p[1].x, warm[1].y - p[1].y);
  const after = Math.hypot(warm[1].x - p[2].x, warm[1].y - p[2].y);
  assert.ok(after > before, 'disagree increases distance');
  assert.equal(p[3].kind, 'own');
  assert.deepEqual([p[3].x, p[3].y], [0.3, 0.3]);
});

test('api.place validates input and places a take against the seed map (fallback mode)', async () => {
  await store.resetLocal();
  assert.equal((await place({ text: '' })).status, 400);
  assert.equal((await place({ text: '   ' })).body.error, 'empty');
  assert.equal((await place({ text: 'hey' })).body.error, 'too_short');
  assert.equal((await place({ text: 'x'.repeat(141) })).body.error, 'too_long');
  assert.equal((await place({ text: 'write me at test@example.com please' })).status, 422);
  const r = await place({ text: 'Subway musicians are better than most concerts.' });
  assert.equal(r.status, 200);
  const { take, neighbors, mode } = r.body;
  assert.equal(neighbors.length, 8);
  assert.ok(take.heatPercentile >= 0 && take.heatPercentile <= 100);
  assert.ok(Math.abs(take.x) <= 1.08 && Math.abs(take.y) <= 1.08);
  assert.equal(mode.embedding, 'fallback');
  assert.equal(mode.moderation, 'fallback');
  const list = await listTakes();
  assert.ok(list.body.userTakes.some((t) => t.id === take.id), 'placed take is persisted');
  assert.equal(cleanText('  a   b  '), 'a b');
});

test('api.vote validates and increments crowd counts', async () => {
  const before = (await listTakes()).body.warmup[0];
  assert.equal((await vote({ takeId: before.id, vote: 'maybe' })).status, 400);
  assert.equal((await vote({ vote: 'agree' })).status, 400);
  assert.equal((await vote({ takeId: 'nope', vote: 'agree' })).status, 404);
  assert.equal((await vote({ takeId: before.id, vote: 'agree', guess: 140 })).status, 400);
  const r = await vote({ takeId: before.id, vote: 'agree', guess: 70 });
  assert.equal(r.status, 200);
  assert.equal(r.body.agreeCount, before.agreeCount + 1);
  assert.equal(r.body.disagreeCount, before.disagreeCount);
  assert.equal(r.body.crowdGuessAvg, 70);
});

test('health reports fallback modes when no keys are configured', () => {
  const h = health();
  assert.equal(h.ok, true);
  assert.equal(h.openai.mode, 'fallback');
  assert.equal(h.firebase.mode, 'fallback');
  assert.ok(h.seeds.count >= 220);
});

test('live OpenAI wiring: moderation is called when a key is set (fetch stubbed, no network)', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    if (String(url).endsWith('/moderations')) {
      const flagged = JSON.parse(init.body).input.includes('BADWORD');
      return new Response(JSON.stringify({ results: [{ flagged, categories: { harassment: flagged } }] }), { status: 200 });
    }
    return new Response('{}', { status: 500 });
  };
  process.env.OPENAI_API_KEY = 'test-key-not-real';
  try {
    const h = health();
    assert.equal(h.openai.moderation.mode, 'live');
    assert.equal(h.openai.embedding.mode, 'fallback', 'seeds baked locally -> embedding stays comparable');
    assert.equal(h.openai.mode, 'partial');
    const bad = await place({ text: 'this take has BADWORD in it' }, { persist: false });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.moderation, 'live');
    const ok = await place({ text: 'Umbrellas are a scam invented by wind.' }, { persist: false });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.mode.moderation, 'live');
    assert.equal(calls[0].body.model, 'omni-moderation-latest');
  } finally {
    delete process.env.OPENAI_API_KEY;
    globalThis.fetch = realFetch;
  }
});

test('Firebase REST adapter: votes use server-side increments (fetch stubbed)', async () => {
  const realFetch = globalThis.fetch;
  const db = {};
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const key = u.pathname.replace(/\.json$/, '');
    if (init.method === 'PATCH') {
      const patch = JSON.parse(init.body);
      db[key] ||= {};
      for (const [k, val] of Object.entries(patch)) db[key][k] = (db[key][k] || 0) + (val['.sv']?.increment ?? 0);
      return new Response('{}', { status: 200 });
    }
    if (init.method === 'PUT') { db[key] = JSON.parse(init.body); return new Response('{}', { status: 200 }); }
    return new Response(JSON.stringify(db[key] ?? null), { status: 200 });
  };
  process.env.FIREBASE_DATABASE_URL = 'https://example-test.firebaseio.com';
  try {
    const first = (await listTakes()).body.warmup[1];
    const r = await vote({ takeId: first.id, vote: 'disagree', guess: 40 });
    assert.equal(r.status, 200);
    assert.equal(db[`/tempcheck/votes/${first.id}`].disagree, 1);
    assert.equal(db[`/tempcheck/votes/${first.id}`].guessSum, 40);
    assert.equal(health().firebase.mode, 'live');
  } finally {
    delete process.env.FIREBASE_DATABASE_URL;
    globalThis.fetch = realFetch;
  }
});

// Unit tests: placement math, heat percentile, fallback embedding, moderation, path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { topK, weightsFor, placeTake, percentileOf, leaveOneOutScores, rarityScore, normalize, encodeVec, decodeVec } from '../lib/placement.mjs';
import { fallbackEmbed, DIMS } from '../lib/fallback-embed.mjs';
import { fallbackModerate } from '../lib/moderation-fallback.mjs';
import { computePath } from '../lib/path.mjs';
import { place, vote, listTakes, health, cleanText, getTake } from '../lib/api.mjs';
import { tempFromAgree, agreeFromTemp, tempWord, guessVerdict, predictionVerdict, serializeRun, parseRun } from '../lib/temperature.mjs';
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

// ---------- warm-up pool, User Test file, label layout ----------
import { curateWarmup, classicIndices, arcKey } from '../lib/warmup.mjs';
import { parseUserTestFile, getRuntimeUserTestTakes, userTestId } from '../lib/usertest.mjs';
import { layoutLabels, overlaps } from '../components/labels.js';
import fs from 'node:fs';

const classic = [86, 61, 47, 34, 29, 7].map((p, i) => ({ id: `c${i + 1}`, text: `classic ${i + 1}`, agreeCount: p, disagreeCount: 100 - p, agreePct: p, heatPercentile: 30 + i * 10 }));

test('warm-up: no visitor takes -> the classic 6 starter takes in order', () => {
  const w = curateWarmup({ classic });
  assert.deepEqual(w.map((t) => t.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
  assert.ok(w.every((t) => t.source === 'seed'));
  assert.deepEqual(w.map((t) => t.warmupOrder), [1, 2, 3, 4, 5, 6]);
});

test('warm-up: only takes with real votes, no duplicates, consensus opener first', () => {
  const now = Date.now();
  const visitor = Array.from({ length: 5 }, (_, i) => ({ id: `u${i}`, text: `visitor take ${i}`, kind: 'user', createdAt: now - i * 60000, heatPercentile: 50, agreeCount: 0, disagreeCount: 0 }));
  visitor.push({ id: 'dup', text: 'Visitor take 0!', kind: 'user', createdAt: now }); // same normalised text as u0
  visitor.push({ id: 'v1', text: 'voted visitor 1', kind: 'user', createdAt: now, agreeCount: 4, disagreeCount: 6 });
  visitor.push({ id: 'v2', text: 'voted visitor 2', kind: 'user', createdAt: now, agreeCount: 9, disagreeCount: 2 });
  const usertest = [{ id: 'ut1', text: 'from the room', source: 'usertest', heatPercentile: 80 }];
  const internet = [{ id: 'n1', text: 'internet take', source: 'internet', agreeCount: 0, disagreeCount: 0 }];
  let seq = 1; const rng = () => ((seq = (seq * 16807) % 2147483647) / 2147483647);
  const w = curateWarmup({ classic, visitor, usertest: [...usertest, ...internet], rng, now });
  assert.equal(w.length, 6);
  assert.equal(w[0].id, 'c1', 'easy consensus take opens');
  assert.ok(w.every((t) => (t.agreeCount || 0) + (t.disagreeCount || 0) >= 5), 'nobody is ever the first to vote');
  assert.deepEqual(w.filter((t) => t.id === 'v1' || t.id === 'v2').length, 2, 'voted visitor takes get in');
  assert.equal(new Set(w.map((t) => t.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())).size, 6, 'no duplicate texts');
  const keys = w.slice(1).map(arcKey);
  assert.deepEqual(keys, [...keys].sort((a, b) => b - a), 'arc runs from consensus to spicy');
  const netOnly = curateWarmup({ classic, usertest: internet, rng, now });
  assert.deepEqual(netOnly.map((t) => t.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], 'unvoted internet takes stay out');
  const ex = curateWarmup({ classic, visitor: visitor.slice(0, 1), exclude: ['u0'], now });
  assert.deepEqual(ex.map((t) => t.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], 'own submission excluded');
  assert.deepEqual(classicIndices(2), [0, 5]);
  assert.deepEqual(classicIndices(3), [0, 3, 5]);
});

test('warm-up: deciding takes fill up to 3 slots', () => {
  const deciding = [81, 68, 63, 58, 52, 46, 44, 18].map((p, i) => ({ id: `d${i}`, text: `deciding ${i}`, isDeciding: true, agreeCount: p, disagreeCount: 100 - p, agreePct: p }));
  let seq = 7; const rng = () => ((seq = (seq * 16807) % 2147483647) / 2147483647);
  const seen = new Set();
  for (let r = 0; r < 40; r++) {
    const w = curateWarmup({ classic, deciding, rng });
    assert.equal(w.length, 6);
    assert.equal(w[0].id, 'c1');
    assert.equal(w.filter((t) => t.deciding).length, 3);
    assert.ok(w.every((t) => t.source === 'seed'), 'deciding takes carry no visitor tag');
    assert.equal(new Set(w.map((t) => t.id)).size, 6);
    const keys = w.slice(1).map(arcKey);
    assert.deepEqual(keys, [...keys].sort((a, b) => b - a));
    w.filter((t) => t.deciding).forEach((t) => seen.add(t.id));
  }
  assert.equal(seen.size, 8, 'all 8 deciding takes rotate through');
  const now = Date.now();
  const visitor = Array.from({ length: 6 }, (_, i) => ({ id: `u${i}`, text: `visitor ${i}`, kind: 'user', createdAt: now }));
  const w = curateWarmup({ classic, deciding, visitor, rng, now });
  assert.equal(w.filter((t) => t.source === 'visitor').length, 0, 'unvoted visitor takes stay out');
  assert.equal(w.filter((t) => t.deciding).length, 3);
  assert.equal(w.length, 6);
});

test('User Test file: comments/blank/dupes/PII skipped; runtime takes placed and voteable, warm-up keeps to voted takes', async () => {
  const src = '# header\n\nPigeons run this city.\npigeons run this city\nemail me a@b.com about it\nhi\nNobody actually likes brunch lines.\n';
  assert.deepEqual(parseUserTestFile(src), ['Pigeons run this city.', 'Nobody actually likes brunch lines.']);
  const file = `/tmp/tc-ut-${process.pid}.txt`;
  fs.writeFileSync(file, src);
  process.env.TEMP_CHECK_USERTEST_PATH = file;
  try {
    const ut = await getRuntimeUserTestTakes();
    assert.equal(ut.length, 2);
    assert.equal(ut[0].id, userTestId('Pigeons run this city.'));
    assert.ok(Number.isFinite(ut[0].x) && ut[0].heatPercentile >= 0);
    const list = (await listTakes()).body;
    assert.ok(list.userTakes.some((t) => t.source === 'usertest'));
    assert.ok(list.warmup.every((t) => t.agreeCount + t.disagreeCount >= 5), 'unvoted User Test takes stay out of the warm-up');
    const r = await vote({ takeId: ut[0].id, vote: 'agree', guess: 60 });
    assert.equal(r.status, 200);
    assert.equal(r.body.agreeCount, 1);
  } finally {
    delete process.env.TEMP_CHECK_USERTEST_PATH;
    fs.unlinkSync(file);
  }
});

test('label layout: dense cluster of boxes -> labels never overlap each other', () => {
  const boxes = [];
  const labels = [];
  for (let i = 0; i < 7; i++) {
    const b = { x: 400 + (i % 3) * 22, y: 300 + Math.floor(i / 3) * 20, w: 28, h: 28 };
    boxes.push(b);
    labels.push({ id: `v${i}`, w: 78, h: 28, anchor: b });
  }
  for (let i = 0; i < 5; i++) labels.push({ id: `m${i}`, w: 52, h: 16, anchor: { x: 430 + i * 5, y: 320, w: 4, h: 4 }, optional: true });
  const placed = layoutLabels(labels, { obstacles: boxes, bounds: { x: 0, y: 0, w: 1200, h: 800 } });
  for (let a = 0; a < placed.length; a++) for (let b = a + 1; b < placed.length; b++) assert.ok(!overlaps(placed[a].rect, placed[b].rect), `${placed[a].id} vs ${placed[b].id}`);
  assert.ok(placed.filter((p) => p.id.startsWith('v')).length === 7, 'all required labels placed');
  assert.ok(placed.some((p) => p.leader), 'pushed labels get leader ticks');
  assert.ok(placed.every((p) => !p.forced));
});

test('temperature scale: crowd % maps to temperature and back, words follow the scale', () => {
  assert.equal(tempFromAgree(80), 20);
  assert.equal(tempFromAgree(7), 93);
  assert.equal(agreeFromTemp(20), 80);
  for (let p = 0; p <= 100; p += 7) assert.equal(agreeFromTemp(tempFromAgree(p)), p, 'round-trips');
  assert.equal(tempFromAgree(-5), 100); assert.equal(agreeFromTemp(140), 0);
  assert.deepEqual([5, 20, 40, 60, 80, 95].map(tempWord), ['Ice cold', 'Cool', 'Lukewarm', 'Warm', 'Hot', 'Burning']);
  assert.equal(guessVerdict(3), 'Dead on.');
  assert.equal(guessVerdict(40), 'The room surprised you.');
  assert.match(predictionVerdict(72, 70), /read the room/);
  assert.match(predictionVerdict(30, 80), /Hotter/);
  assert.match(predictionVerdict(80, 30), /Cooler/);
});

test('one-shot run record serializes slim and rejects junk', () => {
  const take = { id: 'u1', text: 'A take', x: 0.1, y: -0.2, heatPercentile: 61.5, embedding512: 'secret' };
  const rec = serializeRun({ take, prediction: 72, neighbors: [{ id: 's1', text: 'n', x: 0, y: 0, heatPercentile: 10, agreePct: 42 }], steps: [{ kind: 'warmup', vote: 'agree', x: 0, y: 0, take }] });
  assert.equal(rec.v, 1); assert.equal(rec.prediction, 72);
  assert.ok(!('embedding512' in rec.take));
  assert.equal(rec.neighbors[0].agreePct, 42);
  assert.deepEqual(parseRun(JSON.stringify(rec)).take, rec.take);
  assert.equal(parseRun('not json'), null);
  assert.equal(parseRun(JSON.stringify({ v: 2, take: { id: 'x', x: 0 } })), null);
  assert.equal(parseRun(null), null);
});

test('place() stores the prediction + neighbours; getTake() returns live votes and neighbours', async () => {
  assert.equal((await place({ text: 'Breakfast for dinner beats dinner for dinner.', prediction: 140 })).body.error, 'bad_prediction');
  assert.equal((await place({ text: 'Breakfast for dinner beats dinner for dinner.', prediction: 'hot' })).status, 400);
  const r = await place({ text: 'Breakfast for dinner beats dinner for dinner.', prediction: 64 });
  assert.equal(r.status, 200);
  assert.equal(r.body.take.votes, 0);
  assert.ok(r.body.neighbors.length >= 3);
  for (const n of r.body.neighbors) assert.ok(Number.isFinite(n.agreePct) || n.agreePct === null);
  const id = r.body.take.id;
  const g = await getTake(id);
  assert.equal(g.status, 200);
  assert.equal(g.body.take.prediction, 64);
  assert.equal(g.body.take.votes, 0);
  assert.equal(g.body.neighbors.length, 3);
  assert.ok(!('embedding512' in g.body.take));
  await vote({ takeId: id, vote: 'agree' });
  const g2 = await getTake(id);
  assert.equal(g2.body.take.votes, 1);
  assert.equal(g2.body.take.agreeCount, 1);
  assert.equal((await getTake('nope_missing')).status, 404);
  assert.equal((await getTake('../etc/passwd')).status, 400);
  assert.equal((await getTake('s001')).status, 200, 'seeds resolve too');
});

// ---------- temperature vocabulary ----------
import { standOut, tierFor, predictionLine, nearbyCount, PREDICT, TOO_CLEVER_AT } from '../lib/standout.mjs';

test('standOut: map rarity before votes, crowd once there are enough, blended in between', () => {
  assert.equal(standOut({ heatPercentile: 80 }), 80);
  assert.equal(standOut({ heatPercentile: 80, agreeCount: 9, disagreeCount: 1, agreePct: 90 }), 10);
  const mid = standOut({ heatPercentile: 80, agreeCount: 2, disagreeCount: 0, agreePct: 100 });
  assert.ok(mid > 0 && mid < 80, 'two votes pull it part of the way');
});

test('tiers: four named tiers, Too clever only for your own very rare take', () => {
  assert.deepEqual([5, 30, 60, 90].map((s) => tierFor(s).key), ['room', 'luke', 'hot', 'scorch']);
  assert.equal(tierFor(99).key, 'scorch');
  assert.equal(tierFor(TOO_CLEVER_AT, { own: true, votes: 12 }).key, 'clever');
  assert.equal(tierFor(TOO_CLEVER_AT, { own: true, votes: 0 }).key, 'scorch', 'never off the scale from the map alone');
  assert.equal(tierFor(90, { own: true }).key, 'scorch');
});

test('prediction line and nearby count', () => {
  assert.match(predictionLine(PREDICT.stand, 80), /called it hot\. It is/);
  assert.match(predictionLine(PREDICT.blend, 80), /runs hot/);
  assert.equal(predictionLine(null, 50), null);
  const takes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 0.05, y: 0 }, { id: 'c', x: 0.5, y: 0 }];
  assert.equal(nearbyCount(takes[0], takes), 1);
});

// ---------- My Takes + one a day ----------
import { mine } from '../lib/api.mjs';
import { nextAllowedAt, dayKey, nextMidnight } from '../lib/anon.mjs';

test('one take a day per anonymous cookie, turning at the visitor\'s midnight', async () => {
  const anon = 'a'.repeat(24), tz = 300; // New York in winter: UTC-5
  const now = Date.UTC(2026, 11, 8, 20, 0); // 3pm in New York
  const first = await place({ text: 'Cereal is a soup if you think about it.', tz }, { anon, now });
  assert.equal(first.status, 200);
  assert.equal(first.body.take.anon, undefined, 'the cookie id is never sent back');
  const again = await place({ text: 'Another take the same day.', tz }, { anon, now: now + 3 * 3.6e6 });
  assert.equal(again.status, 429);
  assert.equal(again.body.error, 'daily_limit');
  assert.equal(again.body.nextAt, Date.UTC(2026, 11, 9, 5, 0), 'unlocks at midnight New York time');
  const tomorrow = await place({ text: 'A take the next morning is fine.', tz }, { anon, now: Date.UTC(2026, 11, 9, 5, 1) });
  assert.equal(tomorrow.status, 200);
  const m = await mine({ anon, now: Date.UTC(2026, 11, 9, 6, 0), tz });
  assert.equal(m.body.takes.length, 2);
  assert.equal(m.body.canAdd, false);
  assert.equal((await mine({ anon: 'b'.repeat(24) })).body.takes.length, 0, 'other people see nothing');
  assert.equal(nextAllowedAt([]), null);
  assert.equal(dayKey(now, tz), '2026-12-08');
  assert.equal(nextMidnight(now, 0), Date.UTC(2026, 11, 9));
});

test('a new visitor take starts hot and settles with votes', () => {
  const fresh = { kind: 'user', heatPercentile: 10, agreeCount: 0, disagreeCount: 0, agreePct: null };
  assert.equal(tierFor(standOut(fresh)).key, 'hot', '1 of 1: only the author, so hot');
  const agreed = { ...fresh, agreeCount: 9, disagreeCount: 1, agreePct: 90 };
  assert.equal(tierFor(standOut(agreed)).key, 'room', 'once people agree it cools');
  const seed = { heatPercentile: 10, agreeCount: 0, disagreeCount: 0, agreePct: null };
  assert.equal(tierFor(standOut(seed)).key, 'room', 'seeds without votes still read from the map');
});

test('demo mode: votes show in the reveal but are not saved; no daily limit', async () => {
  const id = (await listTakes()).body.warmup[0].id;
  const before = (await vote({ takeId: id, vote: 'agree' })).body.agreeCount;
  const demo = await vote({ takeId: id, vote: 'agree', demo: true });
  assert.equal(demo.body.agreeCount, before + 1, 'the reveal counts your demo vote');
  const again = await vote({ takeId: id, vote: 'agree', demo: true });
  assert.equal(again.body.agreeCount, before + 1, 'but it was never stored');
  const anon = 'd'.repeat(24), now = Date.now();
  assert.equal((await place({ text: 'Demo take number one.', demo: true }, { anon, now })).status, 200);
  assert.equal((await place({ text: 'Demo take number two.', demo: true }, { anon, now })).status, 200);
});

import { pickDaily, nyDay, nyDayStart, dayNumber } from '../lib/daily.mjs';
test('daily set: same 6 for a given day, different across days, players cycle in, recent ones rest', () => {
  const mk = (i, a, d, extra = {}) => ({ id: `s${i}`, text: `seed take number ${i}`, agreeCount: a, disagreeCount: d, heatPercentile: (i * 7) % 100, ...extra });
  const seeds = Array.from({ length: 60 }, (_, i) => mk(i, 3 + (i % 9), 2 + ((i * 3) % 7)));
  const dayStart = Date.parse('2026-12-10T05:00:00Z');
  const players = [
    { id: 'p1', text: 'Players take one', agreeCount: 3, disagreeCount: 3, createdAt: dayStart - 5e6 },
    { id: 'p1b', text: 'players take ONE!', agreeCount: 4, disagreeCount: 3, createdAt: dayStart - 4e6 },
    { id: 'p2', text: 'Too few votes yet', agreeCount: 1, disagreeCount: 1, createdAt: dayStart - 5e6 },
    { id: 'p3', text: 'Written today', agreeCount: 9, disagreeCount: 9, createdAt: dayStart + 1e6 }
  ];
  const a = pickDaily({ day: '2026-12-10', seeds, players, dayStart });
  const b = pickDaily({ day: '2026-12-10', seeds, players, dayStart });
  const c = pickDaily({ day: '2026-12-11', seeds, players, dayStart });
  assert.equal(a.length, 6);
  assert.deepEqual(a.map((t) => t.id), b.map((t) => t.id), 'deterministic per day');
  assert.notDeepEqual(a.map((t) => t.id).sort(), c.map((t) => t.id).sort(), 'a new set each day');
  assert.equal(a.filter((t) => t.id === 'p1' || t.id === 'p1b').length, 1, 'players with 5+ votes cycle in, duplicates once');
  assert.ok(!a.some((t) => t.id === 'p2' || t.id === 'p3'), 'not under 5 votes, not written today');
  assert.ok(a.every((t) => t.agreeCount + t.disagreeCount >= 5));
  const rest = pickDaily({ day: '2026-12-10', seeds, players, dayStart, recent: new Set(a.map((t) => t.id)) });
  assert.ok(!rest.some((t) => a.some((x) => x.id === t.id)), 'nothing from the last week repeats');
  assert.equal(nyDay(Date.parse('2026-12-10T04:30:00Z')), '2026-12-09', 'the day turns at midnight in New York');
  assert.equal(nyDayStart(Date.parse('2026-12-10T12:00:00Z')), dayStart);
  assert.equal(dayNumber('2026-12-08'), 1);
});

import { warmup, DEMO_HOT_IDS } from '../lib/api.mjs';
test('demo set always has a deliberately hot take; the real set is untouched', async () => {
  for (const d of ['2026-12-09T15:00:00Z', '2026-12-10T15:00:00Z', '2026-12-11T15:00:00Z', '2026-12-12T15:00:00Z']) {
    const now = Date.parse(d);
    const real = (await warmup({ now })).body.warmup, demo = (await warmup({ now, demo: true })).body.warmup;
    assert.equal(demo.length, 6);
    assert.ok(demo.some((t) => DEMO_HOT_IDS.includes(t.id)), `demo ${d} has a hot take`);
    assert.equal(new Set(demo.map((t) => t.id)).size, 6);
    assert.equal(real.filter((t, i) => demo[i].id !== t.id).length <= 1, true, 'at most one swap');
  }
});

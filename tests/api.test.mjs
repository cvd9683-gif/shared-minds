// HTTP contract tests against a running server:  BASE_URL=http://localhost:3000 npm run test:api
import { test } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const get = (p) => fetch(BASE + p).then(async (r) => ({ status: r.status, body: await r.json() }));
const post = (p, body, raw) => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ?? JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

test('GET /api/health is green and reports live/fallback modes', async () => {
  const { status, body } = await get('/api/health');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.status, 'green');
  assert.match(body.openai.mode, /^(live|partial|fallback)$/);
  assert.match(body.openai.embedding.mode, /^(live|fallback)$/);
  assert.match(body.firebase.mode, /^(live|degraded|fallback)$/);
  assert.ok(body.seeds.count >= 220);
  assert.ok(!JSON.stringify(body).match(/sk-[A-Za-z0-9]/), 'never leaks keys');
});

test('GET /api/takes returns seeds (no embeddings), user takes and the 6 warm-ups in order', async () => {
  const { status, body } = await get('/api/takes');
  assert.equal(status, 200);
  assert.ok(body.seeds.length >= 220);
  const s = body.seeds[0];
  for (const k of ['id', 'text', 'x', 'y', 'heatPercentile', 'agreeCount', 'disagreeCount', 'agreePct', 'isWarmup']) assert.ok(k in s, `seed has ${k}`);
  assert.ok(!('embedding512' in s), 'embeddings stay server-side');
  assert.deepEqual(body.warmup.map((w) => w.text), [
    'Most meetings could have been an email.',
    'Texting is better than calling, even with your closest friends.',
    'Reclining your seat on a plane is fine.',
    'A hot dog is a sandwich.',
    'The subway is the best place in New York to think.',
    'Cereal tastes better with water than milk.'
  ]);
  assert.ok(Array.isArray(body.userTakes));
});

test('POST /api/vote validates and updates counts', async () => {
  const { body: t } = await get('/api/takes');
  const w = t.warmup[3];
  assert.equal((await post('/api/vote', null, '{bad json')).status, 400);
  assert.equal((await post('/api/vote', { takeId: w.id, vote: 'yes' })).status, 400);
  assert.equal((await post('/api/vote', { takeId: 'zzz', vote: 'agree' })).status, 404);
  const r = await post('/api/vote', { takeId: w.id, vote: 'disagree', guess: 35 });
  assert.equal(r.status, 200);
  assert.equal(r.body.disagreeCount, w.disagreeCount + 1);
  assert.equal(r.body.agreeCount, w.agreeCount);
  assert.ok(r.body.agreePct > 0 && r.body.agreePct < 100);
  const { body: t2 } = await get('/api/takes');
  assert.equal(t2.warmup[3].disagreeCount, w.disagreeCount + 1, 'vote persisted');
});

test('POST /api/place validates, moderates, and places with kNN', async () => {
  assert.equal((await post('/api/place', { text: '' })).body.error, 'empty');
  assert.equal((await post('/api/place', { text: 'abc' })).body.error, 'too_short');
  assert.equal((await post('/api/place', { text: 'y'.repeat(200) })).body.error, 'too_long');
  const mod = await post('/api/place', { text: 'text me 917 555 0134 for my hot takes' });
  assert.equal(mod.status, 422);
  assert.equal(mod.body.error, 'moderated');
  const r = await post('/api/place', { text: 'Cold brew is just coffee that took a gap year.' });
  assert.equal(r.status, 200);
  assert.equal(r.body.neighbors.length, 8);
  const sims = r.body.neighbors.map((n) => n.similarity);
  assert.deepEqual(sims, [...sims].sort((a, b) => b - a), 'neighbours sorted by similarity');
  const wsum = r.body.neighbors.reduce((s, n) => s + n.weight, 0);
  assert.ok(Math.abs(wsum - 1) < 0.01, 'weights sum to 1');
  assert.ok(r.body.take.heatPercentile >= 0 && r.body.take.heatPercentile <= 100);
  const { body: t } = await get('/api/takes');
  assert.ok(t.userTakes.some((u) => u.id === r.body.take.id), 'new take shows up in /api/takes');
});

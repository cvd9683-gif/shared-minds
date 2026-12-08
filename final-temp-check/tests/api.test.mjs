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
  assert.equal(body.warmup.length, 6);
  assert.equal(body.warmup[0].text, 'Most meetings could have been an email.', 'consensus opener');
  if (body.poolSize === 0) {
    const ds = body.warmup.filter((w) => w.isDeciding);
    assert.equal(ds.length, 3, 'three of Cathy\'s deciding takes rotate into a fresh warm-up');
    assert.equal(body.warmup.filter((w) => w.isWarmup && w.warmupOrder && !w.isDeciding).length, 3);
  }
  assert.equal(body.seeds.filter((s) => s.isDeciding).length, 8, 'all 8 deciding takes are seeded');
  assert.ok(Array.isArray(body.userTakes));
});

test('POST /api/vote validates and updates counts', async () => {
  const { body: t } = await get('/api/takes');
  const w = t.warmup.find((x) => x.agreeCount > 0 && x.disagreeCount > 0); // a take with seeded votes on both sides
  assert.equal((await post('/api/vote', null, '{bad json')).status, 400);
  assert.equal((await post('/api/vote', { takeId: w.id, vote: 'yes' })).status, 400);
  assert.equal((await post('/api/vote', { takeId: 'zzz', vote: 'agree' })).status, 404);
  const r = await post('/api/vote', { takeId: w.id, vote: 'disagree', guess: 35 });
  assert.equal(r.status, 200);
  assert.equal(r.body.disagreeCount, w.disagreeCount + 1);
  assert.equal(r.body.agreeCount, w.agreeCount);
  assert.ok(r.body.agreePct > 0 && r.body.agreePct < 100);
  const { body: t2 } = await get('/api/takes');
  assert.equal([...t2.seeds, ...t2.userTakes].find((x) => x.id === w.id).disagreeCount, w.disagreeCount + 1, 'vote persisted');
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

test('GET /api/warmup only serves takes with real votes; a submission joins once it has 5', async () => {
  const placed = await post('/api/place', { text: 'Every bodega should have a reading nook.' });
  assert.equal(placed.status, 200);
  const id = placed.body.take.id;
  for (let i = 0; i < 10; i++) {
    const { status, body } = await get('/api/warmup');
    assert.equal(status, 200);
    assert.equal(body.warmup.length, 6);
    assert.equal(new Set(body.warmup.map((w) => w.id)).size, 6, 'no duplicates');
    assert.ok(body.warmup.every((w) => w.agreeCount + w.disagreeCount >= 5), 'nobody is the first to vote');
    assert.ok(!body.warmup.some((w) => w.id === id), 'a fresh submission waits for votes');
  }
  for (let i = 0; i < 5; i++) assert.equal((await post('/api/vote', { takeId: id, vote: i % 2 ? 'agree' : 'disagree' })).status, 200);
  let seen = false;
  for (let i = 0; i < 40 && !seen; i++) seen = (await get('/api/warmup')).body.warmup.some((w) => w.id === id && w.source === 'visitor');
  assert.ok(seen, 'with 5 votes it can show up in the warm-up');
  for (let i = 0; i < 10; i++) {
    const { body } = await get(`/api/warmup?exclude=${id}`);
    assert.ok(!body.warmup.some((w) => w.id === id), 'excluded for its author');
  }
});

test('GET /api/takes/[id] returns a take with live votes + neighbours, 404s unknown and 400s malformed ids', async () => {
  const bad = await post('/api/place', { text: 'Soup is a perfectly good breakfast.', prediction: 101 });
  assert.equal(bad.status, 400); assert.equal(bad.body.error, 'bad_prediction');
  const r = await post('/api/place', { text: 'Soup is a perfectly good breakfast.', prediction: 55 });
  assert.equal(r.status, 200);
  const id = r.body.take.id;
  const g = await get(`/api/takes/${id}`);
  assert.equal(g.status, 200);
  assert.equal(g.body.take.id, id);
  assert.equal(g.body.take.prediction, 55);
  assert.equal(g.body.take.votes, 0);
  assert.equal(g.body.neighbors.length, 3);
  for (const n of g.body.neighbors) for (const k of ['id', 'text', 'x', 'y', 'agreePct']) assert.ok(k in n, `neighbour has ${k}`);
  assert.ok(!JSON.stringify(g.body).includes('embedding512'));
  await post('/api/vote', { takeId: id, vote: 'disagree' });
  const g2 = await get(`/api/takes/${id}`);
  assert.equal(g2.body.take.votes, 1);
  assert.equal(g2.body.take.disagreeCount, 1);
  assert.equal((await get('/api/takes/s001')).status, 200);
  assert.equal((await get('/api/takes/zz_not_here')).status, 404);
  assert.equal((await get('/api/takes/' + encodeURIComponent('bad id!'))).status, 400);
});

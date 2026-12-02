// kNN placement of a new take onto the frozen seed map (proposal, Option 3).
import { fnv1a } from './fallback-embed.mjs';

export const DEFAULTS = { k: 8, power: 4, jitter: 0.012, push: 0.24, bound: 1.08 };

export function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

// cosine similarity; vectors are expected to be L2-normalised already
export const cosine = dot;

export function topK(vec, vecs, k = DEFAULTS.k, exclude = -1) {
  const sims = [];
  for (let i = 0; i < vecs.length; i++) {
    if (i === exclude) continue;
    sims.push({ index: i, similarity: dot(vec, vecs[i]) });
  }
  sims.sort((a, b) => b.similarity - a.similarity);
  return sims.slice(0, k);
}

export function rarityScore(neighbors) {
  const mean = neighbors.reduce((s, n) => s + n.similarity, 0) / Math.max(1, neighbors.length);
  return 1 - mean;
}

// Leave-one-out rarity score for every seed (heat reference distribution)
export function leaveOneOutScores(vecs, k = DEFAULTS.k) {
  return vecs.map((v, i) => rarityScore(topK(v, vecs, k, i)));
}

// fraction (0..100) of reference scores strictly below `value` (+ half of ties)
export function percentileOf(sortedScores, value) {
  if (!sortedScores.length) return 50;
  let lo = 0, hi = sortedScores.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sortedScores[m] < value) lo = m + 1; else hi = m; }
  let eq = lo;
  while (eq < sortedScores.length && sortedScores[eq] === value) eq++;
  const below = lo + (eq - lo) / 2;
  return Math.max(0, Math.min(100, (below / sortedScores.length) * 100));
}

export function weightsFor(neighbors, power = DEFAULTS.power) {
  const raw = neighbors.map((n) => Math.pow(Math.max(0, n.similarity), power));
  const total = raw.reduce((a, b) => a + b, 0);
  if (total <= 1e-12) return neighbors.map(() => 1 / neighbors.length);
  return raw.map((w) => w / total);
}

function seededUnit(key) {
  return fnv1a(key) / 4294967296;
}

/**
 * Place a take.
 * @param vec normalised embedding of the new take
 * @param seeds array of { x, y } aligned with `vecs`
 * @param vecs array of normalised seed embeddings
 * @param sortedLoo ascending leave-one-out scores for the seeds
 * @param opts { k, power, jitter, push, bound, key }
 */
export function placeTake(vec, seeds, vecs, sortedLoo, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const neighbors = topK(vec, vecs, o.k);
  const w = weightsFor(neighbors, o.power);
  let x = 0, y = 0, cx = 0, cy = 0;
  neighbors.forEach((n, i) => {
    const s = seeds[n.index];
    x += s.x * w[i]; y += s.y * w[i];
    cx += s.x / neighbors.length; cy += s.y / neighbors.length;
  });
  const score = rarityScore(neighbors);
  const heatPercentile = percentileOf(sortedLoo, score);
  const heat = heatPercentile / 100;

  // outward push from the neighbours' centre, proportional to heat (squared so cool takes barely move)
  let dx = x - cx, dy = y - cy;
  let len = Math.hypot(dx, dy);
  if (len < 1e-3) { dx = x; dy = y; len = Math.hypot(dx, dy); }
  if (len < 1e-3) { const a = seededUnit((o.key || '') + ':angle') * Math.PI * 2; dx = Math.cos(a); dy = Math.sin(a); len = 1; }
  const pushAmt = o.push * heat * heat;
  x += (dx / len) * pushAmt; y += (dy / len) * pushAmt;

  // tiny deterministic jitter so identical takes don't stack perfectly
  const ja = seededUnit((o.key || '') + ':j') * Math.PI * 2;
  const jr = o.jitter * (0.35 + 0.65 * seededUnit((o.key || '') + ':r'));
  x += Math.cos(ja) * jr; y += Math.sin(ja) * jr;

  x = Math.max(-o.bound, Math.min(o.bound, x));
  y = Math.max(-o.bound, Math.min(o.bound, y));
  return {
    x, y, heat, heatPercentile, rarity: score,
    neighbors: neighbors.map((n, i) => ({ index: n.index, similarity: n.similarity, weight: w[i] })),
    centroid: { x: cx, y: cy }, push: pushAmt
  };
}

export function encodeVec(vec) {
  return Buffer.from(new Float32Array(vec).buffer).toString('base64');
}
export function decodeVec(b64) {
  const buf = Buffer.from(b64, 'base64');
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4).slice();
}

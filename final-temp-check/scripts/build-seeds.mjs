#!/usr/bin/env node
// Offline seed bake: embeddings -> frozen UMAP 2D layout -> leave-one-out heat.
//   npm run build-seeds              # uses OpenAI text-embedding-3-small (512d) if OPENAI_API_KEY is set
//   npm run build-seeds -- --fallback  # force the deterministic local lexical vectors
// Writes data/seeds.json. Run once; the map is frozen after that (new takes are kNN-placed live).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UMAP } from 'umap-js';
import { fallbackEmbed, FALLBACK_SOURCE, fnv1a } from '../lib/fallback-embed.mjs';
import { openaiEmbed, hasOpenAI, OPENAI_SOURCE, EMBED_MODEL, EMBED_DIMS } from '../lib/openai.mjs';
import { leaveOneOutScores, percentileOf, encodeVec, DEFAULTS } from '../lib/placement.mjs';
import { parseUserTestFile, normText, userTestId } from '../lib/usertest.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const useOpenAI = hasOpenAI() && !args.has('--fallback');
const UMAP_SEED = 42;

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parse() {
  const src = fs.readFileSync(path.join(root, 'data/seed-takes.txt'), 'utf8');
  const rows = [];
  for (const line of src.split('\n')) {
    const l = line.trim();
    if (!l || l.startsWith('#')) continue;
    const parts = l.split('|');
    let warm = null, deciding = false;
    if (/^W\d$/.test(parts[0])) warm = Number(parts.shift().slice(1));
    else if (parts[0] === 'D') { parts.shift(); deciding = true; }
    const [topic, pct, ...rest] = parts;
    const text = rest.join('|').trim();
    if (rows.some((r) => normText(r.text) === normText(text))) continue; // dedupe
    rows.push({ topic, agreePct: Number(pct), text, warmupOrder: warm, deciding, source: 'seed' });
  }
  // User Test 1 takes: real takes from class, no invented vote counts
  const have = new Set(rows.map((r) => normText(r.text)));
  const utFile = path.join(root, 'data/user-test-takes.txt');
  const ut = fs.existsSync(utFile) ? parseUserTestFile(fs.readFileSync(utFile, 'utf8')) : [];
  for (const text of ut) if (!have.has(normText(text))) { have.add(normText(text)); rows.push({ topic: 'usertest', agreePct: null, text, warmupOrder: null, source: 'usertest' }); }
  // Internet-argument takes (data/internet-takes.txt, topic|text): no vote counts, they start at zero
  const itFile = path.join(root, 'data/internet-takes.txt');
  const it = fs.existsSync(itFile) ? fs.readFileSync(itFile, 'utf8').split('\n') : [];
  for (const line of it) {
    const l = line.trim();
    if (!l || l.startsWith('#')) continue;
    const [topic, ...rest] = l.split('|');
    const text = rest.join('|').trim();
    if (!text || have.has(normText(text))) continue;
    have.add(normText(text));
    rows.push({ topic, agreePct: null, text, warmupOrder: null, source: 'internet' });
  }
  return rows;
}

async function embedAll(texts) {
  if (!useOpenAI) return texts.map(fallbackEmbed);
  const out = [];
  for (let i = 0; i < texts.length; i += 96) {
    const batch = await openaiEmbed(texts.slice(i, i + 96));
    out.push(...batch);
    process.stdout.write(`  embedded ${out.length}/${texts.length}\r`);
  }
  process.stdout.write('\n');
  return out;
}

const cosineDistance = (a, b) => {
  let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return 1 - s;
};

const rows = parse();
console.log(`Seeds: ${rows.length} (${rows.filter((r) => r.source === 'usertest').length} from User Test 1, ${rows.filter((r) => r.source === 'internet').length} internet arguments)  embeddings: ${useOpenAI ? OPENAI_SOURCE : FALLBACK_SOURCE}`);
const vecs = await embedAll(rows.map((r) => r.text));

console.log('UMAP (cosine, nNeighbors=12, minDist=0.18, seed=42)…');
const umap = new UMAP({ nComponents: 2, nNeighbors: 12, minDist: 0.18, spread: 1.0, distanceFn: cosineDistance, random: mulberry32(UMAP_SEED) });
const coords = umap.fit(vecs.map((v) => Array.from(v)));

// normalise to roughly [-0.95, 0.95], centred on the median, aspect preserved
const med = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[s.length >> 1]; };
const mx = med(coords.map((c) => c[0])), my = med(coords.map((c) => c[1]));
let r = 0; for (const [x, y] of coords) r = Math.max(r, Math.abs(x - mx), Math.abs(y - my));
const umapNorm = coords.map(([x, y]) => [((x - mx) / r) * 0.95, ((y - my) / r) * 0.95]);
const norm = packTopics(rows, umapNorm);

// Topic regions packed into one connected blob. Each topic is a disc sized by how many takes
// it has; discs start at their UMAP centroid (so neighbouring topics stay neighbours), then are
// pulled together and pushed apart until they touch without overlapping. Inside each disc, takes
// keep their UMAP arrangement, so similar wording still sits together.
function packTopics(rows, pts) {
  const groups = new Map();
  rows.forEach((row, i) => { const k = row.topic || 'other'; (groups.get(k) || groups.set(k, []).get(k)).push(i); });
  const discs = [...groups].map(([key, idx]) => {
    const cx = idx.reduce((a, i) => a + pts[i][0], 0) / idx.length, cy = idx.reduce((a, i) => a + pts[i][1], 0) / idx.length;
    return { key, idx, cx, cy, x: cx, y: cy, r: Math.sqrt(idx.length) };
  });
  for (let it = 0; it < 600; it++) {
    for (const d of discs) { d.x *= 0.985; d.y *= 0.985; } // gravity toward the middle
    for (let a = 0; a < discs.length; a++) for (let b = a + 1; b < discs.length; b++) {
      const A = discs[a], Bd = discs[b], dx = Bd.x - A.x, dy = Bd.y - A.y, dist = Math.hypot(dx, dy) || 1e-6;
      const need = (A.r + Bd.r) * 1.02;
      if (dist < need) {
        const push = (need - dist) / 2, ux = dx / dist, uy = dy / dist;
        A.x -= ux * push; A.y -= uy * push; Bd.x += ux * push; Bd.y += uy * push;
      }
    }
  }
  const out = new Array(pts.length);
  for (const d of discs) {
    const off = d.idx.map((i) => [pts[i][0] - d.cx, pts[i][1] - d.cy]);
    const radii = off.map(([x, y]) => Math.hypot(x, y)).sort((a, b) => a - b);
    const spread = radii[Math.floor(radii.length * 0.9)] || 1;
    d.idx.forEach((i, k) => {
      let [ox, oy] = off[k];
      ox = (ox / spread) * d.r * 0.85; oy = (oy / spread) * d.r * 0.85;
      const m = Math.hypot(ox, oy);
      if (m > d.r * 0.95) { ox *= (d.r * 0.95) / m; oy *= (d.r * 0.95) / m; }
      out[i] = [d.x + ox, d.y + oy];
    });
  }
  let ext = 0; for (const [x, y] of out) ext = Math.max(ext, Math.abs(x), Math.abs(y));
  const cx = (Math.max(...out.map((p) => p[0])) + Math.min(...out.map((p) => p[0]))) / 2;
  const cy = (Math.max(...out.map((p) => p[1])) + Math.min(...out.map((p) => p[1]))) / 2;
  ext = 0; for (const [x, y] of out) ext = Math.max(ext, Math.abs(x - cx), Math.abs(y - cy));
  return out.map(([x, y]) => [((x - cx) / ext) * 0.95, ((y - cy) / ext) * 0.95]);
}

const loo = leaveOneOutScores(vecs, DEFAULTS.k);
const sorted = [...loo].sort((a, b) => a - b);

const seeds = rows.map((row, i) => {
  const h = fnv1a(row.text);
  const noVotes = row.agreePct == null; // User Test and internet takes: real votes only
  const total = noVotes ? 0 : 60 + (h % 140);
  const agree = noVotes ? 0 : Math.round((total * row.agreePct) / 100);
  return {
    id: row.source === 'usertest' ? userTestId(row.text) : row.source === 'internet' ? `n${(h >>> 0).toString(36)}` : `s${String(i + 1).padStart(3, '0')}`,
    source: row.source,
    text: row.text,
    topic: row.topic,
    embedding512: encodeVec(vecs[i]),
    x: Number(norm[i][0].toFixed(6)),
    y: Number(norm[i][1].toFixed(6)),
    looScore: Number(loo[i].toFixed(6)),
    heatPercentile: Number(percentileOf(sorted, loo[i]).toFixed(2)),
    agreeCount: agree,
    disagreeCount: total - agree,
    isWarmup: row.warmupOrder != null,
    warmupOrder: row.warmupOrder,
    isDeciding: !!row.deciding
  };
});

const out = {
  meta: {
    version: 1,
    builtAt: new Date().toISOString(),
    embeddingSource: useOpenAI ? OPENAI_SOURCE : FALLBACK_SOURCE,
    embeddingModel: useOpenAI ? EMBED_MODEL : null,
    dims: EMBED_DIMS,
    embeddingFormat: 'base64 little-endian Float32Array, L2-normalised',
    umap: { nNeighbors: 12, minDist: 0.18, metric: 'cosine', randomSeed: UMAP_SEED, library: 'umap-js' },
    layout: 'topic regions packed into one blob; UMAP arrangement kept inside each topic',
    k: DEFAULTS.k,
    looScoresSorted: sorted.map((s) => Number(s.toFixed(6))),
    count: seeds.length
  },
  seeds
};
fs.writeFileSync(path.join(root, 'data/seeds.json'), JSON.stringify(out));
console.log(`Wrote data/seeds.json (${seeds.length} seeds, ${seeds.filter((s) => s.isWarmup).length} warm-up, ${seeds.filter((s) => s.isDeciding).length} deciding).`);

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
const norm = coords.map(([x, y]) => [((x - mx) / r) * 0.95, ((y - my) / r) * 0.95]);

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
    k: DEFAULTS.k,
    looScoresSorted: sorted.map((s) => Number(s.toFixed(6))),
    count: seeds.length
  },
  seeds
};
fs.writeFileSync(path.join(root, 'data/seeds.json'), JSON.stringify(out));
console.log(`Wrote data/seeds.json (${seeds.length} seeds, ${seeds.filter((s) => s.isWarmup).length} warm-up, ${seeds.filter((s) => s.isDeciding).length} deciding).`);

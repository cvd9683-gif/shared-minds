import fs from 'node:fs';
import path from 'node:path';
import { decodeVec, leaveOneOutScores } from './placement.mjs';
import { fallbackEmbed, FALLBACK_SOURCE } from './fallback-embed.mjs';

let cache = null;
const spaces = new Map();

export function loadSeeds() {
  if (cache) return cache;
  const raw = process.env.TEMP_CHECK_SEEDS_PATH
    ? fs.readFileSync(/*turbopackIgnore: true*/ process.env.TEMP_CHECK_SEEDS_PATH, 'utf8')
    : fs.readFileSync(path.join(process.cwd(), 'data', 'seeds.json'), 'utf8');
  const json = JSON.parse(raw);
  const seeds = json.seeds.map((s) => ({ ...s, vec: decodeVec(s.embedding512) }));
  cache = { meta: json.meta, seeds };
  return cache;
}

// Returns vectors + sorted leave-one-out scores for a given embedding space.
// The baked space comes straight from seeds.json. If the runtime has to embed in a
// different space (e.g. seeds baked with OpenAI but no key at runtime), we re-embed
// the seed texts in that space lazily so kNN compares like with like.
export function getSpace(source) {
  const { meta, seeds } = loadSeeds();
  if (spaces.has(source)) return spaces.get(source);
  let vecs, sorted;
  if (source === meta.embeddingSource) {
    vecs = seeds.map((s) => s.vec);
    sorted = meta.looScoresSorted;
  } else if (source === FALLBACK_SOURCE) {
    vecs = seeds.map((s) => fallbackEmbed(s.text));
    sorted = leaveOneOutScores(vecs).sort((a, b) => a - b);
  } else {
    throw new Error(`No embedding space available for ${source}`);
  }
  const space = { source, vecs, sorted };
  spaces.set(source, space);
  return space;
}

export function publicSeed(s) {
  const { vec, embedding512, looScore, ...rest } = s;
  return rest;
}

// User Test 1 takes from data/user-test-takes.txt.
// Lines already baked into seeds.json are served from there; any new lines are placed at
// runtime with the same kNN pipeline as live submissions (deterministic per text).
import fs from 'node:fs';
import path from 'node:path';
import { loadSeeds, getSpace } from './seeds.mjs';
import { placeTake } from './placement.mjs';
import { fallbackEmbed, FALLBACK_SOURCE, fnv1a } from './fallback-embed.mjs';
import { fallbackModerate } from './moderation-fallback.mjs';
import { hasOpenAI, openaiEmbed, OPENAI_SOURCE } from './openai.mjs';

export const normText = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const userTestId = (text) => 'ut' + fnv1a(normText(text)).toString(36);

export function parseUserTestFile(src) {
  const seen = new Set();
  const out = [];
  for (const raw of String(src).split('\n')) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line || line.startsWith('#')) continue;
    if (line.length < 6 || line.length > 140) continue;
    if (fallbackModerate(line).flagged) continue;
    const n = normText(line);
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(line);
  }
  return out;
}

export function readUserTestLines() {
  try {
    const src = process.env.TEMP_CHECK_USERTEST_PATH
      ? fs.readFileSync(/*turbopackIgnore: true*/ process.env.TEMP_CHECK_USERTEST_PATH, 'utf8')
      : fs.readFileSync(path.join(process.cwd(), 'data', 'user-test-takes.txt'), 'utf8');
    return parseUserTestFile(src);
  } catch { return []; }
}

let cache = { key: null, takes: [] };

export async function getRuntimeUserTestTakes() {
  const lines = readUserTestLines();
  const { meta, seeds } = loadSeeds();
  const baked = new Set(seeds.map((s) => normText(s.text)));
  const fresh = lines.filter((l) => !baked.has(normText(l)));
  const key = fresh.join('\n');
  if (cache.key === key) return cache.takes;
  let source = FALLBACK_SOURCE, vecs = null;
  if (fresh.length && meta.embeddingSource === OPENAI_SOURCE && hasOpenAI()) {
    try { vecs = await openaiEmbed(fresh); source = OPENAI_SOURCE; } catch (e) { console.warn('[usertest] embed failed, local vectors:', e.message); }
  }
  if (!vecs) vecs = fresh.map(fallbackEmbed);
  const space = getSpace(source);
  const takes = fresh.map((text, i) => {
    const p = placeTake(vecs[i], seeds, space.vecs, space.sorted, { key: 'usertest:' + normText(text) });
    return { id: userTestId(text), text, x: +p.x.toFixed(6), y: +p.y.toFixed(6), heatPercentile: +p.heatPercentile.toFixed(2), kind: 'usertest', source: 'usertest', agreeCount: 0, disagreeCount: 0 };
  });
  cache = { key, takes };
  return takes;
}

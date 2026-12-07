// Curated 6-take warm-up sequence.
// - "Deciding" seeds (Cathy's PG controversial set, isDeciding) are always eligible: with no
//   visitor takes, 3 of them rotate in beside the classic opener + 2 classic starters; as the
//   visitor pool grows they shrink to 1 slot. Without deciding seeds: the classic 6, in order.
// - Otherwise: up to 3 (or 4, once the pool has 6+) visitor/User-Test takes, weighted toward
//   recent and under-voted ones, mixed with evenly spaced classic starters. The first classic
//   take (easy consensus) always opens; the rest run from high agreement to low agreement/rare.
import { normText } from './usertest.mjs';

export function classicIndices(n) {
  if (n <= 0) return [];
  if (n === 1) return [0];
  const out = [];
  for (let i = 0; i < n; i++) out.push(Math.round((i * 5) / (n - 1)));
  return [...new Set(out)];
}

function votes(t) { return (t.agreeCount || 0) + (t.disagreeCount || 0); }

// higher = easier consensus; the warm-up runs from high to low
export function arcKey(t) {
  const v = votes(t);
  const heat = (t.heatPercentile ?? 50) / 100;
  const est = 62 - 40 * heat; // prior for takes without enough votes: rarer takes feel spicier
  if (v >= 5) return t.agreePct ?? est;
  const w = v / 5;
  return (t.agreePct ?? est) * w + est * (1 - w);
}

export function curateWarmup({ classic, deciding = [], visitor = [], usertest = [], exclude = [], rng = Math.random, now = Date.now() }) {
  const ex = new Set(exclude);
  const classicText = new Set(classic.map((c) => normText(c.text)));
  const seen = new Set();
  const pool = [];
  const recentVisitors = [...visitor].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 40);
  for (const t of [...recentVisitors, ...usertest]) {
    const n = normText(t.text);
    if (ex.has(t.id) || classicText.has(n) || seen.has(n)) continue;
    seen.add(n);
    let w;
    if (t.source === 'visitor' || t.kind === 'user') {
      const ageH = Math.max(0, (now - (t.createdAt || now)) / 3.6e6);
      w = 1 + 2 * Math.exp(-ageH / 12);
    } else w = 1.4;
    w *= 1 + 1 / (1 + votes(t) / 5); // under-voted takes need votes
    pool.push({ t, w });
  }
  const tag = (t, source) => ({ ...t, source, isWarmup: true });
  const decide = [];
  for (const t of deciding) {
    const n = normText(t.text);
    if (ex.has(t.id) || classicText.has(n) || seen.has(n)) continue;
    seen.add(n);
    decide.push(t);
  }
  if (!pool.length && !decide.length) return classic.map((c, i) => ({ ...tag(c, 'seed'), warmupOrder: i + 1 }));

  const slots = Math.min(pool.length, pool.length >= 6 ? 4 : 3);
  const dSlots = Math.min(decide.length, Math.max(1, 3 - slots), 5 - slots);
  const dBag = [...decide], dPicked = [];
  for (let s = 0; s < dSlots; s++) dPicked.push(dBag.splice(Math.floor(rng() * dBag.length), 1)[0]);
  const picked = [];
  const bag = [...pool];
  for (let s = 0; s < slots; s++) {
    const total = bag.reduce((a, b) => a + b.w, 0);
    let r = rng() * total, k = 0;
    while (k < bag.length - 1 && r > bag[k].w) { r -= bag[k].w; k++; }
    picked.push(bag.splice(k, 1)[0].t);
  }
  const starters = classicIndices(6 - slots - dSlots).map((i) => classic[i]);
  const [opener, ...restClassic] = starters;
  const rest = [
    ...restClassic.map((c) => tag(c, 'seed')),
    ...dPicked.map((t) => ({ ...tag(t, 'seed'), deciding: true })),
    ...picked.map((t) => tag(t, t.source === 'usertest' || t.kind === 'usertest' ? 'usertest' : 'visitor'))
  ].sort((a, b) => arcKey(b) - arcKey(a));
  return [tag(opener, 'seed'), ...rest].map((t, i) => ({ ...t, warmupOrder: i + 1 }));
}

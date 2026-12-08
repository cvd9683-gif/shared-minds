// Curated 6-take warm-up sequence. Every take but one already has real opinions on it, so each
// reveal shows a real split; exactly one is NEW (under 5 votes) so new takes still collect votes.
// - The NEW slot: a visitor/User Test take with under 5 votes (recent and least-voted first);
//   if there is none, an internet-argument take.
// - Up to 2 visitor/User Test takes that already have 5+ votes.
// - "Deciding" seeds (Cathy's PG controversial set, isDeciding) fill up to 3 slots.
// - Classic starters fill the rest. The first classic take (easy consensus) always opens; the rest
//   run from high agreement to low agreement/rare. Without any of the above: the classic 6.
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

export const NEW_SLOTS = 1;

export function curateWarmup({ classic, deciding = [], visitor = [], usertest = [], exclude = [], rng = Math.random, now = Date.now() }) {
  const ex = new Set(exclude);
  const classicText = new Set(classic.map((c) => normText(c.text)));
  const seen = new Set();
  const voted = [], fresh = [], net = [];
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
    if (t.source === 'internet') net.push({ t, w });
    else if (votes(t) >= 5) voted.push({ t, w });
    else fresh.push({ t, w: w * (1 + 1 / (1 + votes(t))) }); // fewest votes first
  }
  const tag = (t, source) => ({ ...t, source, isWarmup: true });
  const decide = [];
  for (const t of deciding) {
    const n = normText(t.text);
    if (ex.has(t.id) || classicText.has(n) || seen.has(n)) continue;
    seen.add(n);
    decide.push(t);
  }
  if (!voted.length && !fresh.length && !decide.length && !net.length) return classic.map((c, i) => ({ ...tag(c, 'seed'), warmupOrder: i + 1 }));

  const draw = (bag) => {
    const total = bag.reduce((a, b) => a + b.w, 0);
    let r = rng() * total, k = 0;
    while (k < bag.length - 1 && r > bag[k].w) { r -= bag[k].w; k++; }
    return bag.splice(k, 1)[0].t;
  };
  const newBag = fresh.length ? fresh : net;
  const newPicked = [];
  const nNew = Math.min(NEW_SLOTS, newBag.length), nVoted = Math.min(voted.length, 2);
  for (let s = 0; s < nNew; s++) newPicked.push({ ...draw(newBag), isNew: true });
  const vPicked = [];
  for (let s = 0; s < nVoted; s++) vPicked.push(draw(voted));
  const room = 5 - newPicked.length - vPicked.length; // slots after the opener
  const dSlots = Math.min(decide.length, 3, room);
  const dBag = [...decide], dPicked = [];
  for (let s = 0; s < dSlots; s++) dPicked.push(dBag.splice(Math.floor(rng() * dBag.length), 1)[0]);
  const starters = classicIndices(1 + room - dSlots).map((i) => classic[i]);
  const [opener, ...restClassic] = starters;
  const src = (t) => (t.source === 'internet' ? 'seed' : t.source === 'usertest' || t.kind === 'usertest' ? 'usertest' : 'visitor');
  const rest = [
    ...restClassic.map((c) => tag(c, 'seed')),
    ...dPicked.map((t) => ({ ...tag(t, 'seed'), deciding: true })),
    ...vPicked.map((t) => tag(t, src(t))),
    ...newPicked.map((t) => tag(t, src(t)))
  ].sort((a, b) => arcKey(b) - arcKey(a));
  return [tag(opener, 'seed'), ...rest].map((t, i) => ({ ...t, warmupOrder: i + 1 }));
}

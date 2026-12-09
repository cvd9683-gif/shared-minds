// The daily Temp Check: one set of 6 takes per day, the same for everyone, like a daily puzzle.
// - The day turns at midnight New York time (the class is in New York).
// - The set is picked once, deterministically from the date, then frozen in the store for the day.
// - Up to 2 slots go to takes written by players on earlier days that already have 5+ votes
//   (newest first), so what people write cycles into upcoming days without anyone being the
//   first voter. The rest are seeded takes with real votes, spread from consensus to rare.
// - Nothing featured in the last 7 days comes back.
import { arcKey } from './warmup.mjs';
import { normText } from './usertest.mjs';

export const DAILY_TZ = 'America/New_York';
export const LAUNCH_DAY = '2026-12-08';
export const DAILY_SIZE = 6;
export const MIN_VOTES = 5;

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: DAILY_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
function nyParts(ts) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}
export function nyDay(ts = Date.now()) {
  const p = nyParts(ts);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}
// the UTC timestamp of midnight in New York on the day containing ts
export function nyDayStart(ts = Date.now()) {
  const p = nyParts(ts);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  const offset = asUtc - Math.floor(ts / 1000) * 1000;
  return Date.UTC(p.y, p.m - 1, p.d) - offset;
}
export const dayNumber = (day) => Math.round((Date.parse(day) - Date.parse(LAUNCH_DAY)) / 864e5) + 1;

function seeded(str) {
  let h = 2166136261;
  for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  let s = h >>> 0 || 1;
  return () => { s = (Math.imul(s ^ (s >>> 15), 1 | s) + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 7), 61 | t) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const votesOf = (t) => (t.agreeCount || 0) + (t.disagreeCount || 0);
const pct = (t) => (t.agreePct ?? (votesOf(t) ? (t.agreeCount / votesOf(t)) * 100 : 50));

export function pickDaily({ day, seeds, players = [], recent = new Set(), recentText = new Set(), dayStart = Infinity }) {
  const rng = seeded(`temp-check:${day}`);
  const ok = (t) => votesOf(t) >= MIN_VOTES && !recent.has(t.id) && !recentText.has(normText(t.text));
  const taken = new Set();
  const seenText = new Set();
  const fromPlayers = players
    .filter((t) => ok(t) && (t.createdAt || 0) < dayStart)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .filter((t) => { const n = normText(t.text); if (seenText.has(n)) return false; seenText.add(n); return true; })
    .slice(0, 2);
  fromPlayers.forEach((t) => taken.add(t.id));
  let pool = seeds.filter((t) => ok(t) && !taken.has(t.id));
  if (pool.length < DAILY_SIZE) pool = seeds.filter((t) => votesOf(t) >= MIN_VOTES && !taken.has(t.id)); // tiny maps: allow repeats
  const draw = (arr) => { const t = arr[Math.floor(rng() * arr.length)]; taken.add(t.id); return t; };
  const free = (f) => pool.filter((t) => !taken.has(t.id) && f(t));
  const openers = free((t) => pct(t) >= 70);
  const opener = draw(openers.length ? openers : free(() => true));
  // spread the rest from easy agreement to rare: one from each band, then anything
  const bands = [(t) => pct(t) >= 50 && pct(t) < 70, (t) => pct(t) >= 30 && pct(t) < 50, (t) => pct(t) < 30, (t) => pct(t) >= 70];
  const rest = [...fromPlayers];
  for (let b = 0; rest.length < DAILY_SIZE - 1; b++) {
    const cands = b < bands.length * 2 ? free(bands[b % bands.length]) : free(() => true);
    if (cands.length) rest.push(draw(cands));
    if (b > 40) break;
  }
  return [opener, ...rest.sort((a, b) => arcKey(b) - arcKey(a))];
}

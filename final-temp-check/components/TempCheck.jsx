'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ThermalMap, fmtCoord } from './thermal-map.js';
import { computePath } from '../lib/path.mjs';
import { heatColor, setLook } from './palette.js';
import { RUN_KEY, serializeRun, parseRun } from '../lib/temperature.mjs';
import { TIERS, TOO_CLEVER, VOTES_FOR_CROWD, TOPICS, TOPIC_KEYS, PROMPT_EXAMPLES, standOut, tierFor, votesOf, isNewKind } from '../lib/standout.mjs';
import Legend from './Legend.jsx';

const MAX_LEN = 140;
const isMobile = () => typeof window !== 'undefined' && window.innerWidth < 760;

function readRun() { try { return parseRun(localStorage.getItem(RUN_KEY)); } catch { return null; } }
const readList = (k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; } };
const myIds = () => readList('tc-mine');
const votedIds = () => readList('tc-voted');
// One play a day, like a daily puzzle: the day you last started the 6 votes is kept in a cookie
// (tc_played) and in localStorage. It turns over at your own midnight.
const localDay = (ts = Date.now()) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const nextLocalMidnight = () => { const d = new Date(); d.setHours(24, 0, 0, 0); return d.getTime(); };
function readPlayed() {
  try { const m = document.cookie.match(/(?:^|;\s*)tc_played=([0-9-]{10})/); return m ? m[1] : localStorage.getItem('tc-played'); } catch { return null; }
}
function markPlayed() {
  const day = localDay();
  try { localStorage.setItem('tc-played', day); } catch {}
  try { document.cookie = `tc_played=${day}; Path=/; Max-Age=${2 * 86400}; SameSite=Lax`; } catch {}
  return day;
}
function clearPlayed() {
  try { localStorage.removeItem('tc-played'); } catch {}
  try { document.cookie = 'tc_played=; Path=/; Max-Age=0; SameSite=Lax'; } catch {}
}
function fmtWait(at) {
  const total = Math.ceil(Math.max(0, at - Date.now()) / 6e4);
  const h = Math.floor(total / 60), m = total % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}
// Your temperature: how alone you were across today's votes. For each vote, the share of people
// who voted the other way; averaged, that is your reading on the same 0–100° scale as a take.
const ME_KEY = 'tc-me';
function readingOf(results) {
  if (!results.length) return null;
  const rows = results.map((r) => {
    const side = r.choice === 'agree' ? r.agreeCount : r.total - r.agreeCount;
    return { ...r, side, pct: r.total ? Math.round((side / r.total) * 100) : 100 };
  });
  const deg = Math.round(rows.reduce((a, r) => a + (100 - r.pct), 0) / rows.length);
  return {
    deg, n: rows.length,
    minority: rows.filter((r) => r.side * 2 < r.total).length,
    loneliest: rows.reduce((a, r) => (r.pct < a.pct ? r : a)),
    rows
  };
}
const ME_COPY = {
  room: 'You agree with the room almost every time.',
  luke: 'Mostly with the crowd, with a few opinions of your own.',
  hot: 'You split from the room more often than most.',
  scorch: 'Almost nobody votes the way you do.'
};
const readMe = () => { try { return JSON.parse(localStorage.getItem(ME_KEY) || 'null'); } catch { return null; } };
// today's six votes, kept so the results card can be reopened all day
const DAY_KEY = 'tc-day';
const readDay = () => { try { const d = JSON.parse(localStorage.getItem(DAY_KEY) || 'null'); return d && d.day === localDay() && Array.isArray(d.rows) ? d : null; } catch { return null; } };
// the text you send a friend: your reading, then each take with how you voted
const TIER_EMOJI = { room: '\u{1F7EA}', luke: '\u{1F7E6}', hot: '\u{1F7E8}', scorch: '\u{1F7E5}' };
const clip = (t, n = 56) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}\u2026` : t);
function shareText({ reading, rank, dayNo, url }) {
  const tier = tierFor(reading.deg);
  const lines = reading.rows.map((r) => `${TIER_EMOJI[tierFor(100 - r.pct).key] || '\u2B1C'} ${r.choice === 'agree' ? 'Agreed' : 'Disagreed'}: ${clip(r.text)}`);
  return [
    `Temp Check${dayNo ? ` #${dayNo}` : ''} \u{1F321}\uFE0F`,
    `I run ${tier.name} \u00B7 ${reading.deg}\u00B0`,
    rank != null ? `Hotter than ${rank}% of the room` : null,
    '',
    ...lines,
    '',
    'What did you think?',
    url
  ].filter((l) => l !== null).join('\n');
}
const tzParam = () => `tz=${new Date().getTimezoneOffset()}`;
const readChoices = () => { try { return JSON.parse(localStorage.getItem('tc-choice') || '{}') || {}; } catch { return {}; } };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// "With the majority." etc. for the side you are on (null under 5 votes: 1 of 1 is not a majority).
function standOf(side, total) {
  if (total < VOTES_FOR_CROWD) return null;
  return side * 2 > total ? 'With the majority.' : side * 2 < total ? 'In the minority.' : 'Right in the middle.';
}

// Counts up to a number once, in step with the flock filling in.
function useCountUp(target, ms = 900, delay = 0) {
  const [v, setV] = useState(0);
  useEffect(() => {
    if (typeof window !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches) { setV(target); return; }
    let raf, t0;
    const tick = (now) => {
      t0 ??= now + delay;
      const k = Math.max(0, Math.min(1, (now - t0) / ms));
      setV(Math.round(target * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms, delay]);
  return v;
}

// The thermometer: the mercury springs up to the take's reading and each tier lights as it
// passes. A take can go off the scale (the joke tier): the mercury pins at the top and the
// reading flips to 100+.
const reducedMotion = () => typeof window !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
// Under 5 votes the reading is mostly the map, so it is shown as an early read: faint mercury,
// no big number, and "Leaning …" instead of a confident tier.
function Thermometer({ value, votes = 0, broke = false, delay = 250, cap = null }) {
  const early = !broke && votes < VOTES_FOR_CROWD;
  const target = broke ? 104 : Math.max(0, Math.min(100, value));
  const [lvl, setLvl] = useState(0);
  useEffect(() => {
    if (reducedMotion()) { setLvl(target); return; }
    let raf, t0, x = 0, v = 0;
    const tick = (now) => {
      t0 ??= now;
      if (now - t0 > delay) {
        v = (v + (target - x) * 0.022) * (broke ? 0.9 : 0.86);
        x += v;
        if (Math.abs(v) < 0.01 && Math.abs(target - x) < 0.05) { setLvl(target); return; }
        setLvl(x);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, broke, delay]);
  const shown = Math.max(0, Math.min(100, lvl));
  const offScale = broke && lvl >= 100;
  const tier = offScale ? TOO_CLEVER : tierFor(shown);
  return (
    <div className={`thermo tier-${tier.key}${offScale ? ' off-scale' : ''}${early ? ' early' : ''}`} style={{ '--lvl': shown / 100 }}>
      <div className="thermo-glass" aria-hidden="true">
        <div className="thermo-tube"><i className="thermo-fill" /></div>
        <div className="thermo-bulb" />
      </div>
      <ol className="thermo-scale" aria-hidden="true">
        {TIERS.map((t) => (
          <li key={t.key} className={`tier-${t.key}${shown >= t.min && lvl > 0.5 ? ' on' : ''}${t.key === tier.key ? ' here' : ''}`} style={{ bottom: `${t.min + 12.5}%` }}>{t.short}</li>
        ))}
      </ol>
      {early ? (
        <div className="thermo-read" role="img" aria-label={`Early read, ${votes} ${votes === 1 ? 'vote' : 'votes'}: leaning ${tierFor(target).name}`}>
          <span className="early-tag mono">EARLY READ · {votes ? `${votes} ${votes === 1 ? 'VOTE' : 'VOTES'}` : 'NO VOTES YET'}</span>
          <div className="tier-name">Leaning {tier.name.toLowerCase()}</div>
        </div>
      ) : (
        <div className="thermo-read" role="img" aria-label={`${Math.round(Math.min(100, target))} degrees: ${broke ? TOO_CLEVER.name : tierFor(target).name}`}>
          <b className="mono">{Math.round(shown)}{offScale && <em>+</em>}<span>°</span></b>
          <span className="thermo-cap mono">{cap ?? `${Math.round(Math.min(100, shown))}% DISAGREE`}</span>
          <div className="tier-name">{tier.name}</div>
        </div>
      )}
    </div>
  );
}

// The split: how the room actually voted, as one bar. Agree runs cool, disagree runs hot (the same
// direction as the thermometer). Your side, when you voted, is the bright one and is marked YOU.
function Split({ agree = 0, disagree = 0, side = null, className = '' }) {
  const n = agree + disagree;
  const [on, setOn] = useState(false);
  useEffect(() => { const id = requestAnimationFrame(() => setOn(true)); return () => cancelAnimationFrame(id); }, []);
  if (!n) return null;
  const pa = Math.round((agree / n) * 100);
  return (
    <div className={`split${side ? ' has-side' : ''} ${className}`} role="img" aria-label={`${agree} agree, ${disagree} disagree${side ? `; you ${side}d` : ''}`}>
      <div className="split-bar" aria-hidden="true">
        <i className={`a${side === 'agree' ? ' you' : ''}`} style={{ width: on ? `${pa}%` : '50%' }} />
        <i className={`d${side === 'disagree' ? ' you' : ''}`} style={{ width: on ? `${100 - pa}%` : '50%' }} />
      </div>
      <div className="split-legend mono" aria-hidden="true">
        <span className={side === 'agree' ? 'you' : ''}>{side === 'agree' && <em>YOU · </em>}AGREE {agree} <small>{pa}%</small></span>
        <span className={side === 'disagree' ? 'you' : ''}>{side === 'disagree' && <em>YOU · </em>}DISAGREE {disagree} <small>{100 - pa}%</small></span>
      </div>
    </div>
  );
}

// Where you stand: count the people on your side of the vote (your vote included), and say
// whether that is the majority. The degrees above are the share who disagree.
// Your reading on one vote: the share of people who voted the other way from you. Agreeing with
// what everyone thinks is room temp; standing almost alone is scorching. Your temperature for the
// day is the average of these, so every reveal moves your score.
const YOU_COPY = {
  room: 'Room temp for you. Most people voted the same way.',
  luke: 'Lukewarm for you. You had plenty of company.',
  hot: 'Hot for you. More people went the other way.',
  scorch: 'Scorching for you. Almost nobody voted like you.'
};
const heatOfVote = (side, total) => (total ? 100 - Math.round((side / total) * 100) : 0);
// How your day's temperature ranks against the room: simulate people voting on the same six takes
// with the splits they actually got, and count how many come out cooler than you.
function hotterThan(rows, deg) {
  let seed = 20261208;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const N = 4000;
  let below = 0, ties = 0;
  for (let k = 0; k < N; k++) {
    let sum = 0;
    for (const r of rows) {
      const pa = r.total ? r.agreeCount / r.total : 0.5;
      sum += 100 - Math.round((rnd() < pa ? pa : 1 - pa) * 100);
    }
    const d = Math.round(sum / rows.length);
    if (d < deg) below++; else if (d === deg) ties++;
  }
  return Math.round(((below + ties / 2) / N) * 100);
}

function VoteReveal({ reveal, last, lastLabel, onNext }) {
  const agreed = reveal.choice === 'agree';
  const side = agreed ? reveal.agreeCount : reveal.total - reveal.agreeCount;
  const shown = useCountUp(side, 900, 120);
  const stand = standOf(side, reveal.total);
  const heat = heatOfVote(side, reveal.total);
  return (
    <div className="reveal" aria-live="polite">
      <span className="micro reveal-label">YOUR READING ON THIS ONE</span>
      <Thermometer value={heat} votes={99} cap={`${heat}% VOTED THE OTHER WAY`} />
      <Split className="stagger s1" agree={reveal.agreeCount} disagree={reveal.total - reveal.agreeCount} side={reveal.choice} />
      <p className="count-line stagger s1">{stand && <><strong>{stand}</strong> </>}<b className="mono">{shown}</b> of {reveal.total} {agreed ? 'agreed' : 'disagreed'}, like you.</p>
      <p className="tier-line stagger s2">{YOU_COPY[tierFor(heat).key]}</p>
      <button className="btn primary wide stagger s3" onClick={onNext} autoFocus>{last ? lastLabel : 'Next take'}<span className="arrow">→</span></button>
    </div>
  );
}

export default function TempCheck() {
  const canvasRef = useRef(null);
  const mapRef = useRef(null);
  const selectRef = useRef(null);
  const panelRef = useRef(null);
  const readoutRef = useRef(null);
  const swatchRef = useRef(null);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [phase, setPhase] = useState('boot');
  const [idx, setIdx] = useState(0);
  const [voting, setVoting] = useState(false);
  const [reveal, setReveal] = useState(null);
  const [votes, setVotes] = useState({});
  const [draft, setDraft] = useState('');
  const [topic, setTopic] = useState('food');
  const [dropStep, setDropStep] = useState('write'); // write -> predict
  const [placeError, setPlaceError] = useState(null);
  const [run, setRun] = useState(null);         // my one-shot run (localStorage)
  const [focusId, setFocusId] = useState(null); // take shown in the landing card
  const [status, setStatus] = useState(null);   // live { take, neighbors } for focusId
  const [statusError, setStatusError] = useState(null);
  const [fresh, setFresh] = useState(false);    // landed this session
  const [showCard, setShowCard] = useState(true);
  const [results, setResults] = useState([]);   // today's 6 votes, as revealed
  const [me, setMe] = useState(null);           // { day, deg, minority, n } saved after the last vote
  const [choices, setChoices] = useState({});   // how this browser voted, by take id
  const [hover, setHover] = useState(null);
  const [warmSeq, setWarmSeq] = useState(null);
  const [blind, setBlind] = useState(false);
  const [starting, setStarting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState('');
  const [mine, setMine] = useState(null);       // { takes, canAdd, nextAt } for this anonymous cookie
  const [newBy, setNewBy] = useState({});       // new votes per take since the last visit
  const [, setTick] = useState(0);

  const warmup = warmSeq || data?.warmup || [];
  const dataReady = Boolean(data);
  const current = warmup[idx];
  const mineIds = useMemo(() => new Set((mine?.takes || []).map((t) => t.id)), [mine]);
  const owner = Boolean(focusId && (mineIds.has(focusId) || run?.take.id === focusId));
  const [played, setPlayed] = useState(null);   // the local day of your last play (cookie)
  const [demo, setDemo] = useState(false);      // ?demo=1: no daily limit, votes not saved (for presenting)
  const today = localDay();
  const playedToday = !demo && played === today;
  const runToday = Boolean(run && localDay(run.createdAt) === today);
  const ownToday = runToday ? run.take : null;
  const canAdd = demo || ((mine ? mine.canAdd : true) && !runToday); // one take a day
  const myTakeId = run?.take.id || mine?.takes[0]?.id || null;
  const needsTake = canAdd && !runToday; // today's take not added yet: your temperature waits for it
  const dayNo = warmup[0]?.dayNo || data?.warmup?.[0]?.dayNo || null;

  // My Takes for this browser, plus how many votes arrived since the last look
  const loadMine = useCallback(async () => {
    try {
      const r = await fetch(`/api/mine?ids=${encodeURIComponent(myIds().join(','))}&${tzParam()}`, { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw new Error();
      let seen = {};
      try { seen = JSON.parse(localStorage.getItem('tc-seen') || '{}'); } catch {}
      const fresh = {};
      for (const t of j.takes) if (seen[t.id] != null && t.votes > seen[t.id]) fresh[t.id] = t.votes - seen[t.id];
      setNewBy(fresh);
      try { localStorage.setItem('tc-seen', JSON.stringify(Object.fromEntries(j.takes.map((t) => [t.id, t.votes])))); } catch {}
      setMine(j);
      return j;
    } catch { return null; }
  }, []);

  // ---- boot: ?reset=1, ?take=<id>, returning visitor ----
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setBlind(q.get('blind') === '1');
    setOrigin(window.location.origin);
    setTopic(TOPIC_KEYS[Math.floor(Math.random() * TOPIC_KEYS.length)]);
    const reset = q.get('reset') === '1';
    if (reset) {
      try { for (const k of [RUN_KEY, 'tc-mine', 'tc-voted', 'tc-seen', 'tc-choice', ME_KEY, DAY_KEY]) localStorage.removeItem(k); } catch {}
      q.delete('reset');
      const qs = q.toString();
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''));
    }
    if (q.get('demo') === '1') { try { localStorage.setItem('tc-demo', '1'); } catch {} }
    if (q.get('demo') === '0') { try { localStorage.removeItem('tc-demo'); } catch {} }
    if (q.has('demo')) { q.delete('demo'); const qs = q.toString(); window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '')); }
    let isDemo = false; try { isDemo = localStorage.getItem('tc-demo') === '1'; } catch {}
    setDemo(isDemo);
    // every demo visit starts from a clean slate
    if (isDemo) for (const k of [RUN_KEY, 'tc-voted', 'tc-choice', ME_KEY, DAY_KEY]) { try { localStorage.removeItem(k); } catch {} }
    const r = readRun();
    setRun(r);
    setChoices(readChoices());
    setMe(readMe());
    const d = isDemo ? null : readDay();
    if (d) { setResults(d.rows); setVotes(Object.fromEntries(d.rows.map((x) => [x.id, x.choice]))); }
    if (reset) clearPlayed();
    setPlayed(readPlayed());
    const t = q.get('take');
    (async () => {
      if (reset) await fetch('/api/mine', { method: 'DELETE' }).catch(() => {});
      const j = await loadMine();
      if (t && /^[A-Za-z0-9_-]{1,40}$/.test(t)) { setFocusId(t); setPhase('landed'); }
      else if (isDemo) setPhase('intro');
      else if (j?.takes.length) setPhase('mine');
      else if (r) { setFocusId(r.take.id); setPhase('landed'); }
      else setPhase('intro');
    })();
  }, [loadMine]);

  // keep live vote counts and the unlock countdown fresh while My Takes is open
  useEffect(() => {
    if (phase !== 'mine') return;
    const id = setInterval(() => { setTick((n) => n + 1); if (document.visibilityState === 'visible') loadMine(); }, 30000);
    return () => clearInterval(id);
  }, [phase, loadMine]);

  // ---- data ----
  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/takes?exclude=${encodeURIComponent(myIds().join(','))}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setData(await r.json());
      setLoadError(null);
    } catch (e) { setLoadError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 20000);
    return () => clearInterval(id);
  }, [load]);

  // live status for the focused take ("Your take so far: X votes · Y% agreed")
  const loadStatus = useCallback(async (id) => {
    try {
      const r = await fetch(`/api/takes/${encodeURIComponent(id)}`, { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw Object.assign(new Error(j.message || `HTTP ${r.status}`), { code: r.status });
      setStatus(j); setStatusError(null);
    } catch (e) { setStatusError(e.code === 404 ? 'missing' : 'network'); }
  }, []);
  useEffect(() => {
    if (!focusId) return;
    loadStatus(focusId);
    const t = setInterval(() => { if (document.visibilityState === 'visible') loadStatus(focusId); }, 15000);
    return () => clearInterval(t);
  }, [focusId, loadStatus]);

  const begin = async () => {
    if (!demo && readPlayed() === localDay()) { setPlayed(localDay()); return; }
    setStarting(true);
    setReveal(null); setVotes({}); setResults([]);
    try {
      const exclude = demo ? myIds() : [...myIds(), ...votedIds().slice(-40)].slice(-50);
      const r = await fetch(`/api/warmup?exclude=${encodeURIComponent(exclude.join(','))}`, { cache: 'no-store' });
      const j = await r.json();
      if (r.ok && j.warmup?.length) setWarmSeq(j.warmup); else setWarmSeq(data?.warmup || null);
    } catch { setWarmSeq(data?.warmup || null); }
    setStarting(false);
    setPlayed(markPlayed());
    setIdx(0);
    setPhase('warmup');
  };

  // the take the landing card is about (live status first, then my local run record)
  const focusTake = useMemo(() => {
    if (status?.take && status.take.id === focusId) return status.take;
    const m = mine?.takes.find((t) => t.id === focusId);
    if (m) return m;
    if (run?.take.id === focusId) return { ...run.take, kind: 'user', agreeCount: 0, disagreeCount: 0, agreePct: null, votes: null };
    const d = data && [...data.seeds, ...data.userTakes].find((t) => t.id === focusId);
    return d || null;
  }, [status, focusId, mine, run, data]);
  const focusNeighbors = useMemo(() => {
    if (status?.take?.id === focusId && status.neighbors?.length) return status.neighbors;
    return run?.take.id === focusId ? run.neighbors : [];
  }, [status, focusId, run]);

  const allTakes = useMemo(() => {
    if (!data) return [];
    const list = [...data.seeds, ...data.userTakes];
    for (const w of warmSeq || []) if (!list.some((t) => t.id === w.id)) list.push(w);
    for (const t of mine?.takes || []) if (!list.some((x) => x.id === t.id)) list.push(t);
    if (focusTake && !list.some((t) => t.id === focusTake.id)) list.push({ ...focusTake, kind: 'user' });
    return list.map((t) => (mineIds.has(t.id) || run?.take.id === t.id ? { ...t, mine: true } : t));
  }, [data, focusTake, warmSeq, mine, mineIds, run]);

  // ---- map ----
  useEffect(() => {
    setLook(new URLSearchParams(window.location.search).get('look'));
    const m = new ThermalMap(canvasRef.current, {
      onHover: (h) => setHover(h),
      onSelect: (t) => selectRef.current?.(t),
      onPointerWorld: (x, y, z, heat) => {
        if (readoutRef.current) readoutRef.current.textContent = `X ${fmtCoord(x)}   Y ${fmtCoord(y)}   ${heat == null ? 'EMPTY' : tierFor(heat * 100).short}   Z ${z.toFixed(2)}`;
        if (swatchRef.current) swatchRef.current.style.background = heat == null ? 'transparent' : heatColor(heat);
      },
      getAvoid: () => {
        const cr = canvasRef.current.getBoundingClientRect();
        return [...document.querySelectorAll('.panel, .legend, .controls, .brand, .steps, .dock, .count')].map((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.left - cr.left, y: r.top - cr.top, w: r.width, h: r.height };
        }).filter((r) => r.w > 0 && r.h > 0);
      }
    });
    mapRef.current = m;
    if (typeof window !== 'undefined') window.__tempcheck = m; // for QA/debug
    return () => m.destroy();
  }, []);

  useEffect(() => { if (allTakes.length) mapRef.current?.setTakes(allTakes); }, [allTakes]);
  useEffect(() => { mapRef.current?.setMode(phase); }, [phase]);

  const panelLeader = useCallback(() => {
    const el = panelRef.current, c = canvasRef.current;
    if (!el || !c) return null;
    const r = el.getBoundingClientRect(), cr = c.getBoundingClientRect();
    const q = el.querySelector('.take-text');
    const qr = q ? q.getBoundingClientRect() : r;
    return isMobile() ? { x: r.left + r.width / 2 - cr.left, y: r.top - cr.top } : { x: r.right - cr.left, y: qr.top + Math.min(qr.height, 60) / 2 - cr.top };
  }, []);

  // ---- camera + focus for intro / warm-up / drop ----
  const revealed = Boolean(reveal);
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !dataReady) return;
    const mobile = isMobile();
    const sx = mobile ? m.w * 0.5 : Math.max(m.w * 0.64, 560);
    const at = (w) => m.byId?.get(w.id) || w;
    // the line your votes draw: agree pulls you toward a take, disagree pushes you away
    const trail = (upto, own = null) => computePath(warmup.slice(0, upto).map(at), votes, own);
    if (phase === 'warmup' && current) {
      if (!revealed) {
        // blind: nothing gives the next take away. The camera eases back from where you just were.
        m.setFocus(null);
        if (idx === 0) { m.setPath(null); m.flyTo(0, 0, mobile ? 0.92 : 1.04, { screenX: sx, screenY: mobile ? m.h * 0.27 : m.h * 0.5, duration: 1300 }); }
        else { const prev = at(warmup[idx - 1]); m.flyTo(prev.x, prev.y, mobile ? 1.3 : 1.5, { screenX: sx, screenY: mobile ? m.h * 0.2 : m.h * 0.5, duration: 1100 }); }
      } else {
        // after the vote: travel to the take (pull back, dive in) and extend your line to it
        const t = at(current);
        m.setPath(trail(idx + 1)); m.showFullPath();
        m.travelTo(t.x, t.y, mobile ? 2.4 : 2.9, { screenX: sx, screenY: mobile ? m.h * 0.2 : m.h * 0.48, duration: 1900, lift: idx === 0 ? 1.2 : 2 });
        const id = setTimeout(() => m.setFocus(t, panelLeader()), 900);
        return () => clearTimeout(id);
      }
    } else if (phase === 'me') {
      // the whole day's line, framed beside your reading
      m.setFocus(null);
      const steps = trail(warmup.length, ownToday ? at(ownToday) : null);
      m.setPath(steps); m.showFullPath();
      fitRoute();
    } else if (phase === 'intro') {
      m.setFocus(null);
      m.flyTo(0, 0, 1.02, { screenX: mobile ? m.w * 0.5 : m.w * 0.6, duration: 1600 });
    } else if (phase === 'mine') {
      m.setFocus(null);
      const pts = (mine?.takes || []).map((t) => m.byId?.get(t.id) || t);
      if (pts.length) m.fitPoints(pts, mobile ? { x0: 0.12, x1: 0.88, y0: 0.1, y1: 0.3 } : { x0: 0.5, x1: 0.9, y0: 0.2, y1: 0.8 }, 2.2, 1500);
    } else if (phase === 'drop' || phase === 'placing') {
      m.setFocus(null); m.setPath(null);
      m.fitPoints(warmup.map((w) => m.byId?.get(w.id) || w), mobile ? { x0: 0.08, x1: 0.92, y0: 0.08, y1: 0.3 } : { x0: 0.46, x1: 0.94, y0: 0.14, y1: 0.86 }, 1.6);
    } else m.setFocus(null);
  }, [phase, idx, dataReady, current?.id, revealed, panelLeader, mine?.takes.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onResize = () => { if (phase === 'warmup' && revealed) mapRef.current?.setLeader(panelLeader()); };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [phase, revealed, panelLeader]);
  useEffect(() => {
    if (phase !== 'warmup' || !revealed) return;
    const id = requestAnimationFrame(() => mapRef.current?.setLeader(panelLeader()));
    return () => cancelAnimationFrame(id);
  }, [reveal, phase, revealed, panelLeader]);

  // ---- Step 3: zoom-in landing reveal (your take, or any take you tap on the map) ----
  const pathSteps = useMemo(() => (run?.steps?.length > 1 ? run.steps : null), [run]);
  const landingKey = phase === 'landed' || phase === 'explore' ? focusTake?.id || '' : '';
  const landingOn = Boolean(landingKey && focusTake && dataReady);
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    if (!landingOn) { m.setLanding(null); m.setOwn(null); if (phase !== 'me') m.setPath(null); return; }
    const t = m.byId?.get(focusTake.id) || focusTake;
    const mobile = isMobile();
    m.setPath(null); m.setOwn(null);
    m.setLanding(t, focusNeighbors);
    const cardW = 420;
    m.travelTo(t.x, t.y, mobile ? 2.8 : 3.4, { screenX: mobile ? m.w * 0.5 : Math.min(m.w * 0.38, m.w - cardW - 260), screenY: mobile ? m.h * 0.2 : m.h * 0.5, duration: 1900, lift: m.view.zoom > 2 ? 1.8 : 1 });
  }, [landingOn, landingKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { const m = mapRef.current; if (m?.landing && focusNeighbors?.length) m.landing.neighbors = focusNeighbors; }, [focusNeighbors]);

  // ---- warm-up: one tap, then the reveal ----
  const castVote = async (choice) => {
    if (!current || voting || reveal) return;
    setVoting(true);
    setVotes((v) => ({ ...v, [current.id]: choice }));
    try { localStorage.setItem('tc-voted', JSON.stringify([...votedIds().filter((i) => i !== current.id), current.id].slice(-200))); } catch {}
    rememberChoice(current.id, choice);
    let res;
    try {
      const r = await fetch('/api/vote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ takeId: current.id, vote: choice, demo }) });
      res = await r.json();
      if (!r.ok) throw new Error(res.error);
    } catch {
      const a = current.agreeCount + (choice === 'agree' ? 1 : 0), d = current.disagreeCount + (choice === 'disagree' ? 1 : 0);
      res = { agreeCount: a, disagreeCount: d, agreePct: Math.round((a / (a + d)) * 1000) / 10, offline: true };
    }
    const counted = { heatPercentile: current.heatPercentile, kind: current.kind, source: current.source, agreeCount: res.agreeCount, disagreeCount: res.disagreeCount, agreePct: res.agreePct };
    const s = standOut(counted);
    setReveal({ ...res, choice, total: res.agreeCount + res.disagreeCount, standOut: s, tier: tierFor(s), fresh: isNewKind(counted) });
    setResults((rs) => [...rs.filter((r) => r.id !== current.id), { id: current.id, text: current.text, choice, agreeCount: res.agreeCount, total: res.agreeCount + res.disagreeCount }]);
    setVoting(false);
    mapRef.current?.updateTake(current.id, counted);
  };

  const rememberChoice = (id, choice) => setChoices((c) => {
    const n = { ...c, [id]: choice };
    try { localStorage.setItem('tc-choice', JSON.stringify(Object.fromEntries(Object.entries(n).slice(-300)))); } catch {}
    return n;
  });
  // vote on any take from its card on the map
  const voteOn = async (tk, choice) => {
    if (!tk || choices[tk.id]) return;
    rememberChoice(tk.id, choice);
    try {
      const r = await fetch('/api/vote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ takeId: tk.id, vote: choice, demo }) });
      const j = await r.json();
      if (r.ok) {
        const patch = { agreeCount: j.agreeCount, disagreeCount: j.disagreeCount, agreePct: j.agreePct };
        mapRef.current?.updateTake(tk.id, patch);
        setStatus((st) => (st?.take?.id === tk.id ? { ...st, take: { ...st.take, ...patch, votes: j.agreeCount + j.disagreeCount } } : st));
      }
    } catch {}
    loadStatus(tk.id);
  };

  const next = useCallback(() => {
    setReveal(null);
    if (idx < warmup.length - 1) setIdx((i) => i + 1);
    else if (needsTake) { setDropStep('write'); setPhase('drop'); }
    else setPhase('me');
  }, [idx, warmup.length, needsTake]);
  const reading = useMemo(() => readingOf(results), [results]);
  useEffect(() => {
    if (!results.length) return;
    try { localStorage.setItem(DAY_KEY, JSON.stringify({ day: localDay(), dayNo, rows: results })); } catch {}
  }, [results, dayNo]);
  const rank = useMemo(() => (reading ? hotterThan(reading.rows, reading.deg) : null), [reading]);
  useEffect(() => {
    if (phase !== 'me' || !reading) return;
    const rec = { day: localDay(), deg: reading.deg, minority: reading.minority, n: reading.n, rank: hotterThan(reading.rows, reading.deg) };
    try { localStorage.setItem(ME_KEY, JSON.stringify(rec)); } catch {}
    setMe(rec);
  }, [phase, reading]);
  // the "your temperature" card: tap a vote to travel to it on the map, tap again for the whole route
  const [meSel, setMeSel] = useState(null);
  useEffect(() => { if (phase !== 'me') setMeSel(null); }, [phase]);
  const fitRoute = () => {
    const m = mapRef.current; if (!m) return;
    const at = (w) => m.byId?.get(w.id) || w;
    const own = ownToday ? at(ownToday) : null;
    const steps = computePath(warmup.map(at), votes, own);
    m.fitPoints([...steps, ...warmup.map(at), ...(own ? [own] : [])], isMobile() ? { x0: 0.08, x1: 0.92, y0: 0.08, y1: 0.3 } : { x0: 0.42, x1: 0.94, y0: 0.14, y1: 0.86 }, 2.4, 1600);
  };
  const goToVote = (id, el) => {
    const m = mapRef.current; if (!m) return;
    if (meSel === id) { setMeSel(null); m.setFocus(null); fitRoute(); return; }
    const w = warmup.find((x) => x.id === id);
    const t = m.byId?.get(id) || w;
    if (!t) return;
    setMeSel(id);
    const mobile = isMobile();
    m.setFocus(null);
    m.travelTo(t.x, t.y, mobile ? 2.6 : 3.2, { screenX: mobile ? m.w * 0.5 : Math.min(m.w * 0.36, m.w - 420 - 260), screenY: mobile ? m.h * 0.2 : m.h * 0.5, duration: 1700, lift: 1.6 });
    const cr = canvasRef.current.getBoundingClientRect(), r = el.getBoundingClientRect();
    const leader = mobile ? { x: cr.width / 2, y: panelRef.current.getBoundingClientRect().top - cr.top } : { x: r.left - cr.left, y: r.top + r.height / 2 - cr.top };
    setTimeout(() => m.setFocus(t, leader), 600);
  };
  const showRoute = () => { setMeSel(null); mapRef.current?.setFocus(null); fitRoute(); };
  const afterMe = () => {
    if (needsTake) { setDropStep('write'); setPhase('drop'); }
    else if (myTakeId) { setStatus(null); setFocusId(myTakeId); setShowCard(true); setPhase('landed'); try { window.history.replaceState(null, '', `${window.location.pathname}?take=${myTakeId}`); } catch {} }
    else { loadMine(); setPhase('mine'); }
  };
  // reopen today's results (the six votes) any time today
  const hasResults = results.length > 0 && results.length >= (warmup.length || 1);
  const openResults = () => {
    if (needsTake) { setDropStep('write'); setPhase('drop'); return; }
    setFresh(false); setPhase('me');
  };
  const [shared, setShared] = useState(false);
  const shareResults = async () => {
    if (!reading) return;
    const text = shareText({ reading, rank, dayNo, url: origin.replace(/^https?:\/\//, '') });
    try {
      if (navigator.share && isMobile()) { await navigator.share({ text }); return; }
      await navigator.clipboard.writeText(text);
    } catch (e) {
      if (e?.name === 'AbortError') return;
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch {}
      ta.remove();
    }
    setShared(true); setTimeout(() => setShared(false), 1800);
  };
  const meToday = me && me.day === localDay() ? me : null;

  // ---- drop (one take per browser): write it, then straight to its temperature ----
  const shuffleTopic = () => setTopic((t) => TOPIC_KEYS[(TOPIC_KEYS.indexOf(t) + 1 + Math.floor(Math.random() * (TOPIC_KEYS.length - 1))) % TOPIC_KEYS.length]);
  const toPredict = (e) => {
    e?.preventDefault();
    if (draft.trim().length < 6) return;
    setPlaceError(null);
    setDropStep('predict');
    submitTake();
  };
  const submitTake = async () => {
    const text = draft.trim();
    if (!text) return;
    setPlaceError(null);
    setPhase('placing');
    const started = performance.now();
    try {
      const pred = null; // no prediction step: everyone wants it hot
      const r = await fetch('/api/place', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, prediction: pred, topic, tz: new Date().getTimezoneOffset(), demo }) });
      const json = await r.json();
      if (r.status === 429) { await loadMine(); setPhase(results.length ? 'me' : 'mine'); return; }
      if (!r.ok) { setPlaceError(json.message || 'Could not place that take.'); setDropStep('write'); setPhase('drop'); return; }
      const wait = Math.max(0, 1800 - (performance.now() - started));
      await new Promise((res) => setTimeout(res, wait));
      const m = mapRef.current;
      const steps = computePath(warmup.map((w) => m.byId?.get(w.id) || w), votes, json.take);
      const record = serializeRun({ take: json.take, prediction: pred, neighbors: json.neighbors, steps });
      try {
        localStorage.setItem(RUN_KEY, JSON.stringify(record));
        localStorage.setItem('tc-mine', JSON.stringify([...myIds(), json.take.id].slice(-30)));
      } catch {}
      setRun(record);
      setDraft('');
      loadMine();
      setStatus({ take: { ...json.take, prediction: pred }, neighbors: json.neighbors.slice(0, 3) });
      setFocusId(json.take.id);
      setFresh(true); setShowCard(true);
      setPhase(results.length ? 'me' : 'landed');
      try { const q = new URLSearchParams(window.location.search); q.set('take', json.take.id); window.history.replaceState(null, '', `${window.location.pathname}?${q}`); } catch {}
    } catch {
      setPlaceError('Network hiccup. Try again.');
      setDropStep('write');
      setPhase('drop');
    }
  };

  const explore = () => { setShowCard(false); setPhase('explore'); mapRef.current?.flyTo(0, 0, 1, { screenX: isMobile() ? undefined : mapRef.current.w * 0.55, duration: 1400 }); };
  const openCard = () => { setShowCard(true); setPhase('landed'); };
  const hasMine = Boolean(mine?.takes.length);
  const openMine = () => {
    setStatus(null); setFocusId(null); setShowCard(true); setFresh(false);
    try { window.history.replaceState(null, '', window.location.pathname); } catch {}
    loadMine();
    setPhase('mine');
  };
  const openTake = (id) => {
    setStatus(null); setFocusId(id); setShowCard(true); setFresh(false); setPhase('landed');
    try { window.history.replaceState(null, '', `${window.location.pathname}?take=${id}`); } catch {}
  };
  // tap a dot on the map: the card becomes that take (vote on it right there)
  selectRef.current = (tk) => {
    if (!tk || !['landed', 'explore', 'mine'].includes(phase)) return;
    setHover(null);
    const m = mapRef.current; if (m) { m.pinned = null; m.hover = null; }
    if (tk.id === focusId && phase === 'landed' && showCard) return;
    if (tk.id !== focusId) setStatus(null);
    setFocusId(tk.id); setShowCard(true); setFresh(false); setPhase('landed');
  };
  // demo: wipe this browser's run and go back to the start, same as a first visit
  const restartDemo = () => {
    for (const k of [RUN_KEY, 'tc-voted', 'tc-choice', ME_KEY, DAY_KEY, 'tc-seen']) { try { localStorage.removeItem(k); } catch {} }
    const m = mapRef.current; if (m) { m.setPath(null); m.setLanding(null); m.setFocus(null); }
    setRun(null); setChoices({}); setVotes({}); setResults([]); setReveal(null); setWarmSeq(null); setIdx(0);
    setStatus(null); setFocusId(null); setFresh(false); setShowCard(true); setDraft(''); setDropStep('write');
    try { window.history.replaceState(null, '', window.location.pathname); } catch {}
    setPhase('intro');
  };
  const addAnother = () => { setDraft(''); setPlaceError(null); setDropStep('write'); setPhase('drop'); };
  const backToMine = openMine;
  const startFresh = () => {
    setStatus(null); setFocusId(null);
    try { window.history.replaceState(null, '', window.location.pathname); } catch {}
    setPhase('intro');
  };
  const checkUrl = focusId ? `${origin}/?take=${focusId}` : '';
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(checkUrl); } catch {
      const el = document.getElementById('checkback'); el?.select(); try { document.execCommand('copy'); } catch {}
    }
    setCopied(true); setTimeout(() => setCopied(false), 1600);
  };

  const stepNo = phase === 'intro' || phase === 'boot' || phase === 'mine' ? 0 : phase === 'warmup' ? 1 : phase === 'drop' || phase === 'placing' ? 2 : 3;
  const takeCount = allTakes.length;
  const live = focusTake && status?.take?.id === focusId;
  const nVotes = live ? votesOf(focusTake) : null;
  const ownS = focusTake ? standOut(focusTake) : null;
  const fVotes = focusTake ? votesOf(focusTake) : 0;
  const ownTier = focusTake ? tierFor(ownS, { own: owner, votes: fVotes }) : null;
  const myChoice = focusId ? choices[focusId] || votes[focusId] || null : null;
  const early = Boolean(focusTake) && ownTier.key !== 'clever' && fVotes < VOTES_FOR_CROWD;
  const freshKind = focusTake ? isNewKind(focusTake) : false;
  let countLine = null;
  if (focusTake && owner) {
    const a = focusTake.agreeCount || 0;
    countLine = fVotes >= VOTES_FOR_CROWD
      ? <><strong>{a * 2 > fVotes ? 'Most people are with you.' : a * 2 < fVotes ? 'Most people disagree with you.' : 'Split right down the middle.'}</strong> {a} of {fVotes} agree.</>
      : fVotes === 0 ? <><strong>1 of 1 so far:</strong> just you.</>
      : <>Just you and {plural(fVotes, 'vote')} so far. {a} agreed.</>;
  } else if (focusTake) {
    const side = myChoice === 'agree' ? focusTake.agreeCount : fVotes - (focusTake.agreeCount || 0);
    const stand = myChoice ? standOf(side, fVotes) : null;
    countLine = myChoice
      ? <>{stand && <><strong>{stand}</strong> </>}{side} of {fVotes} {myChoice === 'agree' ? 'agreed' : 'disagreed'}, like you.</>
      : fVotes ? <>{focusTake.agreeCount} of {fVotes} agree. Where do you stand?</>
      : <>No votes yet. Be the first.</>;
  }
  const tierLine = !focusTake ? null
    : early ? (freshKind
      ? (owner ? 'New takes start hot: right now you\u2019re the only one who has said it. As people vote, it cools off or stays hot.' : `A new take. It starts hot and settles as people vote; it gets a real reading at ${VOTES_FOR_CROWD} votes.`)
      : `Early read from the map. Once ${VOTES_FOR_CROWD} people vote, it gets a real temperature.`)
    : owner ? ownTier.own : ownTier.vote;
  const hoverTier = hover ? tierFor(standOut(hover.take)) : null;

  return (
    <main className={`tc phase-${phase}${demo ? ' is-demo' : ''}`}>
      <canvas ref={canvasRef} className="map" aria-label="Heat map of anonymous hot takes, grouped by topic. Takes most people share run cool; takes almost nobody shares run hot. Drag to pan, scroll or pinch to zoom." />

      <header className="chrome-top">
        <div className="brand">
          <span className="wordmark">TEMP CHECK</span>
          <span className="tagline">How hot are your takes, really?</span>
        </div>
        {demo && (
          <div className="demo-tag mono" role="status">
            <span>DEMO</span>
            <button onClick={restartDemo}>RESTART</button>
            <a href="/?demo=0" aria-label="Leave demo mode">EXIT</a>
          </div>
        )}
        <ol className="steps">
          {['VOTE', 'ADD YOURS', 'WHERE YOU LAND'].map((s, i) => (
            <li key={s} className={stepNo === i + 1 ? 'active' : stepNo > i + 1 ? 'done' : ''}><span>0{i + 1}</span>{s}</li>
          ))}
        </ol>
      </header>

      {phase === 'intro' && (
        <section className="panel intro" ref={panelRef}>
          <div className="eyebrow"><span>TEMP CHECK{dayNo ? ` #${dayNo}` : ''}</span><span className="mono">{takeCount ? `${takeCount} TAKES` : 'LOADING'}</span></div>
          <h1>How hot is your take?</h1>
          <p className="lede">Every point on this map is an anonymous opinion, grouped by topic. Takes most people already share run room temperature. Takes almost nobody shares run scorching.</p>
          <ul className="howto mono">
            <li><span>01</span>Agree or disagree with 6 takes</li>
            <li><span>02</span>Add one opinion of your own</li>
            <li><span>03</span>Take its temperature, and check back as the votes come in</li>
          </ul>
          {loadError && <p className="error">Could not load the map ({loadError}). <button className="link" onClick={load}>Retry</button></p>}
          {playedToday ? (
            <>
              {meToday && <p className="me-line mono">TODAY YOU RAN <b className={`tier-${tierFor(meToday.deg).key}`}>{tierFor(meToday.deg).short} · {meToday.deg}°</b>{meToday.rank != null ? ` · HOTTER THAN ${meToday.rank}% OF THE ROOM` : ` · MINORITY ${meToday.minority} OF ${meToday.n}`}</p>}
              {hasResults && <button className="btn primary wide" onClick={openResults}>{needsTake ? 'Add your take to see your temperature' : 'Today\u2019s results'}<span className="arrow">→</span></button>}
              <button className={`btn wide${hasResults ? '' : ' primary'}`} onClick={explore}>Explore the map{!hasResults && <span className="arrow">→</span>}</button>
              <p className="fine mono">TODAY&rsquo;S TEMP CHECK IS DONE · NEXT ONE IN {fmtWait(nextLocalMidnight()).toUpperCase()}</p>
            </>
          ) : (
            <>
              <button className="btn primary wide" disabled={!data || starting} onClick={begin}>Begin<span className="arrow">→</span></button>
              <p className="fine mono">ONE A DAY · NO ACCOUNTS · NO NAMES</p>
            </>
          )}
        </section>
      )}

      {phase === 'mine' && mine && (
        <section className="panel mine" ref={panelRef}>
          <div className="eyebrow"><span>MY TAKES</span><span className="mono">{mine.takes.length} ON THE MAP</span></div>
          <h2>{Object.keys(newBy).length ? 'People have been voting.' : 'Your takes, live.'}</h2>
          {meToday && <p className="me-line mono">TODAY YOU RAN <b className={`tier-${tierFor(meToday.deg).key}`}>{tierFor(meToday.deg).short} · {meToday.deg}°</b>{meToday.rank != null ? ` · HOTTER THAN ${meToday.rank}% OF THE ROOM` : ` · MINORITY ${meToday.minority} OF ${meToday.n}`}</p>}
          <ol className="mine-list">
            {mine.takes.map((t) => {
              const tier = tierFor(standOut(t), { own: true, votes: t.votes ?? votesOf(t) });
              return (
                <li key={t.id}>
                  <button onClick={() => openTake(t.id)}>
                    <span className="mine-text">{t.text}</span>
                    <span className="mine-meta mono">
                      <b className={`tier-${tier.key}`}>{(t.votes ?? votesOf(t)) < VOTES_FOR_CROWD ? `LEANING ${tier.short}` : tier.short}</b>
                      <span>{t.votes ? `${t.votes} ${t.votes === 1 ? 'VOTE' : 'VOTES'} · ${t.agreeCount} AGREED` : 'NO VOTES YET'}</span>
                      {newBy[t.id] ? <em>+{newBy[t.id]} NEW</em> : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="mine-actions">
            {!playedToday && mine.canAdd && !runToday
              ? <button className="btn primary wide" onClick={begin} disabled={!data || starting}>Take today&rsquo;s temp check<span className="arrow">→</span></button>
              : hasResults ? <button className="btn primary wide" onClick={openResults}>{needsTake ? 'Add your take to see your temperature' : 'Today\u2019s results'}<span className="arrow">→</span></button>
              : <button className="btn primary wide" onClick={explore}>Explore the map<span className="arrow">→</span></button>}
            {!playedToday && mine.canAdd && !runToday
              ? <button className="btn wide" onClick={explore}>Explore the map</button>
              : <>{hasResults && <button className="btn wide" onClick={explore}>Explore the map</button>}<p className="fine mono">ONE A DAY · NEXT ONE IN {fmtWait(mine.nextAt || nextLocalMidnight()).toUpperCase()}</p></>}
          </div>
        </section>
      )}

      {phase === 'warmup' && current && (
        <section key={current.id} className={`panel warm ${reveal ? 'is-revealed' : 'is-blind'}`} ref={panelRef}>
          <div className="eyebrow"><span>01 — VOTE</span><span className="mono">{reading ? <b className={`score tier-${tierFor(reading.deg).key}`}>YOU {reading.deg}°</b> : null}{idx + 1} / {warmup.length}</span></div>
          <div className="progress">{warmup.map((w, i) => <i key={w.id} className={i < idx ? 'done' : i === idx ? 'now' : ''} />)}</div>
          {current.source && current.source !== 'seed' && (
            <div className="tag-row"><span className="tag">{current.source === 'player' ? 'FROM A PLAYER' : 'VISITOR TAKE'}</span><span className="mono dimtext">ANONYMOUS</span></div>
          )}
          <blockquote className="take-text">{current.text}</blockquote>

          {!reveal ? (
            <>
              <div className="choice" role="group" aria-label="Your vote">
                <button className="btn" disabled={voting} onClick={() => castVote('agree')}>Agree</button>
                <button className="btn" disabled={voting} onClick={() => castVote('disagree')}>Disagree</button>
              </div>
              <p className="blind-note mono">THEN TAKE ITS TEMPERATURE</p>
            </>
          ) : (
            <VoteReveal reveal={reveal} last={idx >= warmup.length - 1} lastLabel={needsTake ? 'Add yours to see your temperature' : 'See your temperature'} onNext={next} />
          )}
        </section>
      )}

      {(phase === 'drop' || phase === 'placing') && dropStep === 'write' && (
        <section className="panel drop" ref={panelRef}>
          <div className="eyebrow"><span>02 — ADD YOURS</span><span className="mono">ONE A DAY</span></div>
          <h2>Write an opinion about <button type="button" className="topic" onClick={shuffleTopic} aria-label={`Topic: ${TOPICS[topic]}. Tap for another topic`}>{TOPICS[topic]}<span aria-hidden="true">↻</span></button></h2>
          <p className="lede">The one you&rsquo;d think twice about saying out loud.</p>
          {results.length > 0 && <p className="fine mono unlock">YOUR TEMPERATURE UNLOCKS WHEN YOU ADD YOURS</p>}
          <form onSubmit={toPredict}>
            <textarea value={draft} maxLength={MAX_LEN} rows={3} autoFocus
              placeholder={PROMPT_EXAMPLES[topic]} onChange={(e) => { setDraft(e.target.value); setPlaceError(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) toPredict(e); }} aria-label="Your opinion" />
            <div className="field-meta mono"><span>NO NAMES. NO ACCOUNTS.</span><span>{draft.length} / {MAX_LEN}</span></div>
            {placeError && <p className="error" role="alert">{placeError}</p>}
            <button className="btn primary wide" type="submit" disabled={draft.trim().length < 6}>Take its temperature<span className="arrow">→</span></button>
          </form>
        </section>
      )}

      {(phase === 'drop' || phase === 'placing') && dropStep === 'predict' && (
        <section className="panel drop predict" ref={panelRef}>
          <div className="eyebrow"><span>02 — ADD YOURS</span></div>
          <blockquote className="take-text own">{draft.trim()}</blockquote>
          {phase === 'placing' && (
            <div className="placing mono" aria-live="polite">
              <div><span>KEEPING IT ANONYMOUS</span><i /></div>
              <div><span>READING IT</span><i /></div>
              <div><span>FINDING ITS NEIGHBOURS</span><i /></div>
              <div><span>TAKING ITS TEMPERATURE</span><i /></div>
            </div>
          )}
        </section>
      )}

      {phase === 'landed' && showCard && focusId && (
        <section key={`card-${focusId}`} className={`panel result${fresh ? '' : ' quick'}`} ref={panelRef}>
          <div className="eyebrow">
            <span>{owner ? (fresh ? '03 — WHERE YOU LANDED' : '03 — YOUR TAKE') : `ON THE MAP${focusTake && isNewKind(focusTake) ? ' · NEW TAKE' : ''}`}</span>
            <button className="close mono" onClick={explore} aria-label="Hide card">HIDE</button>
          </div>
          {!focusTake && statusError === 'missing' && (
            <>
              <p className="lede">That take isn&rsquo;t on this map. It may have been submitted to a server that has since reset.</p>
              {run ? <button className="btn wide" onClick={backToMine}>Back to my take</button> : <button className="btn primary wide" onClick={startFresh}>Take the temp check<span className="arrow">→</span></button>}
            </>
          )}
          {!focusTake && statusError !== 'missing' && <p className="lede mono">LOADING…</p>}
          {focusTake && (
            <>
              <blockquote className="take-text own">{focusTake.text}</blockquote>
              <Thermometer key={focusTake.id} value={ownS} votes={fVotes} broke={ownTier.key === 'clever'} delay={fresh ? 250 : 120} />
              {fVotes > 0 && <Split key={`s${focusTake.id}`} className="stagger s2" agree={focusTake.agreeCount || 0} disagree={fVotes - (focusTake.agreeCount || 0)} side={owner ? null : myChoice} />}
              <p className="count-line stagger s2">{countLine}</p>
              <p className="tier-line stagger s2">{tierLine}</p>
              {owner ? (
                <>
                  <div className="live-status stagger s3" aria-live="polite">
                    <i className={live ? 'on' : ''} />
                    <span className="micro">SO FAR</span>
                    <b className="mono">{live
                      ? (nVotes ? `${plural(nVotes, 'vote')} · ${focusTake.agreeCount} agreed` : 'No votes yet')
                      : statusError ? 'Live count unavailable' : '…'}</b>
                  </div>
                  <p className="fine mono cycle stagger s3">{fVotes >= VOTES_FOR_CROWD
                    ? 'IT CAN NOW BE PICKED FOR AN UPCOMING TEMP CHECK, SAME FOR EVERYONE THAT DAY'
                    : `AT ${VOTES_FOR_CROWD} VOTES IT CAN BE PICKED FOR AN UPCOMING TEMP CHECK · ${Math.max(0, VOTES_FOR_CROWD - fVotes)} TO GO`}</p>
                  <div className="checkback stagger s3">
                    <span className="micro">CHECK BACK LATER · ANONYMOUS LINK</span>
                    <div className="checkback-row">
                      <input id="checkback" className="mono" readOnly value={checkUrl} onFocus={(e) => e.target.select()} aria-label="Check-back link" />
                      <button className="btn small" onClick={copyLink}>{copied ? 'Copied' : 'Copy'}</button>
                    </div>
                  </div>
                </>
              ) : !myChoice && (
                <div className="choice stagger s3" role="group" aria-label="Your vote">
                  <button className="btn" onClick={() => voteOn(focusTake, 'agree')}>Agree</button>
                  <button className="btn" onClick={() => voteOn(focusTake, 'disagree')}>Disagree</button>
                </div>
              )}
              <div className="row stagger s3">
                {owner
                  ? <button className="btn" onClick={openMine}>My takes</button>
                  : myTakeId ? <button className="btn" onClick={() => openTake(myTakeId)}>Back to my take</button>
                  : <button className="btn" onClick={startFresh}>Take the temp check</button>}
                <button className="btn primary" onClick={explore}>Explore the map<span className="arrow">→</span></button>
              </div>
            </>
          )}
        </section>
      )}

      {phase === 'me' && reading && (
        <section className={`panel result me${fresh ? "" : " quick"}`} ref={panelRef}>
          <div className="eyebrow"><span>YOUR TEMPERATURE{dayNo ? ` · #${dayNo}` : ' · TODAY'}</span><span className="mono">{reading.n} VOTES</span></div>
          <h2 className="me-title">{`You run ${tierFor(reading.deg).name.toLowerCase()}.`}</h2>
          <Thermometer value={reading.deg} votes={99} delay={400} cap={`AVG. ${reading.deg}% VOTED THE OTHER WAY`} />
          <div className="me-rows stagger s1" aria-label="Your six votes">
            {reading.rows.map((r) => (
              <button key={r.id} className={`me-row${meSel === r.id ? ' sel' : ''}`} title={r.text} aria-pressed={meSel === r.id} onClick={(e) => goToVote(r.id, e.currentTarget)}>
                <span className={`me-vote ${r.choice}`} aria-label={r.choice === 'agree' ? 'You agreed' : 'You disagreed'}>{r.choice === 'agree' ? '\u2713' : '\u2715'}</span>
                <span className="me-text">{r.text}</span>
                <span className="me-bar"><i className={r.side * 2 < r.total ? 'alone' : ''} style={{ width: `${r.pct}%` }} /></span>
                <span className="mono">{r.pct}%</span>
              </button>
            ))}
            <p className="micro me-hint">{meSel
              ? <button className="link-btn" onClick={showRoute}>← SHOW WHOLE ROUTE</button>
              : '\u2713 AGREED \u00B7 \u2715 DISAGREED \u00B7 % WHO VOTED LIKE YOU \u00B7 TAP TO TRAVEL'}</p>
          </div>
          <p className="rank stagger s1"><b className={`tier-${tierFor(reading.deg).key}`}>Hotter than {rank}%</b> of the room on these {reading.n} takes.</p>
          <p className="count-line stagger s2"><strong>In the minority {reading.minority} of {reading.n} times.</strong> {ME_COPY[tierFor(reading.deg).key]}</p>
          <div className="loneliest stagger s2">
            <span className="micro">YOUR LONELIEST VOTE</span>
            <button className={`lonely-take${meSel === reading.loneliest.id ? ' sel' : ''}`} onClick={(e) => goToVote(reading.loneliest.id, e.currentTarget)}>{reading.loneliest.text}<span aria-hidden="true"> ↗</span></button>
            <span className="mono">ONLY {reading.loneliest.pct}% {reading.loneliest.choice === 'agree' ? 'AGREED' : 'DISAGREED'} LIKE YOU</span>
          </div>
          <div className="row stagger s3 me-actions">
            <button className="btn" onClick={shareResults}>{shared ? 'Copied' : 'Share'}</button>
            <button className="btn primary" onClick={afterMe}>{needsTake ? 'Add your take' : fresh && ownToday ? 'Where yours landed' : 'Your take'}<span className="arrow">→</span></button>
          </div>
        </section>
      )}

      {(phase === 'explore' || (phase === 'landed' && !showCard)) && (
        <nav className="dock">
          {myTakeId ? <button className="btn small" onClick={() => openTake(myTakeId)}>Your take</button> : focusTake && <button className="btn small" onClick={openCard}>This take</button>}
          {hasResults && !needsTake && <button className="btn small" onClick={openResults}>Today&rsquo;s results</button>}
          {!myTakeId && !hasResults && <button className="btn small" onClick={startFresh}>Take the temp check</button>}
        </nav>
      )}

      {hover && !mapRef.current?.pointers.size && (
        <div className="tooltip" style={{ left: hover.sx, top: hover.sy }} data-flip={hover.sx > (typeof window !== 'undefined' ? window.innerWidth - 340 : 9999) ? 'left' : 'right'}>
          <p>{hover.take.text}</p>
          <div className="tooltip-meta mono">
            <span className={`tip-tier tier-${hoverTier.key}`}>{hoverTier.short}</span>
            <span>{votesOf(hover.take) ? `${hover.take.agreeCount} OF ${votesOf(hover.take)} AGREE` : 'NO VOTES YET'}</span>
            {hover.take.mine ? <span className="tip-you">YOURS</span> : hover.take.kind === 'user' ? <span>NEW</span> : null}
          </div>
        </div>
      )}

      <footer className="chrome-bottom">
        <Legend hideCaption={blind} />
        <div className="count mono">{takeCount ? `${takeCount} TAKES ON THE MAP` : ''}</div>
        <div className="controls">
          <div className="readout mono"><i ref={swatchRef} className="swatch" /><span ref={readoutRef}>X 0.000000   Y 0.000000   —   Z 1.00</span></div>
          <div className="zoom">
            <button className="btn icon" aria-label="Zoom in" onClick={() => mapRef.current?.animateZoom(1.5)}>+</button>
            <button className="btn icon" aria-label="Zoom out" onClick={() => mapRef.current?.animateZoom(1 / 1.5)}>−</button>
            <button className="btn icon text" aria-label="Reset view" onClick={() => mapRef.current?.reset()}>RESET</button>
          </div>
        </div>
      </footer>
    </main>
  );
}

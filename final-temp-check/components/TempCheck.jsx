'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ThermalMap, fmtCoord } from './thermal-map.js';
import { computePath } from '../lib/path.mjs';
import { heatColor, setLook } from './palette.js';
import { RUN_KEY, serializeRun, parseRun } from '../lib/temperature.mjs';
import { TIERS, TOO_CLEVER, VOTES_FOR_CROWD, TOPICS, TOPIC_KEYS, PROMPT_EXAMPLES, standOut, tierFor, nearbyCount, votesOf } from '../lib/standout.mjs';
import Legend from './Legend.jsx';

const MAX_LEN = 140;
const isMobile = () => typeof window !== 'undefined' && window.innerWidth < 760;

function readRun() { try { return parseRun(localStorage.getItem(RUN_KEY)); } catch { return null; } }
const readList = (k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; } };
const myIds = () => readList('tc-mine');
const votedIds = () => readList('tc-voted');
function fmtWait(at) {
  const total = Math.ceil(Math.max(0, at - Date.now()) / 6e4);
  const h = Math.floor(total / 60), m = total % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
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
function Thermometer({ value, votes = 0, broke = false, delay = 250 }) {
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
          <span className="thermo-cap mono">{Math.round(Math.min(100, shown))}% DISAGREE</span>
          <div className="tier-name">{tier.name}</div>
        </div>
      )}
    </div>
  );
}

// Where you stand: count the people on your side of the vote (your vote included), and say
// whether that is the majority. The degrees above are the share who disagree.
function VoteReveal({ reveal, last, onNext }) {
  const agreed = reveal.choice === 'agree';
  const side = agreed ? reveal.agreeCount : reveal.total - reveal.agreeCount;
  const shown = useCountUp(side, 900, 120);
  const few = reveal.total < VOTES_FOR_CROWD;
  const stand = few ? null : side * 2 > reveal.total ? 'With the majority.' : side * 2 < reveal.total ? 'In the minority.' : 'Right in the middle.';
  return (
    <div className="reveal" aria-live="polite">
      <Thermometer value={reveal.standOut} votes={reveal.total} />
      <p className="count-line stagger s1">{stand && <><strong>{stand}</strong> </>}<b className="mono">{shown}</b> of {reveal.total} {agreed ? 'agreed' : 'disagreed'}, like you.</p>
      <p className="tier-line stagger s2">{few ? `Needs more votes. This is where the map puts it for now; the reading firms up at ${VOTES_FOR_CROWD}.` : reveal.tier.vote}</p>
      <button className="btn primary wide stagger s3" onClick={onNext} autoFocus>{last ? 'Add your own' : 'Next take'}<span className="arrow">→</span></button>
    </div>
  );
}

export default function TempCheck() {
  const canvasRef = useRef(null);
  const mapRef = useRef(null);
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
  const [pathOn, setPathOn] = useState(false);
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
  const canAdd = mine ? mine.canAdd : true;

  // My Takes for this browser, plus how many votes arrived since the last look
  const loadMine = useCallback(async () => {
    try {
      const r = await fetch(`/api/mine?ids=${encodeURIComponent(myIds().join(','))}`, { cache: 'no-store' });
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
      try { for (const k of [RUN_KEY, 'tc-mine', 'tc-voted', 'tc-seen']) localStorage.removeItem(k); } catch {}
      q.delete('reset');
      const qs = q.toString();
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''));
    }
    const r = readRun();
    setRun(r);
    const t = q.get('take');
    (async () => {
      if (reset) await fetch('/api/mine', { method: 'DELETE' }).catch(() => {});
      const j = await loadMine();
      if (t && /^[A-Za-z0-9_-]{1,40}$/.test(t)) { setFocusId(t); setPhase('landed'); }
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
    setStarting(true);
    setReveal(null); setVotes({});
    try {
      const exclude = [...myIds(), ...votedIds().slice(-40)].slice(-50);
      const r = await fetch(`/api/warmup?exclude=${encodeURIComponent(exclude.join(','))}`, { cache: 'no-store' });
      const j = await r.json();
      if (r.ok && j.warmup?.length) setWarmSeq(j.warmup); else setWarmSeq(data?.warmup || null);
    } catch { setWarmSeq(data?.warmup || null); }
    setStarting(false);
    setIdx(0);
    setPhase('warmup');
  };

  // the take the landing card is about (live status first, then my local run record)
  const focusTake = useMemo(() => {
    if (status?.take && status.take.id === focusId) return status.take;
    const m = mine?.takes.find((t) => t.id === focusId);
    if (m) return m;
    if (run?.take.id === focusId) return { ...run.take, kind: 'user', agreeCount: 0, disagreeCount: 0, agreePct: null, votes: null };
    return null;
  }, [status, focusId, mine, run]);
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
    if (phase === 'warmup' && current) {
      if (!revealed) {
        // blind: no line, ring, coordinates or highlight until they vote + guess
        m.setFocus(null);
        m.flyTo(0, 0, mobile ? 0.92 : 1.04, { screenX: mobile ? m.w * 0.5 : Math.max(m.w * 0.64, 560), screenY: mobile ? m.h * 0.27 : m.h * 0.5, duration: 1300 });
      } else {
        const t = m.byId?.get(current.id) || current;
        m.flyTo(t.x, t.y, mobile ? 1.5 : 1.6, { screenX: mobile ? m.w * 0.5 : Math.max(m.w * 0.64, 560), screenY: mobile ? m.h * 0.2 : m.h * 0.48, duration: 1200 });
        requestAnimationFrame(() => m.setFocus(t, panelLeader()));
      }
    } else if (phase === 'intro') {
      m.setFocus(null);
      m.flyTo(0, 0, 1.02, { screenX: mobile ? m.w * 0.5 : m.w * 0.6, duration: 1600 });
    } else if (phase === 'mine') {
      m.setFocus(null);
      const pts = (mine?.takes || []).map((t) => m.byId?.get(t.id) || t);
      if (pts.length) m.fitPoints(pts, mobile ? { x0: 0.12, x1: 0.88, y0: 0.1, y1: 0.3 } : { x0: 0.5, x1: 0.9, y0: 0.2, y1: 0.8 }, 2.2, 1500);
    } else if (phase === 'drop' || phase === 'placing') {
      m.setFocus(null);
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

  // ---- Step 3: zoom-in landing reveal, optional 6-vote path ----
  const pathSteps = useMemo(() => (owner && run?.steps?.length > 1 ? run.steps : null), [owner, run]);
  const landingKey = phase === 'landed' || phase === 'explore' ? `${focusTake?.id || ''}|${pathOn}` : '';
  const landingOn = Boolean(landingKey && focusTake && dataReady);
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    if (!landingOn) { m.setLanding(null); m.setPath(null); m.setOwn(null); return; }
    const t = m.byId?.get(focusTake.id) || focusTake;
    const mobile = isMobile();
    if (pathOn && pathSteps) {
      m.setLanding(null); m.setOwn(null);
      const steps = pathSteps.map((s) => ({ ...s, take: s.take && (m.byId?.get(s.take.id) || s.take) }));
      m.setPath(steps);
      const pts = [...steps, ...steps.filter((s) => s.take).map((s) => s.take)];
      m.fitPoints(pts, mobile ? { x0: 0.1, x1: 0.9, y0: 0.1, y1: 0.36 } : { x0: 0.05, x1: 0.62, y0: 0.14, y1: 0.84 }, 2.2, 1400);
      m.playPath(null, { fast: true });
    } else {
      m.setPath(null); m.setOwn(null);
      m.setLanding(t, focusNeighbors);
      const cardW = 420;
      m.flyTo(t.x, t.y, mobile ? 2.6 : 3.1, { screenX: mobile ? m.w * 0.5 : Math.min(m.w * 0.38, m.w - cardW - 260), screenY: mobile ? m.h * 0.2 : m.h * 0.5, duration: 1900 });
    }
  }, [landingOn, landingKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const m = mapRef.current; if (m?.landing && focusNeighbors?.length) m.landing.neighbors = focusNeighbors; }, [focusNeighbors]);

  // ---- warm-up: one tap, then the reveal ----
  const castVote = async (choice) => {
    if (!current || voting || reveal) return;
    setVoting(true);
    setVotes((v) => ({ ...v, [current.id]: choice }));
    try { localStorage.setItem('tc-voted', JSON.stringify([...votedIds().filter((i) => i !== current.id), current.id].slice(-200))); } catch {}
    let res;
    try {
      const r = await fetch('/api/vote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ takeId: current.id, vote: choice }) });
      res = await r.json();
      if (!r.ok) throw new Error(res.error);
    } catch {
      const a = current.agreeCount + (choice === 'agree' ? 1 : 0), d = current.disagreeCount + (choice === 'disagree' ? 1 : 0);
      res = { agreeCount: a, disagreeCount: d, agreePct: Math.round((a / (a + d)) * 1000) / 10, offline: true };
    }
    const counted = { heatPercentile: current.heatPercentile, agreeCount: res.agreeCount, disagreeCount: res.disagreeCount, agreePct: res.agreePct };
    const s = standOut(counted);
    setReveal({ ...res, choice, total: res.agreeCount + res.disagreeCount, standOut: s, tier: tierFor(s) });
    setVoting(false);
    mapRef.current?.updateTake(current.id, counted);
  };

  const next = useCallback(() => {
    setReveal(null);
    if (idx < warmup.length - 1) setIdx((i) => i + 1);
    else if (canAdd) { setDropStep('write'); setPhase('drop'); }
    else { loadMine(); setPhase('mine'); }
  }, [idx, warmup.length, canAdd, loadMine]);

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
      const r = await fetch('/api/place', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, prediction: pred, topic }) });
      const json = await r.json();
      if (r.status === 429) { await loadMine(); setPhase('mine'); return; }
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
      setFresh(true); setShowCard(true); setPathOn(false);
      setPhase('landed');
      try { const q = new URLSearchParams(window.location.search); q.set('take', json.take.id); window.history.replaceState(null, '', `${window.location.pathname}?${q}`); } catch {}
    } catch {
      setPlaceError('Network hiccup. Try again.');
      setDropStep('write');
      setPhase('drop');
    }
  };

  const explore = () => { setShowCard(false); setPhase('explore'); mapRef.current?.flyTo(0, 0, 1, { screenX: isMobile() ? undefined : mapRef.current.w * 0.55, duration: 1400 }); };
  const openCard = () => { setShowCard(true); setPhase('landed'); };
  const togglePath = () => setPathOn((p) => !p);
  const hasMine = Boolean(mine?.takes.length);
  const openMine = () => {
    setStatus(null); setFocusId(null); setPathOn(false); setShowCard(true); setFresh(false);
    try { window.history.replaceState(null, '', window.location.pathname); } catch {}
    loadMine();
    setPhase('mine');
  };
  const openTake = (id) => {
    setStatus(null); setFocusId(id); setPathOn(false); setShowCard(true); setFresh(false); setPhase('landed');
    try { window.history.replaceState(null, '', `${window.location.pathname}?take=${id}`); } catch {}
  };
  const addAnother = () => { setDraft(''); setPlaceError(null); setDropStep('write'); setPhase('drop'); };
  const backToMine = openMine;
  const startFresh = () => {
    setStatus(null); setFocusId(null); setPathOn(false);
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
  const ownTier = focusTake ? tierFor(ownS, { own: true, votes: votesOf(focusTake) }) : null;
  const near = focusTake && allTakes.length ? nearbyCount(focusTake, allTakes) : null;
  const countLine = !focusTake ? null
    : nVotes >= VOTES_FOR_CROWD ? `${focusTake.agreeCount} of ${nVotes} people agree with ${owner ? 'you' : 'it'}.`
    : near === 0 ? `No other take on the map sits near ${owner ? 'yours' : 'this one'}.`
    : `${near <= 3 ? 'Only ' : ''}${near} of ${Math.max(0, takeCount - 1)} takes sit near ${owner ? 'yours' : 'this one'}.`;
  const hoverTier = hover ? tierFor(standOut(hover.take)) : null;

  return (
    <main className={`tc phase-${phase}${pathOn ? ' path-on' : ''}`}>
      <canvas ref={canvasRef} className="map" aria-label="Heat map of anonymous hot takes, grouped by topic. Takes most people share run cool; takes almost nobody shares run hot. Drag to pan, scroll or pinch to zoom." />

      <header className="chrome-top">
        <div className="brand">
          <span className="wordmark">TEMP CHECK</span>
          <span className="tagline">How hot are your takes, really?</span>
        </div>
        <ol className="steps">
          {['VOTE', 'ADD YOURS', 'WHERE YOU LAND'].map((s, i) => (
            <li key={s} className={stepNo === i + 1 ? 'active' : stepNo > i + 1 ? 'done' : ''}><span>0{i + 1}</span>{s}</li>
          ))}
        </ol>
      </header>

      {phase === 'intro' && (
        <section className="panel intro" ref={panelRef}>
          <div className="eyebrow"><span>TEMP CHECK</span><span className="mono">{takeCount ? `${takeCount} TAKES` : 'LOADING'}</span></div>
          <h1>How hot is your take?</h1>
          <p className="lede">Every point on this map is an anonymous opinion, grouped by topic. Takes most people already share run room temperature. Takes almost nobody shares run scorching.</p>
          <ul className="howto mono">
            <li><span>01</span>Agree or disagree with 6 takes</li>
            <li><span>02</span>Add one opinion of your own</li>
            <li><span>03</span>Take its temperature, and check back as the votes come in</li>
          </ul>
          {loadError && <p className="error">Could not load the map ({loadError}). <button className="link" onClick={load}>Retry</button></p>}
          <button className="btn primary wide" disabled={!data || starting} onClick={begin}>Begin<span className="arrow">→</span></button>
          <p className="fine mono">ONE TAKE A DAY · NO ACCOUNTS · NO NAMES</p>
        </section>
      )}

      {phase === 'mine' && mine && (
        <section className="panel mine" ref={panelRef}>
          <div className="eyebrow"><span>MY TAKES</span><span className="mono">{mine.takes.length} ON THE MAP</span></div>
          <h2>{Object.keys(newBy).length ? 'People have been voting.' : 'Your takes, live.'}</h2>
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
            <button className="btn primary wide" onClick={begin} disabled={!data || starting}>Vote on more takes<span className="arrow">→</span></button>
            {mine.canAdd
              ? <button className="btn wide" onClick={addAnother}>Add today&rsquo;s take</button>
              : <p className="fine mono">ONE TAKE A DAY · NEXT ONE IN {fmtWait(mine.nextAt).toUpperCase()}</p>}
          </div>
        </section>
      )}

      {phase === 'warmup' && current && (
        <section key={current.id} className={`panel warm ${reveal ? 'is-revealed' : 'is-blind'}`} ref={panelRef}>
          <div className="eyebrow"><span>01 — VOTE</span><span className="mono">{idx + 1} / {warmup.length}</span></div>
          <div className="progress">{warmup.map((w, i) => <i key={w.id} className={i < idx ? 'done' : i === idx ? 'now' : ''} />)}</div>
          {current.source && current.source !== 'seed' && (
            <div className="tag-row"><span className="tag">{current.source === 'visitor' && Date.now() - (current.createdAt || 0) < 6 * 3.6e6 ? 'LIVE SUBMISSION' : 'VISITOR TAKE'}</span><span className="mono dimtext">ANONYMOUS</span></div>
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
            <VoteReveal reveal={reveal} last={idx >= warmup.length - 1} onNext={next} />
          )}
        </section>
      )}

      {(phase === 'drop' || phase === 'placing') && dropStep === 'write' && (
        <section className="panel drop" ref={panelRef}>
          <div className="eyebrow"><span>02 — ADD YOURS</span><span className="mono">ONE A DAY</span></div>
          <h2>Write an opinion about <button type="button" className="topic" onClick={shuffleTopic} aria-label={`Topic: ${TOPICS[topic]}. Tap for another topic`}>{TOPICS[topic]}<span aria-hidden="true">↻</span></button></h2>
          <p className="lede">The one you&rsquo;d think twice about saying out loud.</p>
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
        <section className="panel result" ref={panelRef}>
          <div className="eyebrow">
            <span>{owner ? (fresh ? '03 — WHERE YOU LANDED' : '03 — YOUR TAKE') : 'CHECK-BACK'}</span>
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
              <Thermometer key={focusTake.id} value={ownS} votes={votesOf(focusTake)} broke={ownTier.key === 'clever'} />
              <p className="count-line stagger s2">{countLine}</p>
              <p className="tier-line stagger s2">{ownTier.key !== 'clever' && votesOf(focusTake) < VOTES_FOR_CROWD
                ? `Early read from the map. Once ${VOTES_FOR_CROWD} people vote, ${owner ? 'yours' : 'its'} gets a real temperature.`
                : owner ? ownTier.own : ownTier.vote}</p>
              <div className="live-status stagger s3" aria-live="polite">
                <i className={live ? 'on' : ''} />
                <span className="micro">SO FAR</span>
                <b className="mono">{live
                  ? (nVotes ? `${nVotes} ${nVotes === 1 ? 'vote' : 'votes'} · ${focusTake.agreeCount} agreed` : 'No votes yet')
                  : statusError ? 'Live count unavailable' : '…'}</b>
              </div>
              <div className="checkback stagger s3">
                <span className="micro">CHECK BACK LATER · ANONYMOUS LINK</span>
                <div className="checkback-row">
                  <input id="checkback" className="mono" readOnly value={checkUrl} onFocus={(e) => e.target.select()} aria-label="Check-back link" />
                  <button className="btn small" onClick={copyLink}>{copied ? 'Copied' : 'Copy'}</button>
                </div>
              </div>
              <div className="row stagger s3">
                {hasMine ? <button className="btn" onClick={openMine}>My takes ({mine.takes.length})</button> : <button className="btn" onClick={startFresh}>Take it</button>}
                <button className="btn primary" onClick={explore}>Explore the map<span className="arrow">→</span></button>
              </div>
            </>
          )}
        </section>
      )}

      {(phase === 'explore' || (phase === 'landed' && !showCard)) && (
        <nav className="dock">
          {focusTake && <button className="btn small" onClick={openCard}>{owner ? 'Your take' : 'This take'}</button>}
          {pathSteps && <button className={`btn small ${pathOn ? 'selected' : ''}`} onClick={togglePath} aria-pressed={pathOn}>{pathOn ? 'Hide my votes' : 'My 6 votes'}</button>}
          {hasMine ? <button className="btn small" onClick={openMine}>My takes</button> : <button className="btn small" onClick={startFresh}>Take the temp check</button>}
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

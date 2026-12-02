'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ThermalMap, fmtCoord } from './thermal-map.js';
import { computePath } from '../lib/path.mjs';
import { heatColor } from './palette.js';
import { agreeFromTemp, tempWord, guessVerdict, predictionVerdict, RUN_KEY, serializeRun, parseRun } from '../lib/temperature.mjs';
import Legend from './Legend.jsx';

const MAX_LEN = 140;
const AUTO_ADVANCE_MS = 9000;
const isMobile = () => typeof window !== 'undefined' && window.innerWidth < 760;

function heatWords(p) {
  if (p >= 85) return 'Burning. Almost nobody on the map has said anything like this.';
  if (p >= 65) return 'Warm. A few people are near you, but not many.';
  if (p >= 35) return 'Lukewarm. You have company.';
  return 'Cool. Plenty of people already think this. Just quietly.';
}

function readRun() { try { return parseRun(localStorage.getItem(RUN_KEY)); } catch { return null; } }
const myIds = () => { try { return JSON.parse(localStorage.getItem('tc-mine') || '[]'); } catch { return []; } };

function DotSplit({ pct }) {
  const n = 40;
  const on = Math.round((pct / 100) * n);
  return (
    <div className="split" aria-label={`${pct}% agree`}>
      <div className="split-dots">{Array.from({ length: n }, (_, i) => <i key={i} className={i < on ? 'on' : ''} />)}</div>
    </div>
  );
}

// Unified temperature scale: Ice cold / common on the left, burning / rare on the right.
function TempSlider({ id, label, value, onChange, disabled, implied }) {
  const word = tempWord(value);
  return (
    <div className={`tslider ${disabled ? 'dim' : ''}`}>
      <div className="tslider-head">
        <label htmlFor={id} className="micro">{label}</label>
        <output className="tslider-val mono" htmlFor={id} style={{ color: disabled ? undefined : heatColor(value / 100) }}>{Math.round(value)}<small>°</small></output>
      </div>
      <div className="tslider-track" style={{ '--v': `${value}%`, '--c': heatColor(value / 100) }}>
        <input id={id} type="range" min="0" max="100" step="1" value={value} disabled={disabled}
          aria-valuetext={`${Math.round(value)} degrees, ${word}`} onChange={(e) => onChange(Number(e.target.value))} />
      </div>
      <div className="tslider-scale">
        <span>ICE COLD<em>COMMON</em></span>
        <span className="tslider-word mono" style={{ color: disabled ? undefined : heatColor(value / 100) }}>{word.toUpperCase()}{implied ? <i> · {implied}</i> : null}</span>
        <span>BURNING<em>RARE</em></span>
      </div>
    </div>
  );
}

// Guess / prediction vs actual on one thermal ramp.
function TempCompare({ guess, actual, guessLabel = 'YOUR GUESS', actualLabel = 'ACTUAL' }) {
  const close = Math.abs(guess - actual) < 13;
  return (
    <div className="tcompare">
      <div className="tcompare-nums">
        <div><span className="micro">{guessLabel}</span><b className="mono" style={{ color: heatColor(guess / 100) }}>{Math.round(guess)}°</b><em>{tempWord(guess)}</em></div>
        <div className="vs mono">VS</div>
        <div><span className="micro">{actualLabel}</span><b className="mono" style={{ color: heatColor(actual / 100) }}>{Number.isInteger(actual) ? actual : actual.toFixed(1)}°</b><em>{tempWord(actual)}</em></div>
      </div>
      <div className="tcompare-bar">
        <div className="heatbar-ramp" />
        <div className="tc-span" style={{ left: `${Math.min(guess, actual)}%`, width: `${Math.abs(guess - actual)}%` }} />
        <div className="tc-mark guess" style={{ left: `${guess}%` }}><span data-side={close && guess < actual ? 'l' : close ? 'r' : 'c'}>YOU</span></div>
        <div className="tc-mark actual" style={{ left: `${actual}%` }}><span data-side={close && actual <= guess ? 'l' : close ? 'r' : 'c'}>ACTUAL</span></div>
      </div>
      <div className="heatbar-scale"><span>ICE COLD · COMMON</span><span>BURNING · RARE</span></div>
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
  const [choice, setChoice] = useState(null);
  const [guess, setGuess] = useState(50);      // temperature 0..100
  const [touched, setTouched] = useState(false);
  const [reveal, setReveal] = useState(null);
  const [votes, setVotes] = useState({});
  const [draft, setDraft] = useState('');
  const [prediction, setPrediction] = useState(50);
  const [predTouched, setPredTouched] = useState(false);
  const [placeError, setPlaceError] = useState(null);
  const [run, setRun] = useState(null);         // my one-shot run (localStorage)
  const [focusId, setFocusId] = useState(null); // take shown in the landing card
  const [status, setStatus] = useState(null);   // live { take, neighbors } for focusId
  const [statusError, setStatusError] = useState(null);
  const [fresh, setFresh] = useState(false);    // landed this session
  const [showCard, setShowCard] = useState(true);
  const [pathOn, setPathOn] = useState(false);
  const [hover, setHover] = useState(null);
  const [autoPaused, setAutoPaused] = useState(false);
  const [autoKey, setAutoKey] = useState(0);
  const [warmSeq, setWarmSeq] = useState(null);
  const [blind, setBlind] = useState(false);
  const [starting, setStarting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState('');

  const warmup = warmSeq || data?.warmup || [];
  const dataReady = Boolean(data);
  const current = warmup[idx];
  const owner = Boolean(run && focusId && run.take.id === focusId);

  // ---- boot: ?reset=1, ?take=<id>, returning visitor ----
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setBlind(q.get('blind') === '1');
    setOrigin(window.location.origin);
    if (q.get('reset') === '1') {
      try { localStorage.removeItem(RUN_KEY); localStorage.removeItem('tc-mine'); } catch {}
      q.delete('reset');
      const qs = q.toString();
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''));
    }
    const r = readRun();
    setRun(r);
    const t = q.get('take');
    if (t && /^[A-Za-z0-9_-]{1,40}$/.test(t)) { setFocusId(t); setPhase('landed'); }
    else if (r) { setFocusId(r.take.id); setPhase('landed'); }
    else setPhase('intro');
  }, []);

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
    if (readRun()) { const r = readRun(); setRun(r); setFocusId(r.take.id); setPhase('landed'); return; }
    setStarting(true);
    try {
      const r = await fetch(`/api/warmup?exclude=${encodeURIComponent(myIds().join(','))}`, { cache: 'no-store' });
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
    if (owner) return { ...run.take, kind: 'user', agreeCount: 0, disagreeCount: 0, agreePct: null, votes: null };
    return null;
  }, [status, focusId, owner, run]);
  const focusNeighbors = useMemo(() => {
    if (status?.take?.id === focusId && status.neighbors?.length) return status.neighbors;
    return owner ? run.neighbors : [];
  }, [status, focusId, owner, run]);
  const myPrediction = focusTake?.prediction ?? (owner ? run.prediction : null);

  const allTakes = useMemo(() => {
    if (!data) return [];
    const list = [...data.seeds, ...data.userTakes];
    for (const w of warmSeq || []) if (!list.some((t) => t.id === w.id)) list.push(w);
    if (focusTake && !list.some((t) => t.id === focusTake.id)) list.push({ ...focusTake, kind: 'user' });
    return list;
  }, [data, focusTake, warmSeq]);

  // ---- map ----
  useEffect(() => {
    const m = new ThermalMap(canvasRef.current, {
      onHover: (h) => setHover(h),
      onPointerWorld: (x, y, z, heat) => {
        if (readoutRef.current) readoutRef.current.textContent = `X ${fmtCoord(x)}   Y ${fmtCoord(y)}   T ${heat == null ? '--.-' : (heat * 100).toFixed(1)}°   Z ${z.toFixed(2)}`;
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
    } else if (phase === 'drop' || phase === 'placing') {
      m.setFocus(null);
      m.fitPoints(warmup.map((w) => m.byId?.get(w.id) || w), mobile ? { x0: 0.08, x1: 0.92, y0: 0.08, y1: 0.3 } : { x0: 0.46, x1: 0.94, y0: 0.14, y1: 0.86 }, 1.6);
    } else m.setFocus(null);
  }, [phase, idx, dataReady, current?.id, revealed, panelLeader]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // ---- warm-up ----
  const lockIn = async () => {
    if (!choice || !current) return;
    const g = Math.round(guess);
    const gPct = agreeFromTemp(g);
    setVotes((v) => ({ ...v, [current.id]: choice }));
    let res;
    try {
      const r = await fetch('/api/vote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ takeId: current.id, vote: choice, guess: gPct }) });
      res = await r.json();
      if (!r.ok) throw new Error(res.error);
    } catch {
      const a = current.agreeCount + (choice === 'agree' ? 1 : 0), d = current.disagreeCount + (choice === 'disagree' ? 1 : 0);
      res = { agreeCount: a, disagreeCount: d, agreePct: Math.round((a / (a + d)) * 1000) / 10, offline: true };
    }
    const pct = Math.round(res.agreePct);
    const actual = 100 - pct; // same rounding as the crowd % shown beside it
    const out = { ...res, pct, guess: g, guessPct: gPct, actual, choice, diff: Math.abs(actual - g), majority: (choice === 'agree') === (pct >= 50) };
    setReveal(out);
    setAutoKey((k) => k + 1);
    mapRef.current?.updateTake(current.id, { agreePct: res.agreePct, agreeCount: res.agreeCount, disagreeCount: res.disagreeCount });
  };

  const next = useCallback(() => {
    setReveal(null); setChoice(null); setGuess(50); setTouched(false); setAutoPaused(false);
    if (idx < warmup.length - 1) setIdx((i) => i + 1);
    else setPhase('drop');
  }, [idx, warmup.length]);

  useEffect(() => {
    if (!reveal || autoPaused) return;
    const t = setTimeout(next, AUTO_ADVANCE_MS);
    return () => clearTimeout(t);
  }, [reveal, autoPaused, next, autoKey]);

  // ---- drop (one take per browser) ----
  const submitTake = async (e) => {
    e?.preventDefault();
    const existing = readRun();
    if (existing) { setRun(existing); setFocusId(existing.take.id); setPhase('landed'); return; }
    const text = draft.trim();
    if (!text) return;
    setPlaceError(null);
    setPhase('placing');
    const started = performance.now();
    try {
      const pred = Math.round(prediction);
      const r = await fetch('/api/place', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, prediction: pred }) });
      const json = await r.json();
      if (!r.ok) { setPlaceError(json.message || 'Could not place that take.'); setPhase('drop'); return; }
      const wait = Math.max(0, 1400 - (performance.now() - started));
      await new Promise((res) => setTimeout(res, wait));
      const m = mapRef.current;
      const steps = computePath(warmup.map((w) => m.byId?.get(w.id) || w), votes, json.take);
      const record = serializeRun({ take: json.take, prediction: pred, neighbors: json.neighbors, steps });
      try {
        localStorage.setItem(RUN_KEY, JSON.stringify(record));
        localStorage.setItem('tc-mine', JSON.stringify([...myIds(), json.take.id].slice(-30)));
      } catch {}
      setRun(record);
      setStatus({ take: { ...json.take, prediction: pred }, neighbors: json.neighbors.slice(0, 3) });
      setFocusId(json.take.id);
      setFresh(true); setShowCard(true); setPathOn(false);
      setPhase('landed');
      try { const q = new URLSearchParams(window.location.search); q.set('take', json.take.id); window.history.replaceState(null, '', `${window.location.pathname}?${q}`); } catch {}
    } catch {
      setPlaceError('Network hiccup. Try again.');
      setPhase('drop');
    }
  };

  const explore = () => { setShowCard(false); setPhase('explore'); };
  const openCard = () => { setShowCard(true); setPhase('landed'); };
  const togglePath = () => setPathOn((p) => !p);
  const backToMine = () => {
    if (!run) return;
    setStatus(null); setFocusId(run.take.id); setPathOn(false); setShowCard(true); setPhase('landed');
    try { window.history.replaceState(null, '', `${window.location.pathname}?take=${run.take.id}`); } catch {}
  };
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

  const stepNo = phase === 'intro' || phase === 'boot' ? 0 : phase === 'warmup' ? 1 : phase === 'drop' || phase === 'placing' ? 2 : 3;
  const takeCount = allTakes.length;
  const live = focusTake && status?.take?.id === focusId;
  const nVotes = live ? (focusTake.votes ?? (focusTake.agreeCount + focusTake.disagreeCount)) : null;
  const actualTemp = focusTake ? Math.round(focusTake.heatPercentile * 10) / 10 : null;

  return (
    <main className={`tc phase-${phase}${pathOn ? ' path-on' : ''}`}>
      <canvas ref={canvasRef} className="map" aria-label="Thermal map of anonymous hot takes. Drag to pan, scroll or pinch to zoom." />

      <header className="chrome-top">
        <div className="brand">
          <span className="wordmark">TEMP CHECK</span>
          <span className="tagline">An anonymous thermal map of hot takes</span>
        </div>
        <ol className="steps">
          {['WARM UP', 'DROP YOUR TAKE', 'WHERE YOU LAND'].map((s, i) => (
            <li key={s} className={stepNo === i + 1 ? 'active' : stepNo > i + 1 ? 'done' : ''}><span>0{i + 1}</span>{s}</li>
          ))}
        </ol>
      </header>

      {phase === 'intro' && (
        <section className="panel intro" ref={panelRef}>
          <div className="eyebrow"><span>TEMP CHECK</span><span className="mono">{takeCount ? `${takeCount} TAKES` : 'LOADING'}</span></div>
          <h1>Is your opinion actually rare?</h1>
          <p className="lede">{blind ? 'Every dot cluster is an anonymous take. Vote, guess how hot each one runs, then add your own and see where it lands.' : 'Every dot cluster is an anonymous take. Ideas lots of people share pool together and run cool. Takes almost nobody shares sit on the edges and burn.'}</p>
          <ul className="howto mono">
            <li><span>01</span>Vote on 6 takes and guess their temperature</li>
            <li><span>02</span>Drop one take of your own, anonymously</li>
            <li><span>03</span>See where it lands, and check back on its votes</li>
          </ul>
          {loadError && <p className="error">Could not load the map ({loadError}). <button className="link" onClick={load}>Retry</button></p>}
          <button className="btn primary wide" disabled={!data || starting} onClick={begin}>Begin<span className="arrow">→</span></button>
          <p className="fine mono">ONE TAKE PER VISITOR · NO ACCOUNTS · NO NAMES</p>
        </section>
      )}

      {phase === 'warmup' && current && (
        <section className={`panel warm ${reveal ? 'is-revealed' : 'is-blind'}`} ref={panelRef} onPointerEnter={() => reveal && setAutoPaused(true)}>
          <div className="eyebrow"><span>01 — WARM UP</span><span className="mono">{idx + 1} / {warmup.length}</span></div>
          <div className="progress">{warmup.map((w, i) => <i key={w.id} className={i < idx ? 'done' : i === idx ? 'now' : ''} />)}</div>
          {current.source && current.source !== 'seed' && (
            <div className="tag-row"><span className="tag">{current.source === 'visitor' && Date.now() - (current.createdAt || 0) < 6 * 3.6e6 ? 'LIVE SUBMISSION' : 'VISITOR TAKE'}</span><span className="mono dimtext">ANONYMOUS</span></div>
          )}
          <blockquote className="take-text">{current.text}</blockquote>

          {!reveal && (
            <>
              <div className="choice" role="group" aria-label="Your vote">
                <button className={`btn ${choice === 'agree' ? 'selected' : ''}`} onClick={() => setChoice('agree')} aria-pressed={choice === 'agree'}>Agree</button>
                <button className={`btn ${choice === 'disagree' ? 'selected' : ''}`} onClick={() => setChoice('disagree')} aria-pressed={choice === 'disagree'}>Disagree</button>
              </div>
              <TempSlider id="guess" label="HOW HOT DOES IT RUN?" value={guess} disabled={!choice}
                onChange={(v) => { setGuess(v); setTouched(true); }} implied={`≈${agreeFromTemp(guess)}% AGREE`} />
              <button className="btn primary wide" disabled={!choice} onClick={lockIn}>{choice ? (touched ? 'Lock in temperature' : `Lock in ${Math.round(guess)}°`) : 'Pick a side first'}<span className="arrow">→</span></button>
              <p className="blind-note mono">ITS SPOT ON THE MAP STAYS HIDDEN UNTIL YOU LOCK IN</p>
            </>
          )}

          {reveal && (
            <div className="reveal">
              <TempCompare guess={reveal.guess} actual={reveal.actual} />
              <div className="reveal-num mono"><b>{reveal.pct}%</b> agree <span className="dimtext">/ {100 - reveal.pct}% disagree</span></div>
              <DotSplit pct={reveal.pct} />
              <dl className="stats mono">
                <div><dt>YOU</dt><dd>{reveal.choice === 'agree' ? 'AGREE' : 'DISAGREE'}</dd></div>
                <div><dt>OFF BY</dt><dd>{reveal.diff}°</dd></div>
                <div><dt>VOTES</dt><dd>{reveal.agreeCount + reveal.disagreeCount}</dd></div>
              </dl>
              <p className="verdict">{reveal.agreeCount + reveal.disagreeCount < 5
                ? <>Early read: only {reveal.agreeCount + reveal.disagreeCount} {reveal.agreeCount + reveal.disagreeCount === 1 ? 'vote' : 'votes'} so far. You just moved the needle for everyone after you.</>
                : <>{guessVerdict(reveal.diff)} {reveal.majority ? 'You are with the majority on this one.' : 'You are in the minority on this one.'}</>}</p>
              <button className="btn primary wide next" onClick={next}>
                {idx < warmup.length - 1 ? 'Next take' : 'Drop your take'}<span className="arrow">→</span>
                {!autoPaused && <span key={autoKey} className="auto" style={{ animationDuration: `${AUTO_ADVANCE_MS}ms` }} />}
              </button>
            </div>
          )}
        </section>
      )}

      {(phase === 'drop' || phase === 'placing') && (
        <section className="panel drop" ref={panelRef}>
          <div className="eyebrow"><span>02 — DROP YOUR TAKE</span><span className="mono">ONE PER VISITOR</span></div>
          <h2>What do you think that nobody says out loud?</h2>
          <form onSubmit={submitTake}>
            <textarea value={draft} maxLength={MAX_LEN} rows={3} disabled={phase === 'placing'} autoFocus
              placeholder="Airport carpet is the best carpet." onChange={(e) => { setDraft(e.target.value); setPlaceError(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submitTake(e); }} aria-label="Your hot take" />
            <div className="field-meta mono"><span>NO NAMES. NO ACCOUNTS.</span><span>{draft.length} / {MAX_LEN}</span></div>
            <TempSlider id="predict" label="HOW HOT WILL YOURS RUN?" value={prediction} disabled={phase === 'placing'}
              onChange={(v) => { setPrediction(v); setPredTouched(true); }} />
            {placeError && <p className="error" role="alert">{placeError}</p>}
            {phase === 'placing' ? (
              <div className="placing mono" aria-live="polite">
                <div><span>MODERATION</span><i /></div>
                <div><span>EMBEDDING</span><i /></div>
                <div><span>FINDING NEIGHBOURS</span><i /></div>
                <div><span>TAKING ITS TEMPERATURE</span><i /></div>
              </div>
            ) : (
              <button className="btn primary wide" type="submit" disabled={draft.trim().length < 6}>{predTouched ? `Place it · I predict ${Math.round(prediction)}°` : 'Place it on the map'}<span className="arrow">→</span></button>
            )}
          </form>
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
              <div className="coords mono"><span>X {fmtCoord(focusTake.x)}</span><span>Y {fmtCoord(focusTake.y)}</span></div>
              <div className="live-status" aria-live="polite">
                <i className={live ? 'on' : ''} />
                <span className="micro">{owner ? 'YOUR TAKE SO FAR' : 'THIS TAKE SO FAR'}</span>
                <b className="mono">{live
                  ? (nVotes ? `${nVotes} ${nVotes === 1 ? 'vote' : 'votes'} · ${Math.round(focusTake.agreePct)}% agreed` : '0 votes so far')
                  : statusError ? 'live count unavailable' : '…'}</b>
              </div>
              {myPrediction != null
                ? <TempCompare guess={myPrediction} actual={actualTemp} guessLabel={owner ? 'YOUR PREDICTION' : 'PREDICTED'} actualLabel="ACTUAL" />
                : (
                  <div className="temp-read">
                    <div className="temp-num mono" style={{ color: heatColor(actualTemp / 100) }}>{actualTemp.toFixed(1)}<small>°</small></div>
                    <div className="temp-copy"><div className="micro">RARER THAN {Math.round(actualTemp)}% OF THE MAP</div></div>
                  </div>
                )}
              <p className="verdict small">{myPrediction != null ? `${predictionVerdict(myPrediction, actualTemp)} ` : ''}<span className="dimtext">{heatWords(actualTemp)}</span></p>
              {focusNeighbors?.length > 0 && (
                <div className="neighbors">
                  <div className="micro">NEAREST TAKES · REAL CROWD</div>
                  <ol>
                    {focusNeighbors.slice(0, 3).map((n, i) => (
                      <li key={n.id}><span className="mono idx">0{i + 1}</span><span className="ntext">{n.text}</span><span className="mono sim">{n.agreePct == null ? 'NEW' : `${Math.round(n.agreePct)}%`}<em>AGREE</em></span></li>
                    ))}
                  </ol>
                </div>
              )}
              <div className="row">
                {pathSteps
                  ? <button className={`btn ${pathOn ? 'selected' : ''}`} onClick={togglePath} aria-pressed={pathOn}>{pathOn ? 'Hide my path' : 'View my 6-vote path'}</button>
                  : (run ? <button className="btn" onClick={backToMine}>My take</button> : <button className="btn" onClick={startFresh}>Take it</button>)}
                <button className="btn primary" onClick={explore}>Explore the map<span className="arrow">→</span></button>
              </div>
              <div className="checkback">
                <span className="micro">CHECK BACK ANYTIME · ANONYMOUS LINK</span>
                <div className="checkback-row">
                  <input id="checkback" className="mono" readOnly value={checkUrl} onFocus={(e) => e.target.select()} aria-label="Check-back link" />
                  <button className="btn small" onClick={copyLink}>{copied ? 'Copied' : 'Copy'}</button>
                </div>
              </div>
            </>
          )}
        </section>
      )}

      {(phase === 'explore' || (phase === 'landed' && !showCard)) && (
        <nav className="dock">
          {focusTake && <button className="btn small" onClick={openCard}>{owner ? 'Your take' : 'This take'}</button>}
          {pathSteps && <button className={`btn small ${pathOn ? 'selected' : ''}`} onClick={togglePath} aria-pressed={pathOn}>{pathOn ? 'Hide path' : 'View my 6-vote path'}</button>}
          {!run && <button className="btn small" onClick={startFresh}>Take the temp check</button>}
        </nav>
      )}

      {hover && !mapRef.current?.pointers.size && (
        <div className="tooltip" style={{ left: hover.sx, top: hover.sy }} data-flip={hover.sx > (typeof window !== 'undefined' ? window.innerWidth - 340 : 9999) ? 'left' : 'right'}>
          <p>{hover.take.text}</p>
          <div className="tooltip-meta mono">
            <span style={{ color: heatColor(hover.take.h ?? hover.take.heatPercentile / 100) }}>■</span>
            <span>HEAT {(hover.take.heatPercentile ?? 50).toFixed(1)}°</span>
            <span>{hover.take.agreePct == null ? 'NO VOTES YET' : `${Math.round(hover.take.agreePct)}% AGREE`}</span>
            {hover.take.kind === 'user' && <span>NEW</span>}
          </div>
        </div>
      )}

      <footer className="chrome-bottom">
        <Legend hideCaption={blind} />
        <div className="count mono">{takeCount ? `${takeCount} TAKES ON THE MAP` : ''}</div>
        <div className="controls">
          <div className="readout mono"><i ref={swatchRef} className="swatch" /><span ref={readoutRef}>X 0.000000   Y 0.000000   T --.-°   Z 1.00</span></div>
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

'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ThermalMap, fmtCoord } from './thermal-map.js';
import { computePath } from '../lib/path.mjs';
import { heatColor } from './palette.js';
import Legend from './Legend.jsx';

const MAX_LEN = 140;
const AUTO_ADVANCE_MS = 9000;

function verdict(diff) {
  if (diff <= 5) return 'Dead on.';
  if (diff <= 12) return 'Close.';
  if (diff <= 25) return 'Not quite.';
  return 'The room surprised you.';
}

function heatWords(p) {
  if (p >= 85) return 'Burning. Almost nobody on the map has said anything like this.';
  if (p >= 65) return 'Warm. A few people are near you, but not many.';
  if (p >= 35) return 'Lukewarm. You have company.';
  return 'Cool. Plenty of people already think this. Just quietly.';
}

function DotSplit({ pct, guess }) {
  const n = 40;
  const on = Math.round((pct / 100) * n);
  return (
    <div className="split" aria-label={`${pct}% agree`}>
      <div className="split-dots">
        {Array.from({ length: n }, (_, i) => <i key={i} className={i < on ? 'on' : ''} />)}
      </div>
      {guess != null && (
        <div className="split-guess" style={{ left: `${guess}%` }}>
          <span>YOUR GUESS</span>
        </div>
      )}
    </div>
  );
}

function HeatBar({ value }) {
  return (
    <div className="heatbar" aria-label={`Heat ${value} of 100`}>
      <div className="heatbar-ramp" />
      <div className="heatbar-mark" style={{ left: `${value}%` }} />
      <div className="heatbar-scale"><span>COMMON</span><span>RARE</span></div>
    </div>
  );
}

export default function TempCheck() {
  const canvasRef = useRef(null);
  const mapRef = useRef(null);
  const panelRef = useRef(null);
  const readoutRef = useRef(null);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [phase, setPhase] = useState('intro');
  const [idx, setIdx] = useState(0);
  const [choice, setChoice] = useState(null);
  const [guess, setGuess] = useState(50);
  const [touched, setTouched] = useState(false);
  const [reveal, setReveal] = useState(null);
  const [votes, setVotes] = useState({});
  const [results, setResults] = useState({});
  const [draft, setDraft] = useState('');
  const [placeError, setPlaceError] = useState(null);
  const [mine, setMine] = useState(null);
  const [showCard, setShowCard] = useState(true);
  const [hover, setHover] = useState(null);
  const [pathStep, setPathStep] = useState(0);
  const [pathDone, setPathDone] = useState(false);
  const [autoPaused, setAutoPaused] = useState(false);
  const [autoKey, setAutoKey] = useState(0);
  const [warmSeq, setWarmSeq] = useState(null);
  const [blind, setBlind] = useState(false);
  const [starting, setStarting] = useState(false);

  const warmup = warmSeq || data?.warmup || [];
  const dataReady = Boolean(data);
  const current = warmup[idx];

  // ---- data ----
  const myIds = () => { try { return JSON.parse(localStorage.getItem('tc-mine') || '[]'); } catch { return []; } };
  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/takes?exclude=${encodeURIComponent(myIds().join(','))}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setData(await r.json());
      setLoadError(null);
    } catch (e) { setLoadError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setBlind(new URLSearchParams(window.location.search).get('blind') === '1'); }, []);
  // live counts + new takes for everyone, every 20s (the warm-up sequence itself stays frozen once started)
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 20000);
    return () => clearInterval(id);
  }, [load]);

  const begin = async () => {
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

  const allTakes = useMemo(() => {
    if (!data) return [];
    const list = [...data.seeds, ...data.userTakes];
    for (const w of warmSeq || []) if (!list.some((t) => t.id === w.id)) list.push(w);
    if (mine && !list.some((t) => t.id === mine.take.id)) list.push(mine.take);
    return list;
  }, [data, mine, warmSeq]);

  // ---- map ----
  useEffect(() => {
    const m = new ThermalMap(canvasRef.current, {
      onHover: (h) => setHover(h),
      onPointerWorld: (x, y, z) => {
        if (readoutRef.current) readoutRef.current.textContent = `X ${fmtCoord(x)}   Y ${fmtCoord(y)}   Z ${z.toFixed(2)}`;
      },
      onPathStep: (s) => setPathStep(s),
      getAvoid: () => {
        const cr = canvasRef.current.getBoundingClientRect();
        return [...document.querySelectorAll('.panel, .caption, .legend, .controls, .brand, .steps, .dock, .count')].map((el) => {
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

  // ---- focus the current warm-up take ----
  const panelLeader = useCallback(() => {
    const el = panelRef.current, c = canvasRef.current;
    if (!el || !c) return null;
    const r = el.getBoundingClientRect(), cr = c.getBoundingClientRect();
    const mobile = window.innerWidth < 760;
    const q = el.querySelector('.take-text');
    const qr = q ? q.getBoundingClientRect() : r;
    return mobile ? { x: r.left + r.width / 2 - cr.left, y: r.top - cr.top } : { x: r.right - cr.left, y: qr.top + Math.min(qr.height, 60) / 2 - cr.top };
  }, []);

  useEffect(() => {
    const m = mapRef.current;
    if (!m || !dataReady) return;
    if (phase === 'warmup' && current) {
      const t = m.byId?.get(current.id) || current;
      const mobile = window.innerWidth < 760;
      m.flyTo(t.x, t.y, mobile ? 1.5 : 1.55, { screenX: mobile ? m.w * 0.5 : Math.max(m.w * 0.64, 560), screenY: mobile ? m.h * 0.28 : m.h * 0.48, duration: 1300 });
      requestAnimationFrame(() => m.setFocus(t, panelLeader()));
    } else if (phase === 'intro') {
      m.setFocus(null);
      m.flyTo(0, 0, 1.02, { screenX: window.innerWidth < 760 ? m.w * 0.5 : m.w * 0.6, duration: 1600 });
    } else if (phase === 'drop' || phase === 'placing') {
      m.setFocus(null);
      m.fitPoints(warmup, window.innerWidth < 760 ? { x0: 0.08, x1: 0.92, y0: 0.08, y1: 0.42 } : { x0: 0.46, x1: 0.94, y0: 0.14, y1: 0.86 }, 1.6);
    } else m.setFocus(null);
  }, [phase, idx, dataReady, current, warmSeq, panelLeader]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onResize = () => { if (phase === 'warmup') mapRef.current?.setLeader(panelLeader()); };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [phase, panelLeader]);
  useEffect(() => {
    if (phase !== 'warmup') return;
    const id = requestAnimationFrame(() => mapRef.current?.setLeader(panelLeader()));
    return () => cancelAnimationFrame(id);
  }, [reveal, choice, phase, panelLeader]);

  // ---- warm-up ----
  const lockIn = async () => {
    if (!choice || !current) return;
    const g = Math.round(guess);
    setVotes((v) => ({ ...v, [current.id]: choice }));
    let res;
    try {
      const r = await fetch('/api/vote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ takeId: current.id, vote: choice, guess: g }) });
      res = await r.json();
      if (!r.ok) throw new Error(res.error);
    } catch {
      const a = current.agreeCount + (choice === 'agree' ? 1 : 0), d = current.disagreeCount + (choice === 'disagree' ? 1 : 0);
      res = { agreeCount: a, disagreeCount: d, agreePct: Math.round((a / (a + d)) * 1000) / 10, offline: true };
    }
    const pct = Math.round(res.agreePct);
    const out = { ...res, pct, guess: g, choice, diff: Math.abs(pct - g), majority: (choice === 'agree') === (pct >= 50) };
    setResults((r) => ({ ...r, [current.id]: out }));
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

  // ---- drop ----
  const submitTake = async (e) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setPlaceError(null);
    setPhase('placing');
    const started = performance.now();
    try {
      const r = await fetch('/api/place', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
      const json = await r.json();
      if (!r.ok) { setPlaceError(json.message || 'Could not place that take.'); setPhase('drop'); return; }
      const wait = Math.max(0, 1400 - (performance.now() - started));
      await new Promise((res) => setTimeout(res, wait));
      setMine(json);
      try { localStorage.setItem('tc-mine', JSON.stringify([...myIds(), json.take.id].slice(-30))); } catch {}
      startPath(json.take);
    } catch {
      setPlaceError('Network hiccup. Try again.');
      setPhase('drop');
    }
  };

  const startPath = useCallback((own) => {
    const m = mapRef.current;
    const steps = computePath(warmup.map((w) => m.byId?.get(w.id) || w), votes, own);
    m.setOwn(null);
    m.setPath(steps);
    const pts = [...steps, ...steps.filter((s) => s.take).map((s) => s.take)];
    const mobile = window.innerWidth < 760;
    m.fitPoints(pts, mobile ? { x0: 0.1, x1: 0.9, y0: 0.12, y1: 0.6 } : { x0: 0.05, x1: 0.66, y0: 0.12, y1: 0.8 }, 2.2, 1300);
    setPhase('path'); setPathDone(false); setPathStep(0); setShowCard(false);
    m.playPath(() => { setPathDone(true); setShowCard(true); m.setOwn(own); });
  }, [warmup, votes]);

  const replay = () => { if (mine) startPath(mine.take); };
  const explore = () => { setShowCard(false); setPhase('explore'); };
  const restart = () => {
    const m = mapRef.current;
    m.setPath(null); m.setOwn(null);
    setVotes({}); setResults({}); setIdx(0); setChoice(null); setReveal(null); setGuess(50); setTouched(false);
    setDraft(''); setMine(null); setPlaceError(null); setPhase('intro'); setHover(null); setWarmSeq(null);
    load();
  };

  const stepNo = phase === 'intro' ? 0 : phase === 'warmup' ? 1 : phase === 'drop' || phase === 'placing' ? 2 : 3;
  const myTake = mine?.take;
  const takeCount = allTakes.length;

  return (
    <main className={`tc phase-${phase}`}>
      <canvas ref={canvasRef} className="map" aria-label="Thermal map of anonymous hot takes. Drag to pan, scroll or pinch to zoom." />

      <header className="chrome-top">
        <div className="brand">
          <span className="wordmark">TEMP CHECK</span>
          <span className="tagline">An anonymous thermal map of hot takes</span>
        </div>
        <ol className="steps">
          {['WARM UP', 'DROP YOUR TAKE', 'YOUR PATH'].map((s, i) => (
            <li key={s} className={stepNo === i + 1 ? 'active' : stepNo > i + 1 ? 'done' : ''}><span>0{i + 1}</span>{s}</li>
          ))}
        </ol>
      </header>

      {phase === 'intro' && (
        <section className="panel intro" ref={panelRef}>
          <div className="eyebrow"><span>TEMP CHECK</span><span className="mono">{takeCount ? `${takeCount} TAKES` : 'LOADING'}</span></div>
          <h1>Is your opinion actually rare?</h1>
          <p className="lede">{blind ? 'Every dot cluster is an anonymous take. Vote, guess the crowd, then add your own and see where it lands.' : 'Every dot cluster is an anonymous take. Ideas lots of people share pool together and run cool. Takes almost nobody shares sit on the edges and burn.'}</p>
          <ul className="howto mono">
            <li><span>01</span>Vote on 6 takes and guess the crowd</li>
            <li><span>02</span>Drop your own, anonymously</li>
            <li><span>03</span>Watch where you land</li>
          </ul>
          {loadError && <p className="error">Could not load the map ({loadError}). <button className="link" onClick={load}>Retry</button></p>}
          <button className="btn primary wide" disabled={!data || starting} onClick={begin}>Begin<span className="arrow">→</span></button>
          <p className="fine mono">NO ACCOUNTS · NO NAMES · NOTHING TO PERFORM</p>
        </section>
      )}

      {phase === 'warmup' && current && (
        <section className="panel warm" ref={panelRef} onPointerEnter={() => reveal && setAutoPaused(true)}>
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
              <div className={`guess ${choice ? '' : 'dim'}`}>
                <div className="guess-head">
                  <label htmlFor="guess" className="micro">WHAT % OF PEOPLE AGREE?</label>
                  <output className="guess-val mono">{Math.round(guess)}<small>%</small></output>
                </div>
                <input id="guess" type="range" min="0" max="100" step="1" value={guess} disabled={!choice}
                  onChange={(e) => { setGuess(Number(e.target.value)); setTouched(true); }} style={{ '--v': `${guess}%` }} />
                <div className="ticks mono"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
              </div>
              <button className="btn primary wide" disabled={!choice} onClick={lockIn}>{choice ? (touched ? 'Lock in guess' : 'Lock in 50%') : 'Pick a side first'}<span className="arrow">→</span></button>
            </>
          )}

          {reveal && (
            <div className="reveal">
              <div className="micro">THE CROWD</div>
              <div className="reveal-num mono"><b>{reveal.pct}%</b> agree <span className="dimtext">/ {100 - reveal.pct}% disagree</span></div>
              <DotSplit pct={reveal.pct} guess={reveal.guess} />
              <dl className="stats mono">
                <div><dt>YOU</dt><dd>{reveal.choice === 'agree' ? 'AGREE' : 'DISAGREE'}</dd></div>
                <div><dt>GUESS</dt><dd>{reveal.guess}%</dd></div>
                <div><dt>OFF BY</dt><dd>{reveal.diff}</dd></div>
                <div><dt>VOTES</dt><dd>{reveal.agreeCount + reveal.disagreeCount}</dd></div>
              </dl>
              <p className="verdict">{reveal.agreeCount + reveal.disagreeCount < 5
                ? <>Early read: only {reveal.agreeCount + reveal.disagreeCount} {reveal.agreeCount + reveal.disagreeCount === 1 ? 'vote' : 'votes'} so far. You just moved the needle for everyone after you.</>
                : <>{verdict(reveal.diff)} {reveal.majority ? 'You are with the majority on this one.' : 'You are in the minority on this one.'}</>}</p>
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
          <div className="eyebrow"><span>02 — DROP YOUR TAKE</span><span className="mono">ANONYMOUS</span></div>
          <h2>What do you think that nobody says out loud?</h2>
          <form onSubmit={submitTake}>
            <textarea value={draft} maxLength={MAX_LEN} rows={4} disabled={phase === 'placing'} autoFocus
              placeholder="Airport carpet is the best carpet." onChange={(e) => { setDraft(e.target.value); setPlaceError(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submitTake(e); }} aria-label="Your hot take" />
            <div className="field-meta mono"><span>NO NAMES. NO ACCOUNTS.</span><span>{draft.length} / {MAX_LEN}</span></div>
            {placeError && <p className="error" role="alert">{placeError}</p>}
            {phase === 'placing' ? (
              <div className="placing mono" aria-live="polite">
                <div><span>MODERATION</span><i /></div>
                <div><span>EMBEDDING</span><i /></div>
                <div><span>FINDING NEIGHBOURS</span><i /></div>
                <div><span>TAKING ITS TEMPERATURE</span><i /></div>
              </div>
            ) : (
              <button className="btn primary wide" type="submit" disabled={draft.trim().length < 6}>Place it on the map<span className="arrow">→</span></button>
            )}
          </form>
        </section>
      )}

      {phase === 'path' && !pathDone && (
        <div className="caption">
          <div className="caption-big">WARMING UP</div>
          <div className="caption-row mono">
            <span>03 — YOUR PATH</span>
            <span>STEP {Math.max(1, pathStep)} / {(warmup.length || 6) + 1}</span>
          </div>
          <div className="caption-text">
            {pathStep >= 1 && pathStep <= warmup.length && warmup[pathStep - 1]
              ? <><span className="micro">{votes[warmup[pathStep - 1].id] === 'agree' ? 'AGREED — PULLED TOWARD' : 'DISAGREED — PUSHED AWAY FROM'}</span>{warmup[pathStep - 1].text}</>
              : <><span className="micro">AND YOU LANDED HERE</span>{myTake?.text}</>}
          </div>
          <button className="btn ghost small" onClick={() => { mapRef.current.showFullPath(); }}>Skip</button>
        </div>
      )}

      {(phase === 'path' && pathDone && showCard && myTake) && (
        <section className="panel result" ref={panelRef}>
          <div className="eyebrow"><span>03 — WHERE YOU LANDED</span><button className="close mono" onClick={explore} aria-label="Hide card">HIDE</button></div>
          <blockquote className="take-text own">{myTake.text}</blockquote>
          <div className="coords mono"><span>X {fmtCoord(myTake.x)}</span><span>Y {fmtCoord(myTake.y)}</span></div>
          <div className="temp-read">
            <div className="temp-num mono" style={{ color: heatColor(myTake.heatPercentile / 100) }}>{myTake.heatPercentile.toFixed(1)}<small>°</small></div>
            <div className="temp-copy">
              <div className="micro">RARER THAN {Math.round(myTake.heatPercentile)}% OF THE MAP</div>
              <p>{heatWords(myTake.heatPercentile)}</p>
            </div>
          </div>
          <HeatBar value={myTake.heatPercentile} />
          {mine?.neighbors?.length > 0 && (
            <div className="neighbors">
              <div className="micro">NEAREST TAKES</div>
              <ol>
                {mine.neighbors.slice(0, 3).map((n, i) => (
                  <li key={n.id}><span className="mono idx">0{i + 1}</span><span className="ntext">{n.text}</span><span className="mono sim">{Math.max(0, n.similarity).toFixed(2)}</span></li>
                ))}
              </ol>
            </div>
          )}
          <div className="row">
            <button className="btn" onClick={replay}>Replay path</button>
            <button className="btn primary" onClick={explore}>Explore the map<span className="arrow">→</span></button>
          </div>
        </section>
      )}

      {(phase === 'explore' || (phase === 'path' && pathDone && !showCard)) && (
        <nav className="dock">
          {myTake && <button className="btn small" onClick={() => { setPhase('path'); setShowCard(true); }}>Your take</button>}
          <button className="btn small" onClick={replay}>Replay path</button>
          <button className="btn small" onClick={restart}>Start over</button>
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
          <div className="readout mono" ref={readoutRef}>X 0.000000   Y 0.000000   Z 1.00</div>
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

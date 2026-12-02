// Shared temperature vocabulary for the unified slider (Step 1 guesses + Step 2 prediction).
// Temperature runs 0 (ice cold / common: nearly everyone agrees) to 100 (burning / rare).
// For a warm-up take the actual temperature is crowd-based: 100 - agree %.
// For your own take (no votes yet) it is the map's rarity percentile.
export const tempFromAgree = (pct) => Math.max(0, Math.min(100, Math.round(100 - pct)));
export const agreeFromTemp = (t) => Math.max(0, Math.min(100, Math.round(100 - t)));

export function tempWord(t) {
  if (t < 15) return 'Ice cold';
  if (t < 35) return 'Cool';
  if (t < 55) return 'Lukewarm';
  if (t < 72) return 'Warm';
  if (t < 87) return 'Hot';
  return 'Burning';
}

export function guessVerdict(diff) {
  if (diff <= 5) return 'Dead on.';
  if (diff <= 12) return 'Close.';
  if (diff <= 25) return 'Not quite.';
  return 'The room surprised you.';
}

export function predictionVerdict(predicted, actual) {
  const d = actual - predicted;
  if (Math.abs(d) <= 8) return 'You read the room. Your take runs about as hot as you thought.';
  if (d > 0) return 'Hotter than you thought: fewer people are anywhere near this one.';
  return 'Cooler than you thought: more people are quietly with you.';
}

// one-shot run record kept in localStorage (no accounts)
export const RUN_KEY = 'tc-run';
export function serializeRun({ take, prediction, neighbors = [], steps = [] }) {
  const slim = (t) => t && { id: t.id, text: t.text, x: t.x, y: t.y, heatPercentile: t.heatPercentile };
  return {
    v: 1,
    take: slim(take),
    prediction: prediction ?? null,
    neighbors: neighbors.slice(0, 3).map((n) => ({ ...slim(n), agreePct: n.agreePct ?? null })),
    steps: steps.map((s) => ({ kind: s.kind, vote: s.vote, x: s.x, y: s.y, take: slim(s.take) })),
    createdAt: Date.now()
  };
}
export function parseRun(raw) {
  try {
    const r = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!r || r.v !== 1 || !r.take?.id || !Number.isFinite(r.take.x)) return null;
    return r;
  } catch { return null; }
}

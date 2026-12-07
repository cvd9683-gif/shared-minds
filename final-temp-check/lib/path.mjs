// The user's trace: Agree pulls the marker toward a take, Disagree pushes it away,
// and the user's own take is the final stop.
export const PATH_DEFAULTS = { pull: 0.5, pushAway: 0.3, bound: 1.12 };

export function computePath(warmup, votes, own, opts = {}) {
  const o = { ...PATH_DEFAULTS, ...opts };
  let m = { x: 0, y: 0 };
  const steps = [{ kind: 'start', x: 0, y: 0 }];
  for (const t of warmup) {
    const v = votes[t.id];
    if (!v) continue;
    const dx = t.x - m.x, dy = t.y - m.y;
    const d = Math.hypot(dx, dy);
    let nx, ny;
    if (v === 'agree') { nx = m.x + dx * o.pull; ny = m.y + dy * o.pull; }
    else {
      const ux = d > 1e-6 ? dx / d : 1, uy = d > 1e-6 ? dy / d : 0;
      nx = m.x - ux * o.pushAway; ny = m.y - uy * o.pushAway;
    }
    nx = Math.max(-o.bound, Math.min(o.bound, nx));
    ny = Math.max(-o.bound, Math.min(o.bound, ny));
    m = { x: nx, y: ny };
    steps.push({ kind: 'vote', vote: v, x: nx, y: ny, take: t });
  }
  if (own) steps.push({ kind: 'own', x: own.x, y: own.y, take: own });
  return steps;
}

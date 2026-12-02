// Deterministic 2D label placement for the white path overlay.
// Each label tries candidate anchors around its box (TR, TL, BL, BR, R, L, T, B) at increasing
// distances; the first spot that collides with no placed label, no box and no UI panel wins.
// Labels pushed away from their box get a short 1px leader tick.

export function overlaps(a, b, m = 0) {
  return a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;
}
function overlapArea(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

export function candidatesFor(anchor, w, h, { gap = 6, rings = [0, 12, 26, 44, 66] } = {}) {
  const out = [];
  const { x, y } = anchor, aw = anchor.w || 0, ah = anchor.h || 0;
  const cx = x + aw / 2, cy = y + ah / 2;
  for (const d of rings) {
    const g = gap + d;
    out.push(
      { x: x + aw - w, y: y - g - h, dir: 'tr', d },
      { x, y: y - g - h, dir: 'tl', d },
      { x, y: y + ah + g, dir: 'bl', d },
      { x: x + aw - w, y: y + ah + g, dir: 'br', d },
      { x: x + aw + g, y: cy - h / 2, dir: 'r', d },
      { x: x - g - w, y: cy - h / 2, dir: 'l', d },
      { x: cx - w / 2, y: y - g - h, dir: 't', d },
      { x: cx - w / 2, y: y + ah + g, dir: 'b', d }
    );
  }
  return out;
}

/**
 * @param labels [{ id, w, h, anchor:{x,y,w,h}, optional?, rings? }] in priority order
 * @param opts { obstacles: rects (boxes), avoid: rects (UI), bounds: {x,y,w,h}, margin }
 * @returns placed [{ ...label, rect, cand, leader, forced }]
 */
export function layoutLabels(labels, { obstacles = [], avoid = [], bounds = null, margin = 3 } = {}) {
  const placed = [];
  const inBounds = (r) => !bounds || (r.x >= bounds.x && r.y >= bounds.y && r.x + r.w <= bounds.x + bounds.w && r.y + r.h <= bounds.y + bounds.h);
  const hitsLabels = (r) => placed.some((p) => overlaps(r, p.rect, margin));
  const hitsUI = (r) => avoid.some((a) => overlaps(r, a, 2));
  const hitsBoxes = (r) => obstacles.some((o) => overlaps(r, o, 1));
  for (const L of labels) {
    const cands = candidatesFor(L.anchor, L.w, L.h, L.rings ? { rings: L.rings } : undefined);
    let pick = null;
    // pass 1: clear of labels, boxes and UI. pass 2: may cross other boxes (never labels/UI)
    for (const strict of [true, false]) {
      for (const c of cands) {
        const r = { x: Math.round(c.x), y: Math.round(c.y), w: L.w, h: L.h };
        if (!inBounds(r) || hitsUI(r) || hitsLabels(r) || (strict && hitsBoxes(r))) continue;
        pick = { r, c };
        break;
      }
      if (pick) break;
    }
    if (!pick && L.optional) continue;
    let forced = false;
    if (!pick) {
      // last resort for required labels: least overlap with already placed labels
      let best = Infinity;
      for (const c of cands) {
        const r = { x: Math.round(c.x), y: Math.round(c.y), w: L.w, h: L.h };
        const cost = placed.reduce((s, p) => s + overlapArea(r, p.rect), 0) + (inBounds(r) ? 0 : 1e5) + (hitsUI(r) ? 1e5 : 0);
        if (cost < best) { best = cost; pick = { r, c }; }
      }
      forced = best > 0;
    }
    placed.push({ ...L, rect: pick.r, cand: pick.c, leader: pick.c.d > 0, forced });
  }
  return placed;
}

// nearest points between an anchor rect and a label rect (for the leader tick)
export function leaderSegment(a, r) {
  const ax = Math.max(a.x, Math.min(r.x + r.w / 2, a.x + (a.w || 0)));
  const ay = Math.max(a.y, Math.min(r.y + r.h / 2, a.y + (a.h || 0)));
  const bx = Math.max(r.x, Math.min(ax, r.x + r.w));
  const by = Math.max(r.y, Math.min(ay, r.y + r.h));
  return [ax, ay, bx, by];
}

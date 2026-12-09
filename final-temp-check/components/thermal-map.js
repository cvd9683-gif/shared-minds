// Imperative high-DPI canvas renderer for the Temp Check halftone thermal map.
// - Field: Gaussian splat of every take into a grid (density + heat), sampled bilinearly.
// - Dots: a world-anchored lattice with level-of-detail, three dot scales (coarse grey,
//   medium purple, fine ice/ochre/orange/red) like a halftone print. Cached in an
//   offscreen layer and re-rendered only when the view changes.
// - Ambient (while the camera is still): dots under a slowly drifting, world-anchored heat-wave
//   mask are redrawn swollen and one tint brighter, so the print breathes and shimmers like a
//   live thermal camera while the base layer stays cached (crisp vector dots, no blur).
// - Overlay (every frame): take nodes, target rings, focus box, white path trace, hover pixels
//   tinted by the real field temperature under the cursor, landing target box.
import { BG, ACCENT, TIERS, HOT_TINT, tierIndex, heatColor, currentLook } from './palette.js';
import { standOut, tierFor, votesOf, VOTES_FOR_CROWD, TOPICS } from '../lib/standout.mjs';

// Label for a take's own box: under 5 votes it is only leaning, like the thermometer says.
const ownLabel = (t) => { const v = votesOf(t), short = tierFor(standOut(t), { own: true, votes: v }).short; return v < VOTES_FOR_CROWD ? `LEANING ${short}` : short; };
import { layoutLabels, leaderSegment } from './labels.js';

const G = 256;          // field grid resolution
const B = 1.32;         // field world half-extent
const SIGMA = 0.072;    // splat radius (world)
const SIGMA_B = 0.03;   // bloom look: tight splat so heat only blooms right around real takes
const SIGMA_W = 0.075;  // weather look: smooth temperature field around the takes (canvas Shape 1)
const DOT_PX = 6.2;     // target fine-dot pitch on screen at zoom 1 (css px)
const MONO = '10px "IBM Plex Mono", "JetBrains Mono", ui-monospace, Menlo, monospace';
const MONO_S = '9px "IBM Plex Mono", "JetBrains Mono", ui-monospace, Menlo, monospace';
const SANS_CAPS = '500 9px "Helvetica Neue", Helvetica, Inter, Arial, sans-serif';
const SANS_CAPS_B = '600 10px "Helvetica Neue", Helvetica, Inter, Arial, sans-serif';
const MASK_PX = 14;      // ambient mask cell (css px)
const SWELL = [1.14, 1.16, 1.4, 1.4, 1.38, 1.36]; // ambient dot swell per tier

function hash2(i, j, k = 0) {
  let h = (i * 374761393 + j * 668265263 + k * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function smooth(t) { return t * t * (3 - 2 * t); }
function vnoise(x, y, seed = 0) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = smooth(x - xi), yf = smooth(y - yi);
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed), c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
}
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mod = (a, n) => ((a % n) + n) % n;
export const fmtCoord = (v) => (v * 100).toFixed(6);

export class ThermalMap {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.layer = document.createElement('canvas');
    this.lctx = this.layer.getContext('2d');
    this.ambient = !(typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
    this.ambientLevel = 0;
    this.ambQ = 1;          // adaptive ambient density (drops on slow renderers to hold 60 fps)
    this.ambC = document.createElement('canvas');
    this.actx = this.ambC.getContext('2d');
    this.cursorHeat = null;
    this.landing = null;
    this.pathSeg = 820; this.pathHold = 260;
    this.opts = opts;
    this.view = { cx: 0, cy: 0, zoom: 1 };
    this.layerView = null;
    this.lastLayerRender = 0;
    this.takes = [];
    this.dens = new Float32Array(G * G);
    this.heat = new Float32Array(G * G);
    this.densB = new Float32Array(G * G);
    this.heatB = new Float32Array(G * G);
    this.densW = new Float32Array(G * G);
    this.heatW = new Float32Array(G * G);
    this.focus = null; this.leader = null; this.own = null;
    this.path = null; this.pathStart = 0; this.pathDone = true;
    this.hover = null; this.pointer = null; this.pinned = null;
    this.flight = null; this.fitRegion = null;
    this.pointers = new Map();
    this.dragMoved = 0;
    this.t0 = performance.now();
    this.destroyed = false;
    this._bind();
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.raf = requestAnimationFrame(this._frame);
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    const c = this.canvas;
    c.removeEventListener('pointerdown', this._down);
    window.removeEventListener('pointermove', this._move);
    window.removeEventListener('pointerup', this._up);
    window.removeEventListener('pointercancel', this._up);
    c.removeEventListener('wheel', this._wheel);
    c.removeEventListener('pointerleave', this._leave);
  }

  // ---------- geometry ----------
  get baseScale() { return Math.min(this.w, this.h) / 2.3; }
  get scale() { return this.baseScale * this.view.zoom; }
  w2s(x, y, v = this.view) {
    const s = this.baseScale * v.zoom;
    return [(x - v.cx) * s + this.w / 2, (y - v.cy) * s + this.h / 2];
  }
  s2w(sx, sy, v = this.view) {
    const s = this.baseScale * v.zoom;
    return [(sx - this.w / 2) / s + v.cx, (sy - this.h / 2) / s + v.cy];
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.layer.width = this.canvas.width; this.layer.height = this.canvas.height;
    this.ambC.width = this.canvas.width; this.ambC.height = this.canvas.height;
    this.mW = Math.ceil(this.w / MASK_PX) + 1; this.mH = Math.ceil(this.h / MASK_PX) + 1;
    this.maskA = new Float32Array(this.mW * this.mH);
    this.layerView = null;
  }

  // ---------- data ----------
  setTakes(takes) {
    // h = how much a take stands out (0 blends in, 1 stands out): crowd votes, else map rarity
    this.takes = takes.map((t) => ({ ...t, h: clamp(standOut(t) / 100, 0, 1), a: t.agreePct == null ? null : t.agreePct / 100 }));
    this.byId = new Map(this.takes.map((t) => [t.id, t]));
    this._buildTopics();
    this.hottest = [...this.takes].filter((t) => !t.mine).sort((a, b) => b.h - a.h).slice(0, 5);
    this._buildField();
    this._buildSparks();
    this.layerView = null;
  }

  updateTake(id, patch) {
    const t = this.byId?.get(id);
    if (!t) return;
    Object.assign(t, patch);
    if (patch.agreePct != null) t.a = patch.agreePct / 100;
    t.h = clamp(standOut(t) / 100, 0, 1);
  }

  // Topic labels sit where each topic actually concentrates: the take with the most
  // same-topic neighbours nearby. Topics that never gather in one place get no label.
  _buildTopics() {
    const by = new Map();
    for (const t of this.takes) if (t.topic && TOPICS[t.topic] && t.kind !== 'user') (by.get(t.topic) || by.set(t.topic, []).get(t.topic)).push(t);
    const out = [];
    for (const [key, list] of by) {
      let best = null, bestN = 0;
      for (const a of list) {
        const nb = list.filter((b) => Math.hypot(a.x - b.x, a.y - b.y) < 0.2);
        if (nb.length > bestN) { bestN = nb.length; best = nb; }
      }
      if (bestN < 4) continue;
      out.push({ key, label: TOPICS[key].toUpperCase(), n: bestN, x: best.reduce((q, b) => q + b.x, 0) / bestN, y: best.reduce((q, b) => q + b.y, 0) / bestN });
    }
    this.topics = out.sort((a, b) => b.n - a.n);
  }

  _buildField() {
    const dens = this.dens.fill(0), heat = this.heat.fill(0);
    const cell = (2 * B) / G;
    const rad = Math.ceil((SIGMA * 3) / cell);
    const inv = 1 / (2 * SIGMA * SIGMA);
    for (const t of this.takes) {
      const gx = (t.x + B) / cell, gy = (t.y + B) / cell;
      const ix = Math.round(gx), iy = Math.round(gy);
      for (let j = Math.max(0, iy - rad); j <= Math.min(G - 1, iy + rad); j++) {
        const wy = j * cell - B;
        for (let i = Math.max(0, ix - rad); i <= Math.min(G - 1, ix + rad); i++) {
          const wx = i * cell - B;
          const d2 = (wx - t.x) ** 2 + (wy - t.y) ** 2;
          const k = Math.exp(-d2 * inv);
          dens[j * G + i] += k;
          heat[j * G + i] += k * t.h;
        }
      }
    }
    // normalise density by a high percentile so a dense consensus core saturates
    const vals = [];
    for (let i = 0; i < dens.length; i += 7) if (dens[i] > 0.02) vals.push(dens[i]);
    vals.sort((a, b) => a - b);
    const p = vals[Math.floor(vals.length * 0.93)] || 1;
    for (let i = 0; i < dens.length; i++) {
      heat[i] = dens[i] > 1e-6 ? heat[i] / dens[i] : 0.5;
      dens[i] = dens[i] / p;
    }
    this._buildBloom();
  }

  // Bloom look (canvas Option F): heat is drawn only where takes actually are. Density is the
  // raw sum of unit splats (1 = one take right here), colour is each take's rank on this map,
  // so the full range from room temp to scorching always shows up.
  _buildBloom() {
    const dens = this.densB.fill(0), heat = this.heatB.fill(0);
    const cell = (2 * B) / G, rad = Math.ceil((SIGMA_B * 3) / cell), inv = 1 / (2 * SIGMA_B * SIGMA_B);
    const sorted = this.takes.map((t) => t.h).sort((a, b) => a - b), n = sorted.length;
    const rank = (v) => {
      if (n < 2) return v;
      let lo = 0, hi = n - 1;
      while (lo < n && sorted[lo] < v) lo++;
      while (hi > 0 && sorted[hi] > v) hi--;
      return (lo + hi) / 2 / (n - 1);
    };
    for (const t of this.takes) {
      const r = rank(t.h);
      const ix = Math.round((t.x + B) / cell), iy = Math.round((t.y + B) / cell);
      for (let j = Math.max(0, iy - rad); j <= Math.min(G - 1, iy + rad); j++) {
        const wy = j * cell - B;
        for (let i = Math.max(0, ix - rad); i <= Math.min(G - 1, ix + rad); i++) {
          const wx = i * cell - B;
          const k = Math.exp(-((wx - t.x) ** 2 + (wy - t.y) ** 2) * inv);
          dens[j * G + i] += k;
          heat[j * G + i] += k * r;
        }
      }
    }
    for (let i = 0; i < dens.length; i++) heat[i] = dens[i] > 1e-6 ? heat[i] / dens[i] : 0.5;
    this._buildWeather();
  }

  // Weather look (canvas Shape 1): a smooth temperature field, the weighted average of nearby
  // takes' own temperatures, drawn as an even grid of dots. Each take sits on top as a crisp point.
  _buildWeather() {
    const dens = this.densW.fill(0), heat = this.heatW.fill(0);
    const cell = (2 * B) / G, rad = Math.ceil((SIGMA_W * 3) / cell), inv = 1 / (2 * SIGMA_W * SIGMA_W);
    for (const t of this.takes) {
      const ix = Math.round((t.x + B) / cell), iy = Math.round((t.y + B) / cell);
      for (let j = Math.max(0, iy - rad); j <= Math.min(G - 1, iy + rad); j++) {
        const wy = j * cell - B;
        for (let i = Math.max(0, ix - rad); i <= Math.min(G - 1, ix + rad); i++) {
          const wx = i * cell - B;
          const k = Math.exp(-((wx - t.x) ** 2 + (wy - t.y) ** 2) * inv);
          dens[j * G + i] += k;
          heat[j * G + i] += k * t.h;
        }
      }
    }
    for (let i = 0; i < dens.length; i++) heat[i] = dens[i] > 1e-6 ? heat[i] / dens[i] : 0.5;
  }

  _sample(x, y, d = this.dens, h = this.heat) {
    const cell = (2 * B) / G;
    const gx = (x + B) / cell, gy = (y + B) / cell;
    const i = Math.floor(gx), j = Math.floor(gy);
    if (i < 0 || j < 0 || i >= G - 1 || j >= G - 1) return null;
    const fx = gx - i, fy = gy - j;
    const k = j * G + i;
    const den = d[k] * (1 - fx) * (1 - fy) + d[k + 1] * fx * (1 - fy) + d[k + G] * (1 - fx) * fy + d[k + G + 1] * fx * fy;
    const he = h[k] * (1 - fx) * (1 - fy) + h[k + 1] * fx * (1 - fy) + h[k + G] * (1 - fx) * fy + h[k + G + 1] * fx * fy;
    return [den, he];
  }

  // temperature + visibility at a world point. Returns -1 when the point is empty (black).
  // The field is sampled through a domain warp so cluster edges come out ragged and
  // organic (like a halftone thermal print), not concentric rings.
  temp(x, y, i, j) {
    if (currentLook() === 'weather') {
      const s = this._sample(x, y, this.densW, this.heatW);
      if (!s || s[0] < 0.15) return -1;
      return clamp(s[1], 0, 1);
    }
    if (currentLook() === 'bloom') {
      const s = this._sample(x, y, this.densB, this.heatB);
      if (!s) return -1;
      const [den, he] = s;
      if (den < 0.14) return -1;
      // thin, slightly broken edge so blooms fade out like ink rather than a hard disc
      if (den < 0.45 && hash2(i, j, 9) > (den - 0.14) / 0.31) return -1;
      return clamp(0.78 * he + 0.22 * (1 - Math.min(1, den / 2.2)), 0, 1);
    }
    const w1 = vnoise(x * 3.2 + 11.7, y * 3.2 - 4.3, 7) + 0.5 * vnoise(x * 7.1, y * 7.1, 8);
    const w2 = vnoise(x * 3.2 - 8.1, y * 3.2 + 2.9, 9) + 0.5 * vnoise(x * 7.3 + 5, y * 7.3, 10);
    const s = this._sample(x + (w1 - 0.75) * 0.13, y + (w2 - 0.75) * 0.13);
    if (!s) return -1;
    const [den, he] = s;
    const n1 = vnoise(x * 11 + 3.1, y * 11 - 7.4, 1);
    const n2 = vnoise(x * 31, y * 31, 2);
    const q = hash2(i, j, 9);
    const dsat = Math.min(1, Math.pow(den, 0.6));
    const vis = Math.pow(den, 0.5) + (n1 - 0.5) * 0.3 + (n2 - 0.5) * 0.16;
    if (vis < 0.2) return -1;
    let t = 0.55 * he + 0.45 * (1 - dsat);
    t += (n1 - 0.5) * 0.24 + (n2 - 0.5) * 0.14;
    // sparse speckle: occasional stray dots of a neighbouring tier, like the reference print
    if (q < 0.035) t += 0.16; else if (q > 0.975) t -= 0.16;
    return clamp(t, 0, 1);
  }

  // ---------- dot layer ----------
  _lod(zoom) {
    const f0 = DOT_PX / this.baseScale;
    const level = Math.max(0, Math.round(Math.log2(zoom) - 0.1));
    return f0 / Math.pow(2, level);
  }

  get pad() { return Math.round(Math.max(this.w, this.h) * 0.22); }

  _renderLayer() {
    const ctx = this.lctx, dpr = this.dpr, v = { ...this.view }, pad = this.pad;
    const lw = Math.round((this.w + 2 * pad) * dpr), lh = Math.round((this.h + 2 * pad) * dpr);
    if (this.layer.width !== lw || this.layer.height !== lh) { this.layer.width = lw; this.layer.height = lh; }
    const s = this.baseScale * v.zoom;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, lw, lh);
    ctx.setTransform(dpr, 0, 0, dpr, pad * dpr, pad * dpr);
    const f = this._lod(v.zoom);
    const fpx = f * s;
    const [x0, y0] = this.s2w(-pad - fpx * 4, -pad - fpx * 4, v);
    const [x1, y1] = this.s2w(this.w + pad + fpx * 4, this.h + pad + fpx * 4, v);
    const i0 = Math.floor(x0 / f / 4) * 4, i1 = Math.ceil(x1 / f), j0 = Math.floor(y0 / f / 4) * 4, j1 = Math.ceil(y1 / f);
    const ni = i1 - i0 + 1, nj = j1 - j0 + 1;
    // one temperature evaluation per lattice point, then tier logic is pure lookup
    const T = new Int8Array(ni * nj);
    for (let j = 0; j < nj; j++) {
      for (let i = 0; i < ni; i++) {
        const gi = i + i0, gj = j + j0;
        const t = this.temp(gi * f, gj * f, gi, gj);
        T[j * ni + i] = t < 0 ? -1 : tierIndex(t);
      }
    }
    const tierAt = (gi, gj) => T[(gj - j0) * ni + (gi - i0)];
    const paths = TIERS.map(() => new Path2D());
    const bloom = currentLook() === 'bloom', weather = currentLook() === 'weather', empty = new Path2D();
    const ox = this.w / 2 - v.cx * s, oy = this.h / 2 - v.cy * s;
    const DX = [], DY = [], DR = [], DK = [];
    const dot = (k, cx, cy, r) => {
      if (bloom) r *= 0.62; // Option F: smaller dots, more air between them
      paths[k].moveTo(cx + r, cy); paths[k].arc(cx, cy, r, 0, Math.PI * 2);
      DX.push(cx); DY.push(cy); DR.push(r); DK.push(k);
    };
    for (let gj = j0; gj <= j1; gj++) {
      for (let gi = i0; gi <= i1; gi++) {
        if (weather) { // even grid: one same-size dot per lattice point, coloured by the field
          const t = tierAt(gi, gj);
          if (t >= 0) dot(t, gi * f * s + ox, gj * f * s + oy, 0.21 * fpx);
          continue;
        }
        const a4i = gi - mod(gi, 4), a4j = gj - mod(gj, 4);
        const t4 = tierAt(a4i, a4j);
        if (t4 === 0) {
          if (gi === a4i && gj === a4j) dot(0, (gi + 1.5) * f * s + ox, (gj + 1.5) * f * s + oy, TIERS[0].r * fpx);
          continue;
        }
        const a2i = gi - mod(gi, 2), a2j = gj - mod(gj, 2);
        const t2 = tierAt(a2i, a2j);
        if (t2 === 1) {
          if (gi === a2i && gj === a2j) dot(1, (gi + 0.5) * f * s + ox, (gj + 0.5) * f * s + oy, TIERS[1].r * fpx);
          continue;
        }
        let t1 = tierAt(gi, gj);
        if (t1 < 0) {
          if (bloom && !mod(gi, 2) && !mod(gj, 2)) { const px = gi * f * s + ox, py = gj * f * s + oy; empty.rect(px - 0.5, py - 0.5, 1, 1); }
          continue;
        }
        if (t1 < 2) t1 = 2; // stray coarse-tier sample inside a fine block: draw as ice
        dot(t1, gi * f * s + ox, gj * f * s + oy, TIERS[t1].r * fpx);
      }
    }
    if (bloom) { ctx.fillStyle = 'rgba(244,244,241,0.06)'; ctx.fill(empty); }
    if (weather) ctx.globalAlpha = 0.6;
    TIERS.forEach((tier, k) => { ctx.fillStyle = tier.color; ctx.fill(paths[k]); });
    ctx.globalAlpha = 1;
    this.dots = { x: Float32Array.from(DX), y: Float32Array.from(DY), r: Float32Array.from(DR), k: Uint8Array.from(DK), n: DX.length };
    this.ambPaths = null;
    this.layerView = v;
    this.layerPad = pad;
    this.layerF = f;
  }

  _buildSparks() {
    const sparks = [];
    const hot = this.takes.filter((t) => t.h > 0.72);
    let n = 0;
    for (const t of hot) {
      for (let k = 0; k < 5; k++) {
        const a = hash2(n, k, 3) * Math.PI * 2, r = hash2(n, k, 4) * SIGMA * 1.3;
        sparks.push({ x: t.x + Math.cos(a) * r, y: t.y + Math.sin(a) * r, ph: hash2(n, k, 5) * Math.PI * 2, sp: 0.6 + hash2(n, k, 6) * 1.4 });
      }
      n++;
    }
    this.sparks = sparks;
  }

  // ---------- camera ----------
  flyTo(x, y, zoom, { screenX, screenY, duration = 1100 } = {}) {
    const z = clamp(zoom ?? this.view.zoom, 0.55, 9);
    const sx = screenX ?? this.w / 2, sy = screenY ?? this.h / 2;
    const s = this.baseScale * z;
    const to = { cx: x - (sx - this.w / 2) / s, cy: y - (sy - this.h / 2) / s, zoom: z };
    this.flight = { from: { ...this.view }, to, start: performance.now(), duration };
  }
  // A hop between takes: pull back mid-flight (zoom dips by `lift` at the halfway point), then dive in,
  // so moving between two takes reads as travelling across the map rather than sliding.
  travelTo(x, y, zoom, { lift = 2.2, duration = 2200, ...rest } = {}) {
    this.flyTo(x, y, zoom, { duration, ...rest });
    if (this.flight) this.flight.lift = lift;
  }

  fitPoints(pts, region = { x0: 0.1, x1: 0.9, y0: 0.14, y1: 0.86 }, maxZoom = 2.6, duration = 1200) {
    if (!pts.length) return;
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    for (const p of pts) { minx = Math.min(minx, p.x); maxx = Math.max(maxx, p.x); miny = Math.min(miny, p.y); maxy = Math.max(maxy, p.y); }
    const rw = (region.x1 - region.x0) * this.w, rh = (region.y1 - region.y0) * this.h;
    const zx = rw / (Math.max(0.05, maxx - minx) * this.baseScale);
    const zy = rh / (Math.max(0.05, maxy - miny) * this.baseScale);
    const z = clamp(Math.min(zx, zy), 0.6, maxZoom);
    this.flyTo((minx + maxx) / 2, (miny + maxy) / 2, z, { screenX: ((region.x0 + region.x1) / 2) * this.w, screenY: ((region.y0 + region.y1) / 2) * this.h, duration });
  }

  zoomBy(f, sx = this.w / 2, sy = this.h / 2) {
    this.flight = null;
    const [wx, wy] = this.s2w(sx, sy);
    const z = clamp(this.view.zoom * f, 0.55, 9);
    const s = this.baseScale * z;
    this.view = { cx: wx - (sx - this.w / 2) / s, cy: wy - (sy - this.h / 2) / s, zoom: z };
  }
  animateZoom(f) {
    const z = clamp(this.view.zoom * f, 0.55, 9);
    const s = this.baseScale * z;
    const [wx, wy] = this.s2w(this.w / 2, this.h / 2);
    this.flight = { from: { ...this.view }, to: { cx: wx, cy: wy, zoom: z }, start: performance.now(), duration: 380 };
    void s;
  }
  reset() { this.flyTo(0, 0, 1, { duration: 900 }); }

  // ---------- overlays ----------
  setMode(mode) { this.mode = mode; }
  setFocus(take, leader) { this.focus = take ? { take, since: performance.now() } : null; this.leader = leader || null; }
  setLeader(leader) { this.leader = leader; }
  setOwn(take) { this.own = take; }
  // Step 3 landing reveal: ENTRAR EN CALOR target box on the visitor's take + nearest takes.
  setLanding(take, neighbors = []) { this.landing = take ? { take, neighbors, since: performance.now() } : null; }
  setAmbient(on) { this.ambient = on; }
  // temperature (0..1) of the real thermal field at a world point; null in empty space
  heatAt(x, y) {
    const f = this.layerF || this._lod(this.view.zoom);
    const t = this.temp(x, y, Math.round(x / f), Math.round(y / f));
    if (t >= 0) return t;
    const s = this._sample(x, y);
    return s && s[0] > 0.04 ? clamp(s[1], 0, 1) : null;
  }
  setPath(steps) { this.path = steps; this.pathDone = !steps; }
  playPath(onDone, { fast = false } = {}) {
    if (!this.path) return;
    this.pathSeg = fast ? 380 : 820; this.pathHold = fast ? 90 : 260;
    this.pathStart = performance.now() + (fast ? 650 : 500);
    this.pathDone = false;
    this.onPathDone = onDone;
  }
  showFullPath() { this.pathStart = performance.now() - 1e6; }

  // ---------- input ----------
  _bind() {
    const c = this.canvas;
    this._down = (e) => {
      c.setPointerCapture?.(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.flight = null;
      this.dragMoved = 0;
      this.downAt = { x: e.clientX, y: e.clientY, t: performance.now() };
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: this.view.zoom };
      }
      c.style.cursor = 'grabbing';
    };
    this._move = (e) => {
      const r = this.canvas.getBoundingClientRect();
      const lx = e.clientX - r.left, ly = e.clientY - r.top;
      if (this.pointers.has(e.pointerId)) {
        const prev = this.pointers.get(e.pointerId);
        const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        this.dragMoved += Math.abs(dx) + Math.abs(dy);
        if (this.pointers.size === 1) {
          const s = this.scale;
          this.view = { ...this.view, cx: this.view.cx - dx / s, cy: this.view.cy - dy / s };
        } else if (this.pointers.size === 2 && this.pinch) {
          const [a, b] = [...this.pointers.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
          this.zoomBy((this.pinch.zoom * (d / this.pinch.d)) / this.view.zoom, mx, my);
        }
        if (this.dragMoved > 4) { this.hover = null; this.opts.onHover?.(null); }
        return;
      }
      if (e.target !== this.canvas) { if (this.pointer) this._leave(); return; }
      this.pointer = { x: lx, y: ly, t: performance.now() };
      this._updateHover(lx, ly, e.pointerType);
    };
    this._up = (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      this.canvas.style.cursor = '';
      if (this.dragMoved < 6 && this.downAt) {
        const r = this.canvas.getBoundingClientRect();
        const lx = e.clientX - r.left, ly = e.clientY - r.top;
        this.pointer = { x: lx, y: ly, t: performance.now() };
        this._updateHover(lx, ly, e.pointerType, true);
        if (this.pinned) this.opts.onSelect?.(this.pinned);
      }
    };
    this._wheel = (e) => {
      e.preventDefault();
      const r = this.canvas.getBoundingClientRect();
      const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018));
      this.zoomBy(f, e.clientX - r.left, e.clientY - r.top);
    };
    this._leave = () => { this.pointer = null; if (!this.pinned) { this.hover = null; this.opts.onHover?.(null); } };
    c.addEventListener('pointerdown', this._down);
    window.addEventListener('pointermove', this._move);
    window.addEventListener('pointerup', this._up);
    window.addEventListener('pointercancel', this._up);
    c.addEventListener('wheel', this._wheel, { passive: false });
    c.addEventListener('pointerleave', this._leave);
  }

  nearest(sx, sy, maxPx = 26) {
    let best = null, bd = maxPx * maxPx;
    for (const t of this.takes) {
      const [x, y] = this.w2s(t.x, t.y);
      const d = (x - sx) ** 2 + (y - sy) ** 2;
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  _updateHover(sx, sy, pointerType, isTap = false) {
    const maxPx = pointerType === 'touch' ? 36 : 26;
    const t = this.nearest(sx, sy, maxPx);
    if (isTap) this.pinned = t || null;
    if (!t && this.pinned && !isTap) return;
    if (t !== this.hover) {
      this.hover = t;
      this.opts.onHover?.(t ? this._hoverInfo(t) : null);
    } else if (t) this.opts.onHover?.(this._hoverInfo(t));
    if (this.opts.onPointerWorld) { const [wx, wy] = this.s2w(sx, sy); this.opts.onPointerWorld(wx, wy, this.view.zoom, this.heatAt(wx, wy)); }
  }

  _hoverInfo(t) { const [x, y] = this.w2s(t.x, t.y); return { take: t, sx: x, sy: y }; }

  // ---------- frame ----------
  _frame = (now) => {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this._frame);
    if (this.flight) {
      const { from, to, start, duration } = this.flight;
      const k = clamp((now - start) / duration, 0, 1);
      const e = ease(k);
      // zoom interpolated geometrically for a natural fly
      const z = from.zoom * Math.pow(to.zoom / from.zoom, e) / Math.pow(this.flight.lift || 1, Math.sin(Math.PI * k));
      this.view = { cx: from.cx + (to.cx - from.cx) * e, cy: from.cy + (to.cy - from.cy) * e, zoom: z };
      if (k >= 1) this.flight = null;
    }
    const v = this.view;
    const pv = this._prevView;
    const moving = !pv || pv.cx !== v.cx || pv.cy !== v.cy || pv.zoom !== v.zoom;
    if (moving) this.lastViewChange = now;
    this._prevView = { ...v };
    const L = this.layerView;
    let needs = !L;
    let ax = 0, ay = 0, k = 1;
    if (L) {
      k = v.zoom / L.zoom;
      [ax, ay] = this.w2s(...this.s2w(-this.layerPad, -this.layerPad, L));
      const drift = Math.max(Math.abs(ax + this.layerPad * k), Math.abs(ay + this.layerPad * k));
      const differs = L.cx !== v.cx || L.cy !== v.cy || L.zoom !== v.zoom;
      const idle = !this.flight && this.pointers.size === 0 && now - this.lastViewChange > 110;
      needs = (differs && idle) || k > 1.3 || k < 0.77 || drift > this.layerPad * 0.85;
    }
    if (needs) {
      this._renderLayer();
      [ax, ay] = this.w2s(...this.s2w(-this.layerPad, -this.layerPad, this.layerView));
      k = v.zoom / this.layerView.zoom;
    }
    const changed = moving;
    const ctx = this.ctx, dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const t = (now - this.t0) / 1000;
    // Ambient breathing runs while the camera is still (dot set rebuilt + rasterised at ~20 Hz into
    // a cached canvas, blitted every frame, density adapts to the renderer); it drops out
    // instantly while panning/zooming so interaction stays at full frame rate.
    const still = !this.flight && this.pointers.size === 0 && now - (this.lastViewChange || 0) > 140;
    ctx.imageSmoothingEnabled = k !== 1;
    ctx.setTransform(k, 0, 0, k, ax * dpr, ay * dpr);
    ctx.drawImage(this.layer, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // adaptive quality: frame interval EMA steers how many dots take part in the shimmer
    const dt = this._lastNow ? now - this._lastNow : 16.7;
    this._lastNow = now;
    this._dtEma = this._dtEma == null ? dt : this._dtEma * 0.9 + dt * 0.1;
    if (!this.ambient || !still) { this.ambientAlpha = 0; this._ambReady = false; }
    else {
      if (this.ambientAlpha > 0.5) {
        if (this._dtEma > 19) this.ambQ = Math.max(0.12, this.ambQ * 0.94);
        else if (this._dtEma < 17.6) this.ambQ = Math.min(1, this.ambQ * 1.01);
      }
      this._af = (this._af || 0) + 1;
      if (!this._ambReady || this._af % 3 === 0 || needs) { this._buildAmbient(t, k, ax, ay); this._renderAmbient(); this._ambReady = true; }
      this.ambientAlpha = Math.min(1, (this.ambientAlpha || 0) + 0.05);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = this.ambientAlpha;
      ctx.drawImage(this.ambC, 0, 0);
      ctx.globalAlpha = 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this._drawSparks(ctx, t);
    this._drawNodes(ctx);
    this._drawTopics(ctx, now);
    this._drawRings(ctx, t);
    if (this.pointer && this.pointers.size === 0 && currentLook() !== 'weather') this._drawHoverPixels(ctx, t);
    this._drawFocus(ctx, now);
    this._drawPath(ctx, now);
    this._drawLanding(ctx, now);
    this._drawOwn(ctx, t);
    this._drawHoverBox(ctx);
    if (this.hover && this.opts.onHover && (this.flight || changed)) this.opts.onHover(this._hoverInfo(this.hover));
  };

  // Heat-wave mask in world space (slow fractal drift + rising shimmer bands + breathing),
  // sampled on a coarse screen grid. Dots under the mask are redrawn swollen and one tint
  // brighter, so each halftone dot breathes individually — crisp vector dots, no blur.
  _buildAmbient(t, k, ax, ay) {
    const W = this.mW, H = this.mH, A = this.maskA;
    const v = this.view, sc0 = this.baseScale * v.zoom, hw = this.w / 2, hh = this.h / 2;
    const breathe = 0.5 + 0.5 * Math.sin(t * 0.85);
    let sum = 0;
    for (let j = 0; j < H; j++) {
      const wy = ((j + 0.5) * MASK_PX - hh) / sc0 + v.cy;
      for (let i = 0; i < W; i++) {
        const wx = ((i + 0.5) * MASK_PX - hw) / sc0 + v.cx;
        const n = 0.62 * vnoise(wx * 1.7 + t * 0.06, wy * 1.7 - t * 0.045, 21) + 0.38 * vnoise(wx * 4.3 - t * 0.1, wy * 4.3 + t * 0.08, 22);
        const band = 0.5 + 0.5 * Math.sin(wy * 13 + n * 7 - t * 1.25);
        const blob = smooth(clamp((n - 0.4) / 0.36, 0, 1));
        const a = blob * (0.3 + 0.7 * band) * (0.82 + 0.18 * breathe);
        A[j * W + i] = a;
        sum += a;
      }
    }
    this.ambientLevel = sum / (W * H);
    const D = this.dots;
    if (!D) return;
    const paths = this.ambPaths = Array.from({ length: TIERS.length * 3 }, () => new Path2D());
    const pad = this.layerPad, X = D.x, Y = D.y, R = D.r, K = D.k, n = D.n;
    let count = 0;
    for (let q = 0; q < n; q++) {
      const sx = k * (X[q] + pad) + ax, sy = k * (Y[q] + pad) + ay;
      if (sx < -4 || sy < -4 || sx > this.w + 4 || sy > this.h + 4) continue;
      const a = A[Math.min(H - 1, Math.max(0, (sy / MASK_PX) | 0)) * W + Math.min(W - 1, Math.max(0, (sx / MASK_PX) | 0))];
      if (a < 0.18) continue;
      if (this.ambQ < 1 && hash2(q, 0, 77) > this.ambQ + (a - 0.18) * 0.6) continue; // stable subset
      const tier = K[q];
      const b = a > 0.62 ? 2 : a > 0.4 ? 1 : 0;
      const rr = R[q] * k * (1 + (SWELL[tier] - 1) * (0.45 + a * 0.75));
      const path = paths[tier * 3 + b];
      path.moveTo(sx + rr, sy); path.arc(sx, sy, rr, 0, Math.PI * 2);
      count++;
    }
    this.ambientDots = count;
  }

  _renderAmbient() {
    const c = this.actx, dpr = this.dpr;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.ambC.width, this.ambC.height);
    if (!this.ambPaths) return;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (let tier = 0; tier < TIERS.length; tier++) {
      c.fillStyle = HOT_TINT[tier];
      for (let b = 0; b < 3; b++) {
        c.globalAlpha = 0.38 + b * 0.27;
        c.fill(this.ambPaths[tier * 3 + b]);
      }
    }
    c.globalAlpha = 1;
  }

  _drawSparks(ctx, t) {
    if (!this.sparks) return;
    const fpx = (this.layerF || this._lod(this.view.zoom)) * this.scale;
    const sz = Math.max(1.5, fpx * 0.62);
    for (const s of this.sparks) {
      const a = Math.sin(t * s.sp + s.ph);
      if (a < 0.55) continue;
      const [x, y] = this.w2s(s.x, s.y);
      if (x < -10 || y < -10 || x > this.w + 10 || y > this.h + 10) continue;
      ctx.globalAlpha = (a - 0.55) / 0.45;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(Math.round(x - sz / 2), Math.round(y - sz / 2), sz, sz);
    }
    ctx.globalAlpha = 1;
  }

  _drawNodes(ctx) {
    const z = this.view.zoom;
    const vis = clamp((z - 2.3) / 0.7, 0, 1);
    // zoomed out: every take is a small hollow ring, so you can see where the points are
    if (vis < 1) {
      ctx.lineWidth = 1;
      for (const tk of this.takes) {
        if (tk.mine) continue;
        const [x, y] = this.w2s(tk.x, tk.y);
        if (x < -8 || y < -8 || x > this.w + 8 || y > this.h + 8) continue;
        if (currentLook() === 'weather') {
          ctx.globalAlpha = 1 - vis;
          ctx.fillStyle = BG; ctx.beginPath(); ctx.arc(x, y, 3.9, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = heatColor(tk.h); ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill();
          continue;
        }
        if (currentLook() === 'bloom') {
          ctx.globalAlpha = 1 - vis;
          ctx.fillStyle = BG; ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = tk.h >= 0.5 ? '#fff1d6' : '#d9dbe6'; ctx.beginPath(); ctx.arc(x, y, 1.5, 0, Math.PI * 2); ctx.fill();
          continue;
        }
        ctx.globalAlpha = (1 - vis) * (0.35 + tk.h * 0.5);
        ctx.strokeStyle = BG; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    for (const tk of this.takes) {
      if (vis <= 0 && !tk.mine) continue;
      const [x, y] = this.w2s(tk.x, tk.y);
      if (x < -8 || y < -8 || x > this.w + 8 || y > this.h + 8) continue;
      const a = tk.a == null ? 0.5 : tk.a;
      const r = tk.mine ? 4 : (1.1 + a * 2.6) * clamp(0.75 + z * 0.22, 0.85, 1.6);
      ctx.beginPath();
      ctx.arc(x, y, r + 1, 0, Math.PI * 2);
      ctx.fillStyle = BG;
      ctx.globalAlpha = tk.mine ? 1 : vis;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = tk.mine ? ACCENT : heatColor(tk.h);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  _drawRings(ctx, t) {
    if (!this.hottest || this.mode !== 'intro') return;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    this.hottest.forEach((tk, i) => {
      const [x, y] = this.w2s(tk.x, tk.y);
      const pulse = 0.5 + 0.5 * Math.sin(t * 1.4 + i * 1.7);
      ctx.globalAlpha = 0.55 + pulse * 0.35;
      ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 0.25 + pulse * 0.25;
      ctx.beginPath(); ctx.arc(x, y, 8 + 4 + pulse * 5, 0, Math.PI * 2); ctx.stroke();
      // hairline leader like the reference's target marks
      ctx.globalAlpha = 0.45;
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, y - 8); ctx.lineTo(Math.round(x) + 0.5, y - 34); ctx.stroke();
      ctx.font = MONO_S;
      this._text(ctx, tierFor(tk.h * 100).short, Math.round(x) + 4, y - 28, 0.75);
    });
    ctx.globalAlpha = 1;
  }

  _drawHoverPixels(ctx, t) {
    // Square-cell thermal disturbance around the cursor (ref 4): round halftone dots under the
    // pointer snap to a crisp pixel grid and run one to two tiers hotter in a slow outward wave.
    const p = this.pointer;
    const R = 104;
    const f = this.layerF || this._lod(this.view.zoom);
    const fpx = f * this.scale;
    const [wx0, wy0] = this.s2w(p.x - R, p.y - R);
    const [wx1, wy1] = this.s2w(p.x + R, p.y + R);
    const frame = Math.floor(t * 9);
    const cell = Math.ceil(fpx);
    // the real field temperature at the cursor's exact map coordinate drives the glow colour
    const [pwx, pwy] = this.s2w(p.x, p.y);
    const under = this.heatAt(pwx, pwy);
    const target = under == null ? 0.1 : under;
    this.cursorHeat = this.cursorHeat == null ? target : this.cursorHeat + (target - this.cursorHeat) * 0.35;
    const ch = this.cursorHeat;
    this.cursorTier = tierIndex(ch);
    this.cursorColor = HOT_TINT[this.cursorTier];
    const sz = Math.max(2, cell - 1);
    let ci = null, cj = null, cd = Infinity;
    for (let j = Math.floor(wy0 / f); j <= Math.ceil(wy1 / f); j++) {
      for (let i = Math.floor(wx0 / f); i <= Math.ceil(wx1 / f); i++) {
        const [x, y] = this.w2s(i * f, j * f);
        const d = Math.hypot(x - p.x, y - p.y);
        if (d > R) continue;
        if (d < cd) { cd = d; ci = x; cj = y; }
        const edge = 1 - d / R;
        const q = hash2(i, j, frame);
        // solid core, ragged flickering rim
        if (edge < 0.45 && q > Math.pow(edge / 0.45, 0.8)) continue;
        const temp = this.temp(i * f, j * f, i, j);
        if (temp < 0 && q > edge * 0.6) continue;
        const wave = 0.5 + 0.5 * Math.sin(d * 0.075 - t * 4);
        // mostly the cursor's own temperature, lightly textured by each cell's local temperature
        const local = temp < 0 ? ch : temp;
        const base = ch * 0.72 + local * 0.28 + (wave - 0.5) * 0.05 * edge;
        const ti = clamp(tierIndex(base), 0, HOT_TINT.length - 1);
        const x0 = Math.round(x - cell / 2), y0 = Math.round(y - cell / 2);
        ctx.globalAlpha = 1;
        ctx.fillStyle = BG;
        ctx.fillRect(x0, y0, cell, cell);
        ctx.globalAlpha = edge < 0.3 ? 0.55 + edge * 1.5 : 1;
        ctx.fillStyle = q < 0.025 * edge ? '#ffffff' : edge > 0.5 * (0.6 + wave * 0.4) ? HOT_TINT[ti] : TIERS[ti].color;
        ctx.fillRect(x0, y0, sz, sz);
      }
    }
    // crisp 1px reticle on the lattice cell under the pointer
    if (ci != null && !this.hover) {
      ctx.globalAlpha = 0.9; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(ci - cell / 2) - 1.5, Math.round(cj - cell / 2) - 1.5, cell + 2, cell + 2);
    }
    ctx.globalAlpha = 1;
  }

  _box(ctx, x, y, half, { label, sub, alpha = 1, ticks = true, labelSide = 'top' } = {}) {
    const x0 = Math.round(x - half) + 0.5, y0 = Math.round(y - half) + 0.5, sz = Math.round(half * 2);
    const cxr = Math.round(x) + 0.5, cyr = Math.round(y) + 0.5;
    const shape = () => {
      ctx.beginPath();
      ctx.rect(x0, y0, sz, sz);
      if (ticks) {
        ctx.moveTo(cxr, y0 - 6); ctx.lineTo(cxr, y0);
        ctx.moveTo(cxr, y0 + sz); ctx.lineTo(cxr, y0 + sz + 6);
        ctx.moveTo(x0 - 6, cyr); ctx.lineTo(x0, cyr);
        ctx.moveTo(x0 + sz, cyr); ctx.lineTo(x0 + sz + 6, cyr);
      }
    };
    ctx.globalAlpha = alpha * 0.55;
    ctx.strokeStyle = BG; ctx.lineWidth = 3; shape(); ctx.stroke();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; shape(); ctx.stroke();
    if (label) { ctx.font = MONO; this._text(ctx, label, x0 + sz - ctx.measureText(label).width, labelSide === 'top' ? y0 - 8 : y0 + sz + 16, alpha); }
    if (sub) { ctx.font = SANS_CAPS; ctx.letterSpacing = '1.5px'; this._text(ctx, sub, x0, y0 + sz + 16, alpha); ctx.letterSpacing = '0px'; }
    ctx.globalAlpha = 1;
  }

  // white micro-type with a tight dark knock-out so it stays legible on busy texture
  _text(ctx, str, x, y, alpha = 1) {
    const w = ctx.measureText(str).width;
    ctx.globalAlpha = alpha * 0.82;
    ctx.fillStyle = BG;
    ctx.fillRect(Math.round(x) - 3, Math.round(y) - 9, Math.ceil(w) + 6, 12);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#fff';
    ctx.fillText(str, Math.round(x), Math.round(y));
  }

  _line(ctx, ax, ay, bx, by, alpha = 1, dash = null) {
    ctx.globalAlpha = alpha * 0.5; ctx.strokeStyle = BG; ctx.lineWidth = 3;
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    ctx.globalAlpha = alpha; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    if (dash) ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  _drawFocus(ctx, now) {
    if (!this.focus) return;
    const tk = this.focus.take;
    const [x, y] = this.w2s(tk.x, tk.y);
    const k = ease(clamp((now - this.focus.since) / 600, 0, 1));
    const half = 24 + (1 - k) * 26;
    // target ring on the take itself
    const pulse = 0.5 + 0.5 * Math.sin(now / 420);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.globalAlpha = k;
    ctx.beginPath(); ctx.arc(x, y, 5.5, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = k * (0.7 - pulse * 0.5);
    ctx.beginPath(); ctx.arc(x, y, 9 + pulse * 7, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1;
    this._box(ctx, x, y, half, { label: this.mode === 'warmup' || this.mode === 'me' ? null : `${fmtCoord(tk.x)}  ${fmtCoord(tk.y)}`, alpha: k });
    if (this.leader) {
      const { x: lx, y: ly } = this.leader;
      const ex = lx < x - half ? x - half : lx > x + half ? x + half : x;
      const ey = ex === x ? (ly < y ? y - half : y + half) : y;
      this._line(ctx, lx, ly, ex, ey, 0.9 * k);
      ctx.font = MONO_S;
      const mx = (lx + ex) / 2, my = (ly + ey) / 2;
      // keep the heat tag fully off the leader: above-right of a descending line, below-right of an ascending one
      const desc = (ey - ly) * (ex - lx) >= 0;
      // while voting the card shows YOUR reading, so the take's own temperature stays off the map
      if (this.mode !== 'warmup' && this.mode !== 'me') this._text(ctx, tierFor((tk.h ?? 0.5) * 100).short, mx + 9, desc ? my - 8 : my + 14, 0.9 * k);
    }
  }

  _avoidRects(now) {
    if (!this.opts.getAvoid) return [];
    if (!this._avoidAt || now - this._avoidAt > 300) { this._avoid = this.opts.getAvoid() || []; this._avoidAt = now; }
    return this._avoid;
  }

  _drawPath(ctx, now) {
    const steps = this.path;
    if (!steps || steps.length < 2) { this.labelRects = []; return; }
    const SEG = this.pathSeg, HOLD = this.pathHold;
    const elapsed = now - this.pathStart;
    if (elapsed < 0) return;
    const per = SEG + HOLD;
    const segFloat = elapsed / per;
    const nSeg = steps.length - 1;
    const pts = steps.map((s) => this.w2s(s.x, s.y));
    const dimA = this.mode === 'explore' ? 0.38 : 1;
    const boxes = [];   // {x,y,w,h, alpha, own}
    const labels = [];  // layout requests
    const lines = [];   // deferred trail/influence lines
    const markers = [];
    for (let k = 1; k <= nSeg; k++) {
      const local = clamp((elapsed - (k - 1) * per) / SEG, 0, 1);
      if (local <= 0) break;
      const e = ease(local);
      const [ax, ay] = pts[k - 1], [bx, by] = pts[k];
      const st = steps[k];
      const isOwn = st.kind === 'own';
      if (st.take) {
        const [tx, ty] = this.w2s(st.take.x, st.take.y);
        const half = Math.round((isOwn ? 24 : 14) + (1 - e) * 10);
        const box = { x: Math.round(tx - half) + 0.5, y: Math.round(ty - half) + 0.5, w: half * 2, h: half * 2, alpha: e * dimA, own: isOwn, cx: tx, cy: ty };
        boxes.push(box);
        if (local > 0.3 && dimA === 1) {
          labels.push(isOwn
            ? { id: 'own', kind: 'own', l1: `YOUR TAKE  ·  ${ownLabel(st.take)}`, l2: `${fmtCoord(st.take.x)}  ${fmtCoord(st.take.y)}`, anchor: box, alpha: clamp((local - 0.3) / 0.4, 0, 1), rings: [0, 12, 26, 44, 66, 92, 124] }
            : { id: `v${k}`, kind: 'vote', l1: `${String(k).padStart(2, '0')}  ${st.vote === 'agree' ? 'AGREE' : 'DISAGREE'}`, l2: fmtCoord(st.take.x), anchor: box, alpha: clamp((local - 0.3) / 0.4, 0, 1) });
        }
        if (!isOwn && local >= 1) lines.push({ ax: bx, ay: by, bx: tx, by: ty, a: 0.5 * dimA, dash: st.vote === 'agree' ? null : [2, 3] });
      }
      const cx = ax + (bx - ax) * e, cy = ay + (by - ay) * e;
      lines.push({ ax, ay, bx: cx, by: cy, a: dimA });
      if (local >= 1) {
        const len = Math.hypot(bx - ax, by - ay);
        if (len > 70 && dimA === 1 && this.mode !== 'warmup' && this.mode !== 'me') {
          const d = Math.hypot(st.x - steps[k - 1].x, st.y - steps[k - 1].y);
          labels.push({ id: `m${k}`, kind: 'mid', l1: null, l2: (st.vote === 'disagree' ? '-' : '') + (d * 100).toFixed(4), anchor: { x: (ax + bx) / 2 - 2, y: (ay + by) / 2 - 2, w: 4, h: 4 }, optional: true, alpha: 0.9, rings: [0, 8, 18] });
        }
        markers.push({ x: bx, y: by, big: false });
      } else markers.push({ x: cx, y: cy, big: true });
    }
    // start marker + label
    const [sx, sy] = pts[0];
    boxes.push({ x: Math.round(sx) - 3.5, y: Math.round(sy) - 3.5, w: 7, h: 7, alpha: dimA, start: true });
    if (dimA === 1 && this.mode !== 'warmup' && this.mode !== 'me') labels.push({ id: 'start', kind: 'mid', l1: null, l2: 'START  0.000000', anchor: { x: sx - 4, y: sy - 4, w: 8, h: 8 }, optional: true, alpha: 0.85 });

    // 1) lines under everything
    for (const l of lines) this._line(ctx, l.ax, l.ay, l.bx, l.by, l.a, l.dash);
    // 2) boxes (with ticks) — own box last so it sits on top
    for (const bx of [...boxes.filter((b) => !b.own), ...boxes.filter((b) => b.own)]) {
      if (bx.start) { ctx.globalAlpha = bx.alpha; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.strokeRect(bx.x, bx.y, bx.w, bx.h); ctx.globalAlpha = 1; continue; }
      this._box(ctx, bx.cx, bx.cy, bx.w / 2, { alpha: bx.alpha });
    }
    for (const m of markers) { ctx.fillStyle = '#fff'; ctx.globalAlpha = dimA; const r = m.big ? 3 : 2; ctx.fillRect(Math.round(m.x) - r, Math.round(m.y) - r, r * 2 + 1, r * 2 + 1); }
    ctx.globalAlpha = 1;
    // 3) labels, de-collided
    for (const L of labels) this._measureLabel(ctx, L);
    const order = [...labels.filter((l) => l.kind === 'vote'), ...labels.filter((l) => l.kind === 'own'), ...labels.filter((l) => l.kind === 'mid')];
    const placed = layoutLabels(order, {
      obstacles: boxes.map((b) => ({ x: b.x - 3, y: b.y - 3, w: b.w + 6, h: b.h + 6 })),
      avoid: this._avoidRects(now),
      bounds: { x: 6, y: 6, w: this.w - 12, h: this.h - 12 }
    });
    for (const P of placed) this._drawLabel(ctx, P);
    this.labelRects = placed.map((p) => ({ id: p.id, ...p.rect, forced: p.forced }));

    this.pathProgress = clamp(segFloat / nSeg, 0, 1);
    this.pathStep = Math.min(nSeg, Math.floor(segFloat) + 1);
    if (!this.pathDone && elapsed > nSeg * per) { this.pathDone = true; this.onPathDone?.(); }
    if (this.opts.onPathStep && this._lastStep !== this.pathStep) { this._lastStep = this.pathStep; this.opts.onPathStep(this.pathStep, nSeg); }
  }

  _measureLabel(ctx, L) {
    const PADX = 4, LH1 = 12, LH2 = 12;
    let w = 0, h = 4;
    if (L.l1) { ctx.font = L.kind === 'own' ? SANS_CAPS_B : SANS_CAPS; ctx.letterSpacing = '1.5px'; w = Math.max(w, ctx.measureText(L.l1).width); ctx.letterSpacing = '0px'; h += LH1; }
    if (L.l2) { ctx.font = L.kind === 'mid' ? MONO_S : MONO; w = Math.max(w, ctx.measureText(L.l2).width); h += LH2; }
    L.w = Math.ceil(w + PADX * 2); L.h = h;
  }

  _drawLabel(ctx, P) {
    const r = P.rect, a = P.alpha ?? 1;
    if (P.leader) {
      const [x1, y1, x2, y2] = leaderSegment(P.anchor, r);
      ctx.globalAlpha = a * 0.9; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(x1) + 0.5, Math.round(y1) + 0.5); ctx.lineTo(Math.round(x2) + 0.5, Math.round(y2) + 0.5); ctx.stroke();
    }
    ctx.globalAlpha = a * (P.kind === 'mid' ? 0.78 : 0.9);
    ctx.fillStyle = BG;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.globalAlpha = a;
    ctx.fillStyle = '#fff';
    let y = r.y + 2;
    if (P.l1) { ctx.font = P.kind === 'own' ? SANS_CAPS_B : SANS_CAPS; ctx.letterSpacing = '1.5px'; ctx.fillText(P.l1, r.x + 4, y + 9); ctx.letterSpacing = '0px'; y += 12; }
    if (P.l2) { ctx.font = P.kind === 'mid' ? MONO_S : MONO; ctx.globalAlpha = a * (P.l1 ? 0.82 : 1); ctx.fillText(P.l2, r.x + 4, y + 9); }
    ctx.globalAlpha = 1;
  }

  _drawLanding(ctx, now) {
    const L = this.landing;
    if (!L) { this.landingRects = []; return; }
    const tk = L.take;
    const [x, y] = this.w2s(tk.x, tk.y);
    const k = ease(clamp((now - L.since - 700) / 900, 0, 1));
    if (k <= 0) return;
    const half = Math.round(36 + (1 - k) * 60);
    const boxes = [{ x: x - half, y: y - half, w: half * 2, h: half * 2 }];
    const labels = [];
    // neighbours: small boxes + dashed tethers, labelled with their real crowd agree %
    (this.mode === 'explore' ? [] : L.neighbors.slice(0, 3)).forEach((n, i) => {
      const nt = this.byId?.get(n.id) || n;
      const [nx, ny] = this.w2s(nt.x, nt.y);
      const a = clamp(k * 1.4 - 0.25 - i * 0.12, 0, 1);
      if (a <= 0) return;
      const inside = Math.abs(nx - x) < half + 6 && Math.abs(ny - y) < half + 6;
      if (!inside) {
        this._line(ctx, x, y, nx, ny, 0.45 * a, [2, 3]);
        this._box(ctx, nx, ny, 9, { alpha: a, ticks: false });
        boxes.push({ x: nx - 10, y: ny - 10, w: 20, h: 20 });
      } else { ctx.globalAlpha = a; ctx.fillStyle = '#fff'; ctx.fillRect(Math.round(nx) - 2, Math.round(ny) - 2, 4, 4); ctx.globalAlpha = 1; }
      const pct = tierFor(standOut(nt)).short;
      labels.push({ id: `n${i}`, kind: 'vote', l1: `${String(i + 1).padStart(2, '0')}  NEAR`, l2: pct, anchor: { x: nx - 9, y: ny - 9, w: 18, h: 18 }, alpha: a, optional: true });
    });
    // crosshair hairlines out from the target box
    ctx.globalAlpha = 0.35 * k; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.setLineDash([1, 3]);
    const xr = Math.round(x) + 0.5, yr = Math.round(y) + 0.5, reach = 150;
    ctx.beginPath();
    ctx.moveTo(xr, y - half - 8); ctx.lineTo(xr, y - half - reach);
    ctx.moveTo(xr, y + half + 8); ctx.lineTo(xr, y + half + reach);
    ctx.moveTo(x - half - 8, yr); ctx.lineTo(x - half - reach, yr);
    ctx.moveTo(x + half + 8, yr); ctx.lineTo(x + half + reach, yr);
    ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
    this._box(ctx, x, y, half, { alpha: k });
    // inner corner brackets
    ctx.globalAlpha = k; ctx.strokeStyle = '#fff';
    const c = 7, ix = Math.round(x - half * 0.45) + 0.5, iy = Math.round(y - half * 0.45) + 0.5, iw = Math.round(half * 0.9);
    ctx.beginPath();
    ctx.moveTo(ix, iy + c); ctx.lineTo(ix, iy); ctx.lineTo(ix + c, iy);
    ctx.moveTo(ix + iw - c, iy); ctx.lineTo(ix + iw, iy); ctx.lineTo(ix + iw, iy + c);
    ctx.moveTo(ix + iw, iy + iw - c); ctx.lineTo(ix + iw, iy + iw); ctx.lineTo(ix + iw - c, iy + iw);
    ctx.moveTo(ix + c, iy + iw); ctx.lineTo(ix, iy + iw); ctx.lineTo(ix, iy + iw - c);
    ctx.stroke();
    ctx.fillStyle = ACCENT; ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
    labels.unshift({ id: 'own', kind: 'own', l1: `${tk.mine ? 'YOUR TAKE' : 'THIS TAKE'}  ·  ${ownLabel(tk)}`, l2: `X ${fmtCoord(tk.x)}  Y ${fmtCoord(tk.y)}`, anchor: boxes[0], alpha: k, rings: [0, 12, 26, 44, 66, 92] });
    for (const lb of labels) this._measureLabel(ctx, lb);
    const placed = layoutLabels(labels, {
      obstacles: boxes.map((b) => ({ x: b.x - 3, y: b.y - 3, w: b.w + 6, h: b.h + 6 })),
      avoid: this._avoidRects(now),
      bounds: { x: 6, y: 6, w: this.w - 12, h: this.h - 12 }
    });
    for (const P of placed) this._drawLabel(ctx, P);
    this.landingRects = placed.map((p) => ({ id: p.id, ...p.rect, forced: p.forced }));
  }

  _drawOwn(ctx, t) {
    if (!this.own) return;
    const [x, y] = this.w2s(this.own.x, this.own.y);
    const pulse = 0.5 + 0.5 * Math.sin(t * 2.2);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
    ctx.globalAlpha = 0.9; ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 0.6 - pulse * 0.4; ctx.beginPath(); ctx.arc(x, y, 9 + pulse * 10, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff'; ctx.fillRect(Math.round(x) - 1, Math.round(y) - 1, 3, 3);
  }

  // The target box glides from the cursor onto the nearest take, so it is obvious when you're on one.
  _drawHoverBox(ctx) {
    const tk = this.hover;
    if (!tk) { this.snap = null; this.canvas.style.cursor = ''; return; }
    const [x, y] = this.w2s(tk.x, tk.y);
    if (!this.snap || this.snap.id !== tk.id) this.snap = { id: tk.id, x: this.pointer?.x ?? x, y: this.pointer?.y ?? y, since: performance.now() };
    this.snap.x += (x - this.snap.x) * 0.32; this.snap.y += (y - this.snap.y) * 0.32;
    const k = ease(clamp((performance.now() - this.snap.since) / 260, 0, 1));
    if (this.pointers.size === 0) this.canvas.style.cursor = 'pointer';
    ctx.globalAlpha = 0.5 * k; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
    if (this.pointer) { ctx.beginPath(); ctx.moveTo(this.pointer.x, this.pointer.y); ctx.lineTo(this.snap.x, this.snap.y); ctx.stroke(); }
    ctx.globalAlpha = 1;
    ctx.fillStyle = tk.mine ? ACCENT : '#fff';
    ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
    this._box(ctx, this.snap.x, this.snap.y, 8 + 5 * k, { label: tierFor(tk.h * 100).short, alpha: 0.4 + 0.6 * k });
  }

  _drawTopics(ctx, now) {
    if (!this.topics?.length || !['intro', 'explore', 'landed', 'drop', 'placing'].includes(this.mode)) return;
    const a = clamp((3 - this.view.zoom) / 0.8, 0, 1);
    if (a <= 0) return;
    ctx.font = SANS_CAPS_B; ctx.letterSpacing = '2.5px';
    const labels = this.topics.map((t) => {
      const [x, y] = this.w2s(t.x, t.y);
      const w = Math.ceil(ctx.measureText(t.label).width) + 10;
      return { id: t.key, t, w, h: 16, anchor: { x: x - w / 2, y: y - 8, w, h: 16 }, optional: true, rings: [0, 10] };
    });
    ctx.letterSpacing = '0px';
    const placed = layoutLabels(labels, { avoid: this._avoidRects(now), bounds: { x: 6, y: 50, w: this.w - 12, h: this.h - 100 }, margin: 8 });
    for (const P of placed) {
      const r = P.rect;
      ctx.globalAlpha = a * 0.72; ctx.fillStyle = BG; ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.globalAlpha = a * 0.9; ctx.fillStyle = '#fff';
      ctx.font = SANS_CAPS_B; ctx.letterSpacing = '2.5px';
      ctx.fillText(P.t.label, r.x + 6, r.y + 11.5);
      ctx.letterSpacing = '0px';
    }
    ctx.globalAlpha = 1;
  }
}

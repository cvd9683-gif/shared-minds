// Four looks for the map, switchable with ?look= so earlier versions stay one link away:
//   weather  (default) an even grid of dots coloured by a smooth temperature field, every take
//            a crisp point on top (canvas Shape 1, without the contour lines)
//   bloom    thermal colours, heat blooms only around real takes (canvas Option F)
//   original thermal colours, the first textured print with noisy, ragged edges
//   mono     contrast only: shared takes sit near the background, rare ones are bright
// The arrays below are mutated in place by setLook(), so importers always read the live look.
export const BG = '#060608';
export const ACCENT = '#ff5b35';

const THERMAL = {
  tiers: ['#4a4b50', '#5a5578', '#9bb6c9', '#d8b84c', '#d97a2b', '#d94126'],
  hot: ['#6a6b72', '#7a74a3', '#c4d8e6', '#f0d77a', '#f39a4d', '#ff6a45'],
  ramp: ['#5a5578', '#9bb6c9', '#d8b84c', '#d94126'],
  node: (h) => (h < 0.2 ? '#6b6c73' : h < 0.4 ? '#7a74a3' : h < 0.55 ? '#9bb6c9' : h < 0.72 ? '#d8b84c' : h < 0.87 ? '#d97a2b' : '#d94126')
};
const WEATHER = {
  tiers: ['#7a74a3', '#8f8ac0', '#9bb6c9', '#d8b84c', '#d97a2b', '#e2502f'],
  hot: ['#9590c4', '#aaa5d8', '#c4d8e6', '#f0d77a', '#f39a4d', '#ff6a45'],
  ramp: ['#8f8ac0', '#9bb6c9', '#d8b84c', '#e2502f'],
  node: (h) => (h < 0.2 ? '#7a74a3' : h < 0.4 ? '#8f8ac0' : h < 0.55 ? '#9bb6c9' : h < 0.72 ? '#d8b84c' : h < 0.87 ? '#d97a2b' : '#e2502f')
};
const MONO = {
  tiers: ['#232429', '#34353b', '#4c4e55', '#7d7f87', '#bdbec5', '#f6f4ee'],
  hot: ['#33343a', '#4a4b52', '#7c7e86', '#b3b5bc', '#e6e6ea', '#ffffff'],
  ramp: ['#2a2b30', '#5c5e66', '#a9abb2', '#f6f4ee'],
  node: (h) => (h < 0.25 ? '#4a4b52' : h < 0.5 ? '#7c7e86' : h < 0.75 ? '#c2c3c9' : '#ffffff')
};
export const LOOKS = { weather: WEATHER, bloom: THERMAL, original: THERMAL, mono: MONO };

// halftone render tiers (coarse dots for the cool crowd; fine dots for the hot and rare)
export const TIERS = [
  { name: 't0', color: '', max: 0.22, step: 4, r: 1.76 },
  { name: 't1', color: '', max: 0.37, step: 2, r: 0.84 },
  { name: 't2', color: '', max: 0.5, step: 1, r: 0.4 },
  { name: 't3', color: '', max: 0.69, step: 1, r: 0.36 },
  { name: 't4', color: '', max: 0.84, step: 1, r: 0.38 },
  { name: 't5', color: '', max: 2, step: 1, r: 0.4 }
];
// one step brighter, for the shimmer and the cursor glow
export const HOT_TINT = [];
export const RAMP = [];

let look = 'weather';
export const currentLook = () => look;
export function setLook(name) {
  look = LOOKS[name] ? name : 'weather';
  const L = LOOKS[look];
  TIERS.forEach((t, i) => { t.color = L.tiers[i]; });
  HOT_TINT.splice(0, HOT_TINT.length, ...L.hot);
  RAMP.splice(0, RAMP.length, ...L.ramp);
  return look;
}
setLook('weather');

export function tierIndex(t) {
  for (let i = 0; i < TIERS.length; i++) if (t < TIERS[i].max) return i;
  return TIERS.length - 1;
}
// heat 0..1 -> colour for take nodes, legend and swatches
export function heatColor(h) { return LOOKS[look].node(h); }

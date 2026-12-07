// Contrast, not temperature: takes many people share sit close to the background,
// rare takes are bright. One accent colour is reserved for "you".
export const BG = '#060608';
export const ACCENT = '#ff5b35';
// halftone render tiers (coarse, low-contrast dots for the crowd; fine, bright dots for the rare)
export const TIERS = [
  { name: 'crowd', color: '#232429', max: 0.22, step: 4, r: 1.76 },
  { name: 'crowd2', color: '#34353b', max: 0.37, step: 2, r: 0.84 },
  { name: 'mid', color: '#4c4e55', max: 0.5, step: 1, r: 0.4 },
  { name: 'mid2', color: '#7d7f87', max: 0.69, step: 1, r: 0.36 },
  { name: 'bright', color: '#bdbec5', max: 0.84, step: 1, r: 0.38 },
  { name: 'rare', color: '#f6f4ee', max: 2, step: 1, r: 0.42 }
];
// one step brighter, for the shimmer and the cursor glow
export const HOT_TINT = ['#33343a', '#4a4b52', '#7c7e86', '#b3b5bc', '#e6e6ea', '#ffffff'];
export function tierIndex(t) {
  for (let i = 0; i < TIERS.length; i++) if (t < TIERS[i].max) return i;
  return TIERS.length - 1;
}
// stand-out 0..1 -> contrast against the background (take nodes, legend, swatches)
export function heatColor(h) {
  if (h < 0.25) return '#4a4b52';
  if (h < 0.5) return '#7c7e86';
  if (h < 0.75) return '#c2c3c9';
  return '#ffffff';
}
export const RAMP = ['#2a2b30', '#5c5e66', '#a9abb2', '#f6f4ee'];

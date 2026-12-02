export const BG = '#060608';
export const TIERS = [
  { name: 'grey', color: '#4a4b50', max: 0.22, step: 4, r: 1.84 },
  { name: 'purple', color: '#5a5578', max: 0.37, step: 2, r: 0.9 },
  { name: 'ice', color: '#9bb6c9', max: 0.52, step: 1, r: 0.44 },
  { name: 'ochre', color: '#d8b84c', max: 0.7, step: 1, r: 0.38 },
  { name: 'orange', color: '#d97a2b', max: 0.85, step: 1, r: 0.39 },
  { name: 'red', color: '#d94126', max: 2, step: 1, r: 0.41 }
];
export const HOT_TINT = ['#6a6b72', '#7a74a3', '#c4d8e6', '#f0d77a', '#f39a4d', '#ff6a45'];
export function tierIndex(t) {
  for (let i = 0; i < TIERS.length; i++) if (t < TIERS[i].max) return i;
  return TIERS.length - 1;
}
// heat 0..1 -> thermal colour used for take nodes, legend, heat bars
export function heatColor(h) {
  if (h < 0.2) return '#6b6c73';
  if (h < 0.4) return '#7a74a3';
  if (h < 0.55) return '#9bb6c9';
  if (h < 0.72) return '#d8b84c';
  if (h < 0.87) return '#d97a2b';
  return '#d94126';
}
export const RAMP = ['#4a4b50', '#5a5578', '#9bb6c9', '#d8b84c', '#d97a2b', '#d94126'];

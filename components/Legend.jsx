import { RAMP } from './palette.js';

// Bivariate diamond key: rarity (cool -> hot) x crowd agreement (low -> high).
// Rarity = colour, agreement = dot size, read the same way as the take nodes on the map.
const COLORS = [RAMP[0], RAMP[1], RAMP[2], RAMP[3], RAMP[5]];
export default function Legend({ hideCaption = false }) {
  const n = 5, d = 9.5, cx = 92, cy = 70;
  const dots = [];
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      const x = cx + (a - b) * d;
      const y = cy - (a + b) * d + (n - 1) * d;
      dots.push(<circle key={`${a}-${b}`} cx={x} cy={y} r={1.2 + b * 0.95} fill={COLORS[a]} />);
    }
  }
  const bottomY = cy + (n - 1) * d;
  return (
    <figure className="legend" aria-label="Legend: colour shows how rare a take is, dot size shows how many people agree">
      <svg width="184" height="150" viewBox="0 0 184 150">
        <text x={cx} y={cy - (n - 1) * d - 16} textAnchor="middle" className="lg-label">RARE + AGREED</text>
        <text x={cx} y={cy - (n - 1) * d - 7} textAnchor="middle" className="lg-sub">secretly shared</text>
        {dots}
        <text x={cx - (n - 1) * d - 10} y={cy + 3} textAnchor="end" className="lg-label">COMMON</text>
        <text x={cx + (n - 1) * d + 10} y={cy + 3} textAnchor="start" className="lg-label">ALONE</text>
        <text transform={`translate(${cx + 21} ${bottomY + 24}) rotate(-45)`} className="lg-axis">RARITY →</text>
        <text transform={`translate(${cx - 21} ${bottomY + 24}) rotate(45)`} textAnchor="end" className="lg-axis">← AGREEMENT</text>
      </svg>
      {!hideCaption && <figcaption>Cool is common. Hot is rare.</figcaption>}
    </figure>
  );
}

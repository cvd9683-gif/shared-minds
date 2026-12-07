import { RAMP, ACCENT } from './palette.js';
import { TIERS } from '../lib/standout.mjs';

// Contrast key: the same four tiers used everywhere, dim to bright, plus "you".
export default function Legend({ hideCaption = false }) {
  return (
    <figure className="legend" aria-label="Legend: takes many people share blend into the background, rare takes stand out">
      <ol className="lg-tiers">
        {TIERS.map((t, i) => (
          <li key={t.key}><i style={{ background: RAMP[i], width: 5 + i * 2, height: 5 + i * 2 }} /><span>{t.short}</span></li>
        ))}
        <li className="you"><i style={{ background: ACCENT }} /><span>YOU</span></li>
      </ol>
      {!hideCaption && <figcaption><span>Blends in</span><span aria-hidden="true">→</span><span>Stands out</span></figcaption>}
    </figure>
  );
}

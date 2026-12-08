import { RAMP, ACCENT } from './palette.js';
import { TIERS } from '../lib/standout.mjs';

// Temperature key: the same four tiers used everywhere, cool to hot, plus "you".
export default function Legend({ hideCaption = false }) {
  return (
    <figure className="legend" aria-label="Legend: takes many people share run cool, rare takes run hot">
      <ol className="lg-tiers">
        {TIERS.map((t, i) => (
          <li key={t.key}><i style={{ background: RAMP[i], width: 5 + i * 2, height: 5 + i * 2 }} /><span>{t.short}</span></li>
        ))}
        <li className="you"><i style={{ background: ACCENT }} /><span>YOU</span></li>
      </ol>
      {!hideCaption && <figcaption><span>Everyone says it</span><span aria-hidden="true">→</span><span>Nobody does</span></figcaption>}
    </figure>
  );
}

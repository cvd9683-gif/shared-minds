// Anonymous identity: a random id in an httpOnly cookie. No names, no accounts.
// It only links a browser to the takes it wrote, for "My Takes" and the daily limit.
import crypto from 'node:crypto';

export const ANON_COOKIE = 'tc_anon';
export const DAY_MS = 24 * 3600 * 1000;
const ONE_YEAR = 365 * 24 * 3600;

export function readAnon(req) {
  const raw = req?.headers?.get?.('cookie') || '';
  const m = raw.match(/(?:^|;\s*)tc_anon=([A-Za-z0-9]{16,40})(?:;|$)/);
  return m ? m[1] : null;
}

export const newAnon = () => crypto.randomBytes(12).toString('hex');

function secure(req) {
  try { return new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https'; } catch { return false; }
}

export function anonCookie(req, id, { clear = false } = {}) {
  return [
    `${ANON_COOKIE}=${clear ? '' : id}`, 'Path=/', 'HttpOnly', 'SameSite=Lax',
    `Max-Age=${clear ? 0 : ONE_YEAR}`, secure(req) ? 'Secure' : null
  ].filter(Boolean).join('; ');
}

// When can this person add their next take? (rolling 24 hours after the last one)
export function nextAllowedAt(takes, now = Date.now()) {
  const last = takes.reduce((m, t) => Math.max(m, t.createdAt || 0), 0);
  return last && now - last < DAY_MS ? last + DAY_MS : null;
}

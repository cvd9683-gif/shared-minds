// Anonymous identity: a random id in an httpOnly cookie. No names, no accounts.
// It only links a browser to the takes it wrote, for "My Takes" and the one-a-day limit.
import crypto from 'node:crypto';

export const ANON_COOKIE = 'tc_anon';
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

// One play a day, like a daily puzzle. "Day" is the visitor's own calendar day: the browser sends
// its timezone offset (minutes, as Date#getTimezoneOffset gives it) and the day turns at their midnight.
const DAY = 864e5;
export const cleanTz = (tz) => { const n = Number(tz); return Number.isFinite(n) && Math.abs(n) <= 840 ? Math.round(n) : 0; };
export const dayKey = (ts, tz = 0) => new Date(ts - cleanTz(tz) * 6e4).toISOString().slice(0, 10);
export const nextMidnight = (now, tz = 0) => { const off = cleanTz(tz) * 6e4; return Math.floor((now - off) / DAY) * DAY + DAY + off; };
// When can this person add their next take? null = now; otherwise their next local midnight.
export function nextAllowedAt(takes, now = Date.now(), tz = 0) {
  const today = dayKey(now, tz);
  return takes.some((t) => dayKey(t.createdAt || 0, tz) === today) ? nextMidnight(now, tz) : null;
}

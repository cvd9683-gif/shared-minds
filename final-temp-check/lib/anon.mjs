// Anonymous identity: a random id in an httpOnly cookie. No names, no accounts.
// It only links a browser to the takes it wrote, for "My Takes" and the one-take limit.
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

// One take per person, ever: has this anonymous id already placed one?
export const hasPlaced = (takes) => takes.length > 0;

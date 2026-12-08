import { mine } from '../../../lib/api.mjs';
import { readAnon, anonCookie } from '../../../lib/anon.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// My Takes for this browser's anonymous cookie. ?ids= adds takes remembered in localStorage.
export async function GET(req) {
  const q = new URL(req.url).searchParams;
  const ids = (q.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 30);
  try { const r = await mine({ anon: readAnon(req), ids, tz: q.get('tz') }); return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } }); }
  catch (e) { console.error(e); return Response.json({ error: 'server_error' }, { status: 500 }); }
}
// Forget this browser's identity (used by ?reset=1 for testing). Takes stay on the map.
export function DELETE(req) {
  return Response.json({ ok: true }, { headers: { 'set-cookie': anonCookie(req, '', { clear: true }) } });
}

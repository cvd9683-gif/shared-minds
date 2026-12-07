import { place } from '../../../lib/api.mjs';
import { readAnon, newAnon, anonCookie } from '../../../lib/anon.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 20;
export async function POST(req) {
  let body;
  try { body = await req.json(); } catch { return Response.json({ error: 'invalid JSON' }, { status: 400 }); }
  const existing = readAnon(req);
  const anon = existing || newAnon();
  const headers = existing ? {} : { 'set-cookie': anonCookie(req, anon) };
  try { const r = await place(body, { anon }); return Response.json(r.body, { status: r.status, headers }); }
  catch (e) { console.error(e); return Response.json({ error: 'server_error', message: 'Something went wrong placing your take. Try again.' }, { status: 500 }); }
}
export function GET() { return Response.json({ error: 'Use POST' }, { status: 405 }); }

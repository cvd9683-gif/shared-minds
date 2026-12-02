import { vote } from '../../../lib/api.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function POST(req) {
  let body;
  try { body = await req.json(); } catch { return Response.json({ error: 'invalid JSON' }, { status: 400 }); }
  try { const r = await vote(body); return Response.json(r.body, { status: r.status }); }
  catch (e) { console.error(e); return Response.json({ error: 'server_error' }, { status: 500 }); }
}
export function GET() { return Response.json({ error: 'Use POST' }, { status: 405 }); }

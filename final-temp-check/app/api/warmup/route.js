import { warmup } from '../../../lib/api.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Today's 6 takes, the same for everyone. ?demo=1 makes sure one deliberately hot take is in it.
export async function GET(req) {
  const demo = new URL(req.url).searchParams.get('demo') === '1';
  try { const r = await warmup({ demo }); return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } }); }
  catch (e) { console.error(e); return Response.json({ error: 'server_error' }, { status: 500 }); }
}

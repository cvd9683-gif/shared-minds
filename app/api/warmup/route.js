import { warmup } from '../../../lib/api.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Curated 6-take warm-up: recent visitor + User Test 1 takes mixed with starter takes.
// ?exclude=id1,id2 skips takes this browser submitted itself.
export async function GET(req) {
  const exclude = (new URL(req.url).searchParams.get('exclude') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50);
  try { const r = await warmup({ exclude }); return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } }); }
  catch (e) { console.error(e); return Response.json({ error: 'server_error' }, { status: 500 }); }
}

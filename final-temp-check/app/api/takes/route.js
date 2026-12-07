import { listTakes } from '../../../lib/api.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const ids = (req) => (new URL(req.url).searchParams.get('exclude') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50);
export async function GET(req) {
  try { const r = await listTakes({ exclude: ids(req) }); return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } }); }
  catch (e) { console.error(e); return Response.json({ error: 'server_error' }, { status: 500 }); }
}

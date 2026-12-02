import { getTake } from '../../../../lib/api.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Live status for one take: counts + nearest takes. Used by /?take=<id> check-back links.
export async function GET(req, { params }) {
  const { id } = await params;
  try { const r = await getTake(id); return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } }); }
  catch (e) { console.error(e); return Response.json({ error: 'server_error' }, { status: 500 }); }
}

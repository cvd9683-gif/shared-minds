import { health } from '../../../lib/api.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET() {
  try { return Response.json(health(), { headers: { 'cache-control': 'no-store' } }); }
  catch (e) { return Response.json({ ok: false, status: 'red', error: e.message }, { status: 500 }); }
}

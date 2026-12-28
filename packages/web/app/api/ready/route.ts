import { application } from "../application";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const ready = await application()?.ready();
  return new Response(null, { status: ready ? 204 : 503, headers: { "Cache-Control": "no-store" } });
}

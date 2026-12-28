import { application } from "../application";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const status = await application()?.personal(request);
  return new Response(null, { status: status ?? 503, headers: { "Cache-Control": "no-store" } });
}

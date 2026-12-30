import type { TokenExchangeReply } from "../../../../company-brain/src/application";
import { application } from "../application";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let reply: TokenExchangeReply | undefined;
  const status = await application()?.personal(request, (body) => { reply = body; });
  const headers = { "Cache-Control": "no-store" };
  if (reply && (status === 200 || status === 412)) return Response.json(reply, { status, headers });
  return new Response(null, { status: status ?? 503, headers });
}

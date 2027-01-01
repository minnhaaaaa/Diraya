import { setup } from "../setup";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const fail = (status: number) => new Response(null, { status, headers });
  const compare = setup()?.playground;
  if (!compare || !request.headers.get("origin") || !request.headers.get("x-csrf-token")) return fail(403);
  if (request.headers.get("content-type") !== "application/json" ||
      !request.headers.has("content-length") || !(Number(request.headers.get("content-length")) <= 8192))
    return fail(400);
  const body = await request.json().catch(() => null);
  if (!body || Object.keys(body).sort().join() !== "question,source,version" ||
      !Number.isSafeInteger(body.version) || typeof body.question !== "string" ||
      !body.question.trim() || body.question.length > 1200 ||
      !["sharepoint","outlook","teams","teamsChannels","gmail","slack","github"].includes(body.source)) return fail(400);
  try {
    const result = await compare(request.headers, body.version, { question: body.question.trim(), source: body.source });
    return result && "baseline" in result ? Response.json(result, { headers }) : fail(403);
  } catch { return fail(503); }
}

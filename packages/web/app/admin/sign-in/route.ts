import { application } from "../../api/application";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function signIn(request: Request) {
  const response = (await application()?.adminSignIn?.(request)) ?? new Response(null, { status: 404 });
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export { signIn as GET, signIn as POST };

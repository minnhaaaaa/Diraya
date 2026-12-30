import * as oidc from "openid-client";
import type { NextRequest } from "next/server";
import { client, googleConfig, read, redirect, seal } from "../auth";

export async function GET(req: NextRequest) {
  const c = googleConfig();
  if (!c) return new Response(null, { status: 404 });
  const attempt = await read(c, c.attempt, req.cookies.get(c.attempt)?.value);
  const lang = attempt?.lang === "ar" ? "ar" : "en";
  const next = new URL("/setup?lang=" + lang, c.origin);
  const res = redirect(next);
  res.cookies.set(c.attempt, "", { ...c.options, maxAge: 0 });
  try {
    const { state, nonce, verifier } = attempt ?? {};
    if (typeof state !== "string" || typeof nonce !== "string" || typeof verifier !== "string" ||
        req.nextUrl.searchParams.get("state") !== state) throw new Error();
    const tokens = await oidc.authorizationCodeGrant(client(c), new URL(c.redirect + req.nextUrl.search), {
      expectedState: state, expectedNonce: nonce, pkceCodeVerifier: verifier, idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims?.sub || claims.email_verified !== true || typeof claims.email !== "string" || !claims.email) throw new Error();
    // A Google identity never authorises access to a Microsoft tenant or mailbox.
    const session = await seal(c, c.session, { googleId: claims.sub, email: claims.email }, 1800);
    res.cookies.set(c.session, session, { ...c.options, maxAge: 1800 });
  } catch {
    next.searchParams.set("result", "google");
    res.headers.set("Location", next.href);
  }
  return res;
}

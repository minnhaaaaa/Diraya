import * as oidc from "openid-client";
import type { NextRequest } from "next/server";
import { client, googleConfig, redirect, seal } from "./auth";

export async function GET(req: NextRequest) {
  const c = googleConfig();
  if (!c) return new Response(null, { status: 404 });
  const lang = req.nextUrl.searchParams.get("lang") === "ar" ? "ar" : "en";
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const verifier = oidc.randomPKCECodeVerifier();
  const res = redirect(oidc.buildAuthorizationUrl(client(c), {
    scope: "openid email", redirect_uri: c.redirect, response_type: "code",
    state, nonce, code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256", prompt: "select_account",
  }));
  const token = await seal(c, c.attempt, { state, nonce, verifier, lang }, 300);
  res.cookies.set(c.attempt, token, { ...c.options, maxAge: 300 });
  return res;
}

export async function POST(req: NextRequest) {
  const c = googleConfig();
  if (!c || req.headers.get("origin") !== c.origin) return new Response(null, { status: 403 });
  const lang = req.nextUrl.searchParams.get("lang") === "ar" ? "ar" : "en";
  const res = redirect(new URL("/setup?lang=" + lang, c.origin));
  for (const name of [c.session, c.attempt]) res.cookies.set(name, "", { ...c.options, maxAge: 0 });
  return res;
}

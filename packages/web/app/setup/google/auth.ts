import "server-only";
import { createHash } from "node:crypto";
import { EncryptJWT, jwtDecrypt } from "jose";
import * as oidc from "openid-client";
import { NextResponse } from "next/server";

export function googleConfig() {
  const { DIRAYA_GOOGLE_CLIENT_ID: id, DIRAYA_GOOGLE_CLIENT_SECRET: secret,
    DIRAYA_GOOGLE_ORIGIN: origin, DIRAYA_SESSION_SECRET: key } = process.env;
  if (!id || !secret || !key || key.length < 32 || !origin || !URL.canParse(origin)) return;
  const url = new URL(origin);
  if (url.origin !== origin || !(url.protocol === "https:" ||
    (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))) return;
  const secure = url.protocol === "https:";
  const prefix = secure ? "__Host-diraya-google-" : "diraya-google-";
  return {
    id, secret, origin, redirect: origin + "/setup/google/callback",
    key: createHash("sha256").update(key).digest(),
    attempt: prefix + "attempt", session: prefix + "session",
    options: { httpOnly: true, secure, path: "/", sameSite: "lax" as const },
  };
}

type Config = NonNullable<ReturnType<typeof googleConfig>>;

export async function seal(c: Config, audience: string, payload: Record<string, string>, ttl: number) {
  return new EncryptJWT(payload).setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setAudience(audience).setIssuer(c.origin).setSubject(c.id)
    .setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000) + ttl).encrypt(c.key);
}

export async function read(c: Config, audience: string, token?: string) {
  if (!token) return;
  try {
    const { payload } = await jwtDecrypt(token, c.key, {
      issuer: c.origin, subject: c.id, audience, requiredClaims: ["exp"],
      keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
    });
    return payload;
  } catch { return; }
}

export function client(c: Config) {
  const config = new oidc.Configuration({
    issuer: "https://accounts.google.com",
    authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    token_endpoint: "https://oauth2.googleapis.com/token",
    jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
  }, c.id, { client_secret: c.secret, id_token_signed_response_alg: "RS256" }, oidc.ClientSecretPost());
  oidc.enableNonRepudiationChecks(config);
  return config;
}

export function redirect(url: URL) {
  const res = NextResponse.redirect(url, 303);
  res.headers.set("Cache-Control", "private, no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

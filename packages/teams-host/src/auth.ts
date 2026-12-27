import { createRemoteJWKSet, jwtVerify, type JSONWebKeySet, type JWTVerifyGetKey } from "jose";

// https://learn.microsoft.com/azure/bot-service/rest-api/bot-framework-rest-connector-authentication
const issuer = "https://api.botframework.com";
const keysUrl = "https://login.botframework.com/v1/.well-known/keys";

export type SigningKeys = JWTVerifyGetKey & { jwks(): JSONWebKeySet | undefined };
export type Caller = Readonly<{ serviceUrl: string }>;
export class Forbidden extends Error {}

export function connectorKeys(): SigningKeys {
  return createRemoteJWKSet(new URL(keysUrl));
}

// Proves that the Bot Connector sent this request to this bot, for Teams.
// There is deliberately no option to turn verification off.
export async function verifyCaller(header: string | null, appId: string, keys: SigningKeys): Promise<Caller> {
  const token = /^Bearer ([^\s]+)$/i.exec(header ?? "")?.[1];
  if (!token || !appId) throw new Forbidden("Missing token");
  const { payload, protectedHeader } = await jwtVerify(token, keys, {
    issuer,
    audience: appId,
    algorithms: ["RS256"],
    clockTolerance: 300,
    requiredClaims: ["exp"],
  }).catch((cause: unknown) => {
    throw new Forbidden("Invalid token", { cause });
  });
  const key = keys.jwks()?.keys.find((k) => k.kid !== undefined && k.kid === protectedHeader.kid);
  const endorsements: unknown = key && (key as Record<string, unknown>).endorsements;
  if (!Array.isArray(endorsements) || !endorsements.includes("msteams"))
    throw new Forbidden("Key not endorsed for Teams");
  // The documentation spells this claim serviceUrl. Live tokens use serviceurl.
  const serviceUrl = payload.serviceurl ?? payload.serviceUrl;
  if (typeof serviceUrl !== "string" || !URL.canParse(serviceUrl) || new URL(serviceUrl).protocol !== "https:")
    throw new Forbidden("Invalid service URL");
  return { serviceUrl };
}

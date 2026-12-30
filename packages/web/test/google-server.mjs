// Local, signed OIDC responses. Only the Playwright parent starts this host.
import { once } from "node:events";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import next from "next";

if (!process.send) throw new Error("Run from setup.spec.ts");
const server = createServer();
await once(server.listen(0, "127.0.0.1"), "listening");
const origin = `http://127.0.0.1:${server.address().port}`;
Object.assign(process.env, {
  DIRAYA_GOOGLE_ORIGIN: origin, DIRAYA_GOOGLE_CLIENT_ID: "offline-client",
  DIRAYA_GOOGLE_CLIENT_SECRET: "offline-secret", DIRAYA_SESSION_SECRET: randomBytes(32).toString("hex"),
});
const { privateKey, publicKey } = await generateKeyPair("RS256");
const key = await exportJWK(publicKey);
globalThis.fetch = async (input, options) => {
  const url = input.url ?? String(input);
  if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [{ ...key, kid: "test" }] });
  if (url !== "https://oauth2.googleapis.com/token") throw new Error("Unexpected network request");
  const body = new URLSearchParams(options.body);
  const id_token = await new SignJWT({
    nonce: body.get("code"), email_verified: true, email: "person@example.test",
  }).setProtectedHeader({ alg: "RS256", kid: "test" }).setSubject("person").setIssuedAt()
    .setIssuer("https://accounts.google.com").setAudience("offline-client").setExpirationTime("5m").sign(privateKey);
  return Response.json({ id_token, access_token: "offline", token_type: "Bearer" });
};
const app = next({ dev: false });
await app.prepare();
server.on("request", app.getRequestHandler());
process.on("disconnect", async () => {
  server.closeAllConnections();
  server.close();
  await app.close();
});
process.send(origin);

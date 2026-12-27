// A simulated organisation for the tests and the demo. Nothing in src/ may
// import this file: the real host must never fall back to simulated identities.
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { companyBrain, type Library, type Models } from "@diraya/company-brain";
import { pdf } from "../../company-brain/test/pdf.ts";
import { questionPolicy, teamsHost, withoutCredentials, type HostEvent, type Send } from "../src/index.ts";

export const appId = "simulated-bot";
export const tenant = "simulated-tenant";
export const serviceUrl = "https://teams.example/simulated/";
const drive = "contracts";

// Only Sara can open the agreement. Both employees can open the handbook.
const files = [
  {
    item: "agreement",
    title: "Supplier agreement.pdf",
    readers: ["sara"],
    text: "The supplier agreement sets the delivery date as 14 March.",
  },
  {
    item: "handbook",
    title: "Office handbook.pdf",
    readers: ["sara", "omar"],
    text: "The office reception opens at eight every morning.",
  },
];

const words = (text: string) => new Set(text.toLowerCase().match(/[a-z]{5,}/g));

export async function simulate() {
  const db = new PGlite({ extensions: { vector } });
  for (const file of ["../../company-brain/schema.sql", "../../company-brain/assignments.sql", "../schema.sql"])
    await db.exec(await readFile(new URL(file, import.meta.url), "utf8"));

  const state = {
    enabled: new Set(["sara", "omar"]),
    failModel: false,
    sendError: null as Error | null,
    onGenerate: () => {},
  };
  const seenByModel: string[] = [];
  const events: HostEvent[] = [];
  const sent: { to: string; conversation: string; reply: Parameters<Send>[1] }[] = [];
  const work: Promise<void>[] = [];

  const library: Library = {
    tenant,
    drive,
    changes: async () => ({
      cursor: "end",
      more: false,
      changes: files.map(({ item }) => ({ item, etag: "v1" })),
    }),
    isCurrent: async () => true,
    download: async ({ item }) => pdf(files.find((f) => f.item === item)!.text),
    async inspect({ item }, reader) {
      const file = files.find((f) => f.item === item);
      return file?.readers.includes(reader)
        ? { title: file.title, url: "https://sharepoint.example/" + item }
        : null;
    },
  };
  const models: Models = {
    space: "simulated",
    dimensions: 2,
    embed: async (texts) => texts.map(() => [1, 0]),
    async generate(question, evidence) {
      seenByModel.push(...evidence.map((e) => e.text));
      state.onGenerate();
      if (state.failModel) throw new Error("Simulated model outage");
      const asked = words(question);
      const match = evidence.find((e) => [...words(e.text)].filter((w) => asked.has(w)).length >= 2);
      return match ? [{ statement: match.text, quote: match.text, evidence: match.id }] : [];
    },
    verify: async (_, claims) => claims.map(() => true),
  };

  const shared = { db, library, models, allowText: async (_: unknown, text: string) => withoutCredentials(text) };
  const worker = companyBrain({
    ...shared,
    authorize: async (_, action) => ["connect", "sync", "index"].includes(action),
  });
  await worker.connect();
  await worker.syncPage();
  for (const _ of files) await worker.indexNext();

  const eligible = async (t: string, actor: string) => t === tenant && state.enabled.has(actor);
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  // Microsoft adds an endorsements list to each standard key.
  const signer = (kid: string, channel: string) => ({ ...jwk, kid, alg: "RS256", endorsements: [channel] });
  const keys = createLocalJWKSet({ keys: [signer("teams", "msteams"), signer("other", "webchat")] });

  const { handle, retry } = teamsHost({
    appId,
    tenant,
    drive,
    keys,
    db,
    eligible,
    brain: companyBrain({ ...shared, authorize: questionPolicy(db, { tenant, drive }, eligible) }),
    allowText: async (text) => withoutCredentials(text),
    retentionDays: 30,
    background: (promise) => work.push(promise),
    report: (event) => events.push(event),
    async send(to, reply) {
      if (state.sendError) throw state.sendError;
      sent.push({ to: to.actor, conversation: to.conversation, reply });
      return "reply-" + sent.length;
    },
  });

  type Claims = { iss?: string; aud?: string; serviceurl?: string; exp?: number; kid?: string };
  function token({ kid = "teams", ...claims }: Claims = {}, key = privateKey) {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      iss: "https://api.botframework.com",
      aud: appId,
      serviceurl: serviceUrl,
      nbf: now,
      exp: now + 600,
      ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid })
      .sign(key);
  }
  function activity(actor: string, id: string, text: string) {
    return {
      type: "message",
      id,
      channelId: "msteams",
      serviceUrl,
      text,
      from: { id: "29:" + actor, aadObjectId: actor, name: actor },
      recipient: { id: "28:" + appId, name: "Diraya" },
      conversation: { id: "chat-" + actor, conversationType: "personal", tenantId: tenant },
      channelData: { tenant: { id: tenant } },
    };
  }
  async function post(body: unknown, bearer?: string) {
    return handle(
      new Request("https://host.example/api/messages", {
        method: "POST",
        headers: { Authorization: "Bearer " + (bearer ?? (await token())) },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
  }
  // Wait for replies that the host sends after acknowledging a message.
  async function settle() {
    while (work.length) await work.shift();
  }
  // Bring forward every wait and lease, as if enough time had passed.
  const later = () => db.query("UPDATE teams_replies SET retry_at=now()-interval '1 second'");
  return { db, handle, retry, later, state, events, sent, seenByModel, token, activity, post, settle };
}

export function replyText(reply: Parameters<Send>[1]) {
  if ("text" in reply) return reply.text;
  const lines: string[] = [];
  JSON.stringify(reply, (key, value) => {
    if (key === "text" || key === "url") lines.push(value);
    return value;
  });
  return lines.join("\n");
}

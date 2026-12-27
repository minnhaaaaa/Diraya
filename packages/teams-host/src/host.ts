import { assignmentMemory, type companyBrain, type Database } from "@diraya/company-brain";
import { Forbidden, verifyCaller, type SigningKeys } from "./auth.ts";
import { readMessage, type Message } from "./activity.ts";
import type { Send } from "./connector.ts";
import type { Eligible } from "./policy.ts";
import { answerReply, localeOf, notice, type Reply } from "./replies.ts";

export type HostEvent =
  | "rejected"
  | "ignored"
  | "not_enabled"
  | "accepted"
  | "duplicate"
  | "intake_failed"
  | "answer_failed"
  | "withheld"
  | "delivered"
  | "delivery_failed";

type Settings = {
  appId: string;
  // One host instance serves one organisation and one approved library.
  tenant: string;
  drive: string;
  keys: SigningKeys;
  db: Database;
  brain: Pick<ReturnType<typeof companyBrain>, "askAssignment">;
  eligible: Eligible;
  allowText: (text: string) => Promise<boolean>;
  send: Send;
  // From the organisation's retention policy. Null only if it sets no deadline.
  retentionDays: number | null;
  // Keeps work alive after the HTTP response, e.g. Next.js after().
  background: (work: Promise<void>) => void;
  // Event names only. Never questions, answers, sources or identities.
  report?: (event: HostEvent, error?: unknown) => void;
};

const maxBody = 256 * 1024;
const maxQuestion = 2000;

// Takes and returns web-standard objects, so it can be mounted as a Next.js route.
export function teamsHost(settings: Settings) {
  const { appId, tenant, drive, keys, db, brain, eligible, allowText, send, retentionDays, background } =
    settings;
  if (!appId || !tenant || !drive) throw new Error("Invalid Teams host configuration");
  if (retentionDays !== null && !(retentionDays > 0)) throw new Error("Invalid retention period");
  const report = settings.report ?? (() => {});

  function openMemory({ actor, conversation }: Message) {
    return assignmentMemory({
      db,
      chat: { tenant, actor, conversation },
      authorize: async (chat, action) =>
        ["start", "read", "answer"].includes(action) && (await eligible(chat.tenant, chat.actor)) === true,
      allowText: async (_, text) => allowText(text),
    });
  }

  async function tell(message: Message, reply: Reply) {
    try {
      await send(message, reply);
    } catch (error) {
      report("delivery_failed", error);
    }
  }

  async function accept(message: Message) {
    const { text } = message;
    const locale = localeOf(text);
    const say = (kind: Parameters<typeof notice>[0]) => background(tell(message, notice(kind, locale)));
    if ((await eligible(tenant, message.actor)) !== true) {
      report("not_enabled");
      return say("not_enabled");
    }
    if (!text) return say("no_text");
    if (text.length > maxQuestion) return say("too_long");
    if ((await allowText(text)) !== true) return say("blocked");

    // Save the question before acknowledging it. If this fails, Teams can redeliver.
    const memory = openMemory(message);
    const task = await memory.start(
      message.id,
      {
        objective: text,
        constraints: [],
        completionCheck: "The employee can open the cited page.",
        purpose: "Answer an employee question from approved company sources",
      },
      retentionDays === null ? null : new Date(Date.now() + retentionDays * 86_400_000),
      { drive, question: text },
    );
    const claim = await db.query(
      `INSERT INTO teams_replies (tenant,assignment,activity) VALUES ($1,$2,$3)
        ON CONFLICT DO NOTHING RETURNING activity`,
      [tenant, task.id, message.id],
    );
    if (!claim.rows.length) return report("duplicate");
    report("accepted");

    async function answer() {
      let reply: Reply;
      try {
        reply = answerReply(await brain.askAssignment(memory, task), locale);
        // Access or the question itself may have changed while the model was running.
        if ((await memory.resume(task.id)).revision !== task.revision) throw new Error("Assignment changed");
      } catch (error) {
        report("answer_failed", error);
        reply = notice("interrupted", locale);
      }
      if ((await eligible(tenant, message.actor)) !== true) return report("withheld");
      const id = await send(message, reply);
      await db.query(
        `UPDATE teams_replies SET reply=$4,delivered_at=clock_timestamp()
          WHERE tenant=$1 AND assignment=$2 AND activity=$3`,
        [tenant, task.id, message.id, id],
      );
      report("delivered");
    }
    background(answer().catch((error) => report("delivery_failed", error)));
  }

  return async function handle(request: Request): Promise<Response> {
    const status = (code: number) => new Response(null, { status: code });
    if (request.method !== "POST") return status(405);
    let message: Message | null;
    try {
      const caller = await verifyCaller(request.headers.get("authorization"), appId, keys);
      if (Number(request.headers.get("content-length")) > maxBody) return status(413);
      const raw = await request.text();
      if (raw.length > maxBody) return status(413);
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return status(400);
      }
      message = readMessage(body, caller, tenant);
    } catch (error) {
      report("rejected", error);
      return status(error instanceof Forbidden ? 403 : 500);
    }
    if (!message) {
      report("ignored");
      return status(200);
    }
    try {
      await accept(message);
      return status(200);
    } catch (error) {
      report("intake_failed", error);
      return status(500);
    }
  };
}

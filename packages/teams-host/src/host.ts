import { assignmentMemory, type companyBrain, type Database } from "@diraya/company-brain";
import { Forbidden, verifyCaller, type SigningKeys } from "./auth.ts";
import { readMessage, type Message } from "./activity.ts";
import { NotSent, type Send } from "./connector.ts";
import { maxAttempts, outbox, type Job } from "./outbox.ts";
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
  | "postponed"
  | "gave_up"
  | "superseded"
  | "withheld"
  | "delivered"
  | "delivery_failed"
  // Teams may or may not have shown the reply. It is never sent again.
  | "unconfirmed"
  | "retry_failed";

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

// `handle` takes and returns web-standard objects, so it can be mounted as a Next.js route.
export function teamsHost(settings: Settings) {
  const { appId, tenant, drive, keys, db, brain, eligible, allowText, send, retentionDays, background } =
    settings;
  if (!appId || !tenant || !drive) throw new Error("Invalid Teams host configuration");
  if (retentionDays !== null && !(retentionDays > 0)) throw new Error("Invalid retention period");
  const report = settings.report ?? (() => {});
  const box = outbox(db, tenant);
  type Memory = ReturnType<typeof openMemory>;
  type Task = Awaited<ReturnType<Memory["resume"]>>;

  function openMemory({ actor, conversation }: Pick<Message, "actor" | "conversation">) {
    return assignmentMemory({
      db,
      chat: { tenant, actor, conversation },
      authorize: async (chat, action) =>
        ["start", "read", "change", "answer"].includes(action) && (await eligible(chat.tenant, chat.actor)) === true,
      allowText: async (_, text) => allowText(text),
    });
  }

  async function tell(message: Job["to"], reply: Reply) {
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
    const job = await box.accept(message, task.id);
    if (!job) return report("duplicate");
    report("accepted");
    background(attempt(job, memory, task).catch((error) => report("retry_failed", error)));
  }

  async function giveUp(job: Job, question: string, from: "pending" | "sending" = "pending") {
    if (!(await box.fail(job, from))) return report("superseded");
    report("gave_up");
    // After Teams refused a reply, another message would be refused too.
    if (from === "pending") await tell(job.to, notice("interrupted", localeOf(question)));
  }

  async function postpone(job: Job, question: string, from: "pending" | "sending" = "pending") {
    if (job.attempt >= maxAttempts) return giveUp(job, question, from);
    if (!(await box.postpone(job, from))) return report("superseded");
    report("postponed");
    if (job.attempt === 1 && from === "pending") await tell(job.to, notice("delayed", localeOf(question)));
  }

  // One bounded attempt. A crash at any point leaves a state that retry() understands.
  async function attempt(job: Job, memory: Memory, task: Task) {
    const { to } = job;
    const question = task.question ?? "";
    let reply: Reply;
    let allowed: boolean;
    try {
      // The last attempt finished checking but its reply was never handed over.
      // Answers are not stored, so check the question again under current access.
      if (task.checkedAt)
        task = await memory.change(task, `${to.id}#attempt-${job.attempt}`, { kind: "ask", drive, question });
      reply = answerReply(await brain.askAssignment(memory, task), localeOf(question));
      // Access or the question itself may have changed while the model was running.
      if ((await memory.resume(task.id)).revision !== task.revision) throw new Error("Assignment changed");
      allowed = (await eligible(tenant, to.actor)) === true;
    } catch (error) {
      report("answer_failed", error);
      if ((await eligible(tenant, to.actor).catch(() => null)) !== false) return postpone(job, question);
      allowed = false;
      reply = notice("interrupted", "en");
    }
    if (!allowed) return report((await box.withhold(job)) ? "withheld" : "superseded");
    // Record the handover first. After this point a crash must not send again.
    if (!(await box.sending(job))) return report("superseded");
    let id: string;
    try {
      id = await send(to, reply);
    } catch (error) {
      report("delivery_failed", error);
      if (error instanceof NotSent)
        return error.temporary ? postpone(job, question, "sending") : giveUp(job, question, "sending");
      await box.unconfirmed(job);
      return report("unconfirmed");
    }
    await box.delivered(job, id);
    report("delivered");
  }

  // Finish questions left behind by a crash or an outage. Run it on a timer and
  // at startup. Several workers can run it at once. Resolves to the number tried.
  async function retry(limit = 20): Promise<number> {
    for (let n = await box.closeInterruptedSends(); n > 0; n--) report("unconfirmed");
    for (let tried = 0; tried < limit; tried++) {
      const due = await box.next();
      if (!due) return tried;
      const { job, exhausted } = due;
      try {
        if ((await eligible(tenant, job.to.actor)) !== true) {
          report((await box.withhold(job)) ? "withheld" : "superseded");
          continue;
        }
        const memory = openMemory(job.to);
        const task = await memory.resume(job.assignment);
        // A withdrawn source needs a new question from the employee.
        if (exhausted || task.sourceWithdrawn || !task.question) await giveUp(job, task.question ?? "");
        else await attempt(job, memory, task);
      } catch (error) {
        // The claim expires, so this question comes back until its attempts run out.
        report("retry_failed", error);
        if (exhausted) await box.fail(job);
      }
    }
    return limit;
  }

  async function handle(request: Request): Promise<Response> {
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
  }
  return { handle, retry };
}

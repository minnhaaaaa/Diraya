import type { Database } from "./db.ts";
import type { productionMicrosoft365 } from "./production.ts";
import type { Application } from "./application.ts";
import type { Deployment } from "./runtime.ts";

export function application<Session, Admin>(
  db: Database,
  service: Pick<Awaited<ReturnType<typeof productionMicrosoft365<Session, Admin>>>, "personal">,
  deployment: Deployment<Session, Admin>,
  close: () => Promise<void>,
) {
  const { receive, deliverOnce, host } = deployment;
  if (!receive || !deliverOnce) throw new Error("Missing Teams delivery bindings");

  const personal: Application["personal"] = async (request) => {
    const activity = await receive(request);
    if (!activity) return 401;
    const { session, event } = activity;
    const result = await service.personal(session, event);
    if (!("card" in result)) return result.status === "unavailable" ? 503 : 202;

    const { target, reference } = result;
    const identity = await host.teams.verify(session);
    if (
      !identity ||
      identity.kind !== "personal" ||
      identity.tenant !== host.tenant ||
      target.tenant !== identity.tenant ||
      target.actor !== identity.actor ||
      target.conversation !== identity.conversation ||
      target.activity !== identity.activity ||
      (await host.teams.memory.authorize(target, "read", reference.id)) !== true
    )
      return 403;
    const { rows } = await db.query(
      `SELECT 1 FROM assignments a JOIN assignment_revisions r
        ON r.tenant=a.tenant AND r.assignment=a.id AND r.revision=a.revision
        WHERE a.tenant=$1 AND a.owner_id=$2 AND a.conversation=$3 AND a.id=$4
          AND a.revision=$5 AND NOT r.source_withdrawn
          AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())`,
      [target.tenant, target.actor, target.conversation, reference.id, reference.revision],
    );
    if (!rows.length || (await identity.current()) !== true) return 403;
    const receipt = await deliverOnce(session, result);
    return receipt?.activity === target.activity &&
      typeof receipt.messageId === "string" &&
      receipt.messageId.trim()
      ? 200
      : 503;
  };

  const pending = new Set<Promise<unknown>>();
  let closing: Promise<void> | undefined;
  async function run<T>(action: () => Promise<T>, unavailable: T) {
    if (closing) return unavailable;
    const task = action();
    pending.add(task);
    try {
      return await task;
    } catch {
      return unavailable;
    } finally {
      pending.delete(task);
    }
  }
  const api: Application = {
    ready: () =>
      run(async () => {
        await db.query("SELECT 1");
        return true;
      }, false),
    personal: (request) => run(() => personal(request), 503 as const),
  };
  return {
    api,
    stop: () => (closing ??= Promise.allSettled(pending).then(close)),
  };
}

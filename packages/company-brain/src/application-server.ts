import type { Database } from "./db.ts";
import type { productionMicrosoft365 } from "./production.ts";
import type { Application } from "./application.ts";
import type { Deployment, Interactions, Received } from "./runtime.ts";

export function application<Session, Admin>(
  db: Database,
  service: Pick<
    Awaited<ReturnType<typeof productionMicrosoft365<Session, Admin>>>,
    "personal" | "sourceRequest"
  > &
    Partial<Interactions<Session, Admin>>,
  deployment: Deployment<Session, Admin>,
  close: () => Promise<void>,
) {
  const { receive, deliverOnce, host, adminSession } = deployment;
  if (!receive || !deliverOnce) throw new Error("Missing Teams delivery bindings");

  if (adminSession !== undefined) {
    const { admin } = host;
    if (
      !admin?.connectors ||
      [adminSession, admin.verify, admin.authorize, admin.reconcile].some((fn) => typeof fn !== "function")
    )
      throw new Error("Missing source administration bindings");
  }

  const answer = async ({ session, event }: Received<Session>) => {
    if (deployment.interact) {
      const { collaboration, watches } = service;
      if (!collaboration || !watches) return 503;
      const handled = await deployment.interact({ session, event }, { collaboration, watches, briefing: service.briefing });
      if (typeof handled === "number") return handled;
      if (handled) event = handled;
    }
    const result = await service.personal(session, event);
    if (!("card" in result)) {
      if (result.status === "sources" || result.status === "share_preview" || result.status === "mail_choice") {
        if (!deployment.interact || !service.collaboration || !service.watches) return 503;
        // Private views only. The model supplies no recipient, permission or approval.
        const status = await deployment.interact({ session, event: { type: "submit",
          data: { action: result.status === "sources" ? "open-personal" :
            result.status === "mail_choice" ? "open-mail" : "open-share" },
        } }, { collaboration: service.collaboration, watches: service.watches, briefing: service.briefing });
        return typeof status === "number" ? status : 503;
      }
      if (result.status !== "in_progress") await deployment.undelivered?.(session, result.status);
      return result.status === "unavailable" ? 503 : 202;
    }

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
  async function resume(held: Received<Session>) {
    try {
      await answer(held);
    } catch {
      await deployment.undelivered?.(held.session, "unavailable").catch(() => {});
    }
  }
  const personal: Application["personal"] = async (request, onExchange) => {
    const activity = await receive(request);
    if (!activity) return 401;
    if (!("status" in activity)) return answer(activity);
    if (activity.body && (activity.status === 200 || activity.status === 412)) {
      // Only the exchange receipt crosses the HTTP boundary, never the held question or credentials.
      const { id, connectionName, failureDetail } = activity.body;
      onExchange?.({ id, connectionName, ...(failureDetail ? { failureDetail } : {}) });
    }
    // Teams expects a prompt sign-in response. Shutdown still waits for the answer.
    if (activity.resume) void track(resume(activity.resume));
    return activity.status;
  };

  const pending = new Set<Promise<unknown>>();
  let closing: Promise<void> | undefined;
  async function track<T>(task: Promise<T>) {
    pending.add(task);
    try {
      return await task;
    } finally {
      pending.delete(task);
    }
  }
  async function run<T>(action: () => Promise<T>, unavailable: T) {
    if (closing) return unavailable;
    return track(action()).catch(() => unavailable);
  }
  async function drain() {
    // A finishing sign-in can still start one answer.
    while (pending.size) await Promise.allSettled(pending);
    await close();
  }
  const api: Application = {
    ready: () =>
      run(async () => {
        await db.query("SELECT 1");
        return true;
      }, false),
    personal: (request, onExchange) => run(() => personal(request, onExchange), 503 as const),
    adminSignIn: (request) =>
      run(
        async () => (await deployment.adminSignIn?.(request)) ?? new Response(null, { status: 404 }),
        new Response(null, { status: 503 }),
      ),
    sources: (headers, change) =>
      run(async () => {
        const current = await adminSession?.(headers);
        if (!current || (current.language !== "en" && current.language !== "ar")) return null;
        if (change && !change.admin) return null;
        const page = await service.sourceRequest(
          current.session,
          change ? change.command : { action: "list" },
          change?.admin,
        );
        return { ...page, language: current.language };
      }, null),
  };
  return {
    api,
    stop: () => (closing ??= drain()),
  };
}

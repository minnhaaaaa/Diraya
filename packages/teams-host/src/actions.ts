import {
  outlookDraftConnector,
  outlookSendConnector,
  selectedResources,
  sharePointDocuments,
  type ExecutionOptions,
  type AssignmentActions,
} from "@diraya/company-brain";
import type { Settings } from "./deployment.ts";
import { destination, mailbox } from "./permissions.ts";
import { personalGrant } from "./personal.ts";

// A route is selected once at intake. Neither the AI nor a card can supply
// an address, replace a file, or extend the approval window on retry.
export function execution(settings: Settings): ExecutionOptions | undefined {
  const { tenant, policy, accounts, db, libraries = [], request = fetch } = settings;
  if (!policy?.actions?.length) return;
  type Chat = Parameters<NonNullable<ExecutionOptions["resolve"]>>[0];
  async function resolve(
    chat: Chat,
    ref: { id: string; revision: string },
    eligible = settings.eligible,
  ): Promise<AssignmentActions | null> {
    if (
      chat.tenant !== tenant ||
      !accounts.employee(chat.actor) ||
      !(await eligible(tenant, chat.actor))
    )
      return null;
    const {
      rows: [row],
    } = await db.query<{ purpose: string; created_at: Date; start_activity: string }>(
      `SELECT r.purpose,a.created_at,a.start_activity FROM assignments a JOIN assignment_revisions r
         ON r.tenant=a.tenant AND r.assignment=a.id AND r.revision=a.revision
       WHERE a.tenant=$1 AND a.owner_id=$2 AND a.conversation=$3 AND a.id=$4 AND a.revision=$5
         AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp()) AND NOT r.source_withdrawn`,
      [tenant, chat.actor, chat.conversation, ref.id, ref.revision],
    );
    const route = row && destination(policy, chat.actor, row.purpose);
    if (!route || !row) return null;
    const expiresAt = new Date(row.created_at.getTime() + route.minutes * 60_000);
    const plan: AssignmentActions = {};
    if (route.documents?.length) {
      plan.documents = route.documents.map((d, i) => ({ ...d, intent: route.key + "-" + i, expiresAt }));
    }
    if (route.mail) {
      const { action, ...addresses } = route.mail;
      plan.mail = {
        action,
        intent: route.key,
        request: { ...addresses, activity: row.start_activity, expiresAt },
      };
    }
    return plan;
  }
  const connectors = new Map(
    libraries.map(({ drive, host }) => [
      drive,
      sharePointDocuments(
        host,
        async (target) => {
          const token = accounts.employee(target.actor);
          if (
            target.drive !== drive ||
            target.tenant !== tenant ||
            !token ||
            !(await settings.eligible(tenant, target.actor)) ||
            !(await selectedResources(db, tenant, "sharepoint")).includes(drive)
          )
            return null;
          return { tenant, actor: target.actor, token, drive };
        },
        request,
      ),
    ]),
  );
  function documents(drive: string) {
    const connector = connectors.get(drive);
    if (!connector) throw new Error("Unregistered library");
    return connector;
  }
  async function own(actor: string) {
    const access = await personalGrant(settings, actor, "outlook");
    if (access?.mailActions !== true) return null;
    const { token, revision } = access;
    const response = await request("https://graph.microsoft.com/v1.0/me?$select=id,mail", {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const user = await response.json();
    if (user.id !== actor || typeof user.mail !== "string" || !user.mail.includes("@")) return null;
    return { tenant, actor, token, mailbox: user.mail, revision };
  }
  const grant = async (target: Parameters<Parameters<typeof outlookDraftConnector>[0]>[0]) => {
    const account = target.tenant === tenant && (await own(target.actor));
    return account && target.mailbox === account.mailbox ? account : null;
  };
  type Authority = NonNullable<ExecutionOptions["draft"]>["authorize"];
  function authorize(action: "outlook_send" | "outlook_draft"): Authority {
    return async (chat, phase, source, content, expiresAt) => {
      // Resolve local route metadata first. own() below must then obtain a
      // live delegated grant before checking the mailbox with Microsoft.
      const mail = (await resolve(chat, source, settings.enrolled))?.mail;
      if (
        mail?.action !== action ||
        expiresAt.getTime() !== mail.request.expiresAt.getTime() ||
        (phase !== "verify" && expiresAt.getTime() <= Date.now())
      )
        return null;
      for (const field of ["to", "cc", "bcc"] as const) {
        if (content && JSON.stringify(content[field] ?? []) !== JSON.stringify(mail.request[field] ?? []))
          return null;
      }
      const account = await own(chat.actor);
      return account && { revision: account.revision, resource: mailbox, mailbox: account.mailbox };
    };
  }
  const send = authorize("outlook_send");
  return {
    resolve: (chat, ref) => resolve(chat, ref),
    documents: {
      connector: {
        write: (target, ...args) => documents(target.drive).write(target, ...args),
        read: (target) => documents(target.drive).read(target),
      },
      async authorize(chat, phase, source, job) {
        const expected = (await resolve(chat, source))?.documents?.find((d) => d.intent === job.intent);
        return (
          !!expected &&
          !job.replace &&
          expected.drive === job.drive &&
          expected.folder === job.folder &&
          expected.title === job.title &&
          expected.name === job.name &&
          +expected.expiresAt === +job.expiresAt &&
          (phase === "verify" || +job.expiresAt > Date.now()) &&
          (await selectedResources(db, tenant, "sharepoint")).includes(job.drive)
        );
      },
    },
    draft: { outlook: outlookDraftConnector(grant, request), authorize: authorize("outlook_draft") },
    send: {
      outlook: outlookSendConnector(grant, request),
      authorizeSend: (chat, phase, source, content, expiry, details) =>
        details
          ? Promise.resolve(null)
          : send(chat, phase === "send" ? "create" : phase, source, content, expiry),
    },
  };
}

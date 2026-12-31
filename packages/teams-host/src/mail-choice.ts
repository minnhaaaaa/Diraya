import { createHash, randomUUID } from "node:crypto";
import { researchPurpose } from "./access.ts";
import type { Session, Settings } from "./deployment.ts";
import { purpose } from "./permissions.ts";
import { personalGrant } from "./personal.ts";
import type { Reply } from "./replies.ts";

type Next = Reply | { type: "resume"; opening: string };
type Offer = { ticket: string; stamp: string };
type Opening = { id: string; start_activity: string; offer?: Offer; mode: string; age: number };

// The first form chooses a server-defined route. Only the later preview can
// authorise a write. No address, assignment ID or instruction comes from the form.
export async function mailChoice(settings: Settings, session: Session, data: Record<string, unknown>): Promise<Next> {
  const { db, tenant, policy } = settings;
  const { to, locale, personalSelections, personalRevision } = session;
  const ar = locale === "ar";
  const unavailable: Reply = { textFormat: "plain", text: ar
    ? "تعذّر تأكيد الوجهة. تحقّق من اتصال Outlook وقدّم طلبك من جديد."
    : "I couldn’t confirm an approved destination. Check your Outlook connection and ask again." };
  const choosing = data.action === "choose-mail";
  if (to.group || to.tenant !== tenant || session.purpose || !policy || !personalSelections?.outlook ||
      (choosing ? Object.keys(data).sort().join(",") !== "action,destination,ticket" ||
        typeof data.destination !== "string" || typeof data.ticket !== "string" || data.ticket.length !== 36
        : data.action !== "open-mail" || !session.privateQuestion)) return unavailable;
  const grant = await personalGrant(settings, to.actor, "outlook", personalSelections.outlook);
  if (!grant?.mailActions) return unavailable;

  return db.transaction<Next>(async tx => {
    // Lock only after the live delegated check. Bind the original owner,
    // conversation, untouched private revision and short selection window.
    const { rows: [row] } = await tx.query<Opening>(
      `SELECT a.id,a.start_activity,a.intake->'mailChoice' AS offer,r.interpretation->>'mailChoice' AS mode,
        EXTRACT(EPOCH FROM (clock_timestamp()-a.created_at))/60 AS age
       FROM assignments a JOIN assignment_revisions r
         ON r.tenant=a.tenant AND r.assignment=a.id AND r.revision=a.revision
       WHERE a.tenant=$1 AND a.owner_id=$2 AND a.conversation=$3
         AND ${choosing ? "a.intake#>>'{mailChoice,ticket}'" : "a.start_activity"}=$4
         AND a.revision=1 AND a.turn_token IS NULL AND a.intake->>'status'='ready'
         AND r.purpose=$5 AND r.interpretation->>'intent'='action' AND NOT r.source_withdrawn
         AND a.created_at > clock_timestamp()-interval '5 minutes'
         AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())
         AND NOT EXISTS (SELECT 1 FROM assignment_runs WHERE tenant=a.tenant AND assignment=a.id)
         AND NOT EXISTS (SELECT 1 FROM assignment_groups WHERE tenant=a.tenant AND assignment=a.id)
         FOR UPDATE OF a`,
      [tenant, to.actor, to.conversation, choosing ? data.ticket : to.id, researchPurpose],
    );
    if (!row || (row.mode !== "outlook_send" && row.mode !== "outlook_draft")) return unavailable;
    const routes = (policy.actions ?? []).filter(a => a.actors.includes(to.actor) &&
      a.mail?.action === row.mode && !a.documents?.length && a.minutes > row.age);
    const choices = routes.map(({ mail }, index) => {
      const { to, cc, bcc } = mail!;
      const labels = [to.join(", "), cc?.length && "Cc " + cc.join(", "), bcc?.length && "Bcc " + bcc.join(", ")];
      return { title: labels.filter(Boolean).join(" · "), value: String(index) };
    });
    if (!choices.length || new Set(choices.map(c => c.title.toLowerCase())).size !== choices.length) return unavailable;
    const purposes = routes.map(route => purpose(policy, route));
    const stamp = createHash("sha256").update(JSON.stringify([
      purposes, grant.revision, grant.subject, personalRevision, personalSelections.outlook,
    ])).digest("hex");
    if (row.offer && row.offer.stamp !== stamp) return unavailable;

    if (!choosing) {
      const ticket = row.offer?.ticket ?? randomUUID();
      if (!row.offer) await tx.query(
        "UPDATE assignments SET intake=jsonb_set(intake,'{mailChoice}',$3::jsonb) WHERE tenant=$1 AND id=$2",
        [tenant, row.id, JSON.stringify({ ticket, stamp })],
      );
      const sending = row.mode === "outlook_send";
      return { attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: {
        type: "AdaptiveCard", version: "1.3", lang: locale, rtl: ar,
        body: [
          { type: "TextBlock", wrap: true, text: sending
            ? (ar ? "اختر المستلمين. سأعرض الرسالة عليك قبل الإرسال." : "Choose recipients. You’ll review the email before sending.")
            : (ar ? "اختر المستلمين. سأعرض المسوّدة عليك قبل حفظها." : "Choose recipients. You’ll review the draft before saving.") },
          { type: "Input.ChoiceSet", id: "destination", style: "expanded", isMultiSelect: false, isRequired: true,
            label: ar ? "المستلمون المعتمدون" : "Approved recipients", choices },
        ],
        actions: [{ type: "Action.Submit", title: ar ? "تجهيز المعاينة" : "Prepare preview",
          data: { action: "choose-mail", ticket } }],
      } }] };
    }
    const selected = purposes[choices.findIndex(c => c.value === data.destination)];
    if (!row.offer || !selected) return unavailable;
    // Consume once and preserve the original objective, constraints, evidence
    // requirements, intake budget and expiry. Never replace the original brief.
    await tx.query("UPDATE assignments SET revision=2,intake=intake-'mailChoice' WHERE tenant=$1 AND id=$2",
      [tenant, row.id]);
    await tx.query(
      `INSERT INTO assignment_revisions (tenant,assignment,revision,activity,objective,constraints,completion_check,purpose,interpretation)
       SELECT tenant,assignment,2,$3,objective,constraints,completion_check,$4,interpretation
       FROM assignment_revisions WHERE tenant=$1 AND assignment=$2 AND revision=1`,
      [tenant, row.id, to.id, selected],
    );
    return { type: "resume", opening: row.start_activity };
  });
}

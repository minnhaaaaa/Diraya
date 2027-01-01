import { outlookAlerts, type AlertHost, type Voice } from "@diraya/company-brain";
import type { Settings } from "./deployment.ts";
import type { Address } from "./activity.ts";
import { personalGrant } from "./personal.ts";
import { chatLines } from "./replies.ts";

type Approval = Omit<NonNullable<Awaited<ReturnType<AlertHost["grant"]>>>, "token">;

// These inputs belong to the host, never to card submissions. The approved
// private address is recorded from a verified Teams activity during opt-in.
export function teamsAlerts(settings: Settings, destination: Address, activation: string, consent: {
  current(): Promise<(Approval & { conversation: string }) | null>;
  reserve: AlertHost["reserve"];
}, voice: Voice) {
  const to = structuredClone(destination);
  const { actor, tenant } = to;
  const assess = settings.models.assessMail;
  if (!assess || tenant !== settings.tenant || to.group || !to.conversation || !actor || !activation)
    throw new Error("Private alert setup unavailable");
  const identity = { tenant, actor, mailbox:actor, activation };
  const grant = async () => {
    const approval = await consent.current();
    if (!approval || approval.conversation !== to.conversation || approval.tenant !== tenant ||
        approval.actor !== actor || approval.mailbox !== actor || approval.activation !== activation ||
        !approval.optedIn || !approval.monitoring || !approval.calls || !approval.revision) return null;
    const mailbox = await personalGrant(settings,actor,"outlook");
    if (!mailbox?.resources.includes("me")) return null;
    return { ...approval, token:mailbox.token, revision:JSON.stringify([approval.revision,mailbox.revision]) };
  };
  return outlookAlerts(settings.db,identity,{
    grant,
    screen: (_,text) => settings.allowText(text),
    async privateTeams(_, message) {
      const current = await grant();
      if (!current) throw new Error("Alerts paused");
      const ar = current.language === "ar";
      const receipt = await settings.send(to,chatLines([
        ar ? "يرجى مراجعة هذه الرسالة." : "Please review this email.",
        ...(message.evidence ? [message.evidence] : []),
        { label:ar ? "فتح الرسالة في Outlook" : "Open in Outlook", url:message.url },
      ]));
      if (!receipt) throw new Error("Missing private alert receipt");
    },
    async reserve(owner,revision,operation,received) {
      const current = await grant();
      if (!current || current.revision !== revision) return false;
      return consent.reserve(owner,JSON.parse(revision)[0],operation,received);
    },
  },assess,voice,settings.request);
}

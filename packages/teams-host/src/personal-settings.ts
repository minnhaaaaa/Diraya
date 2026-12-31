import type { Address } from "./activity.ts";
import type { Settings } from "./deployment.ts";
import { configuredSources, permittedResources, personalChoices, personalGrant, personalSources, type PersonalSource } from "./personal.ts";
import type { Locale, Reply } from "./replies.ts";

const labels = {
  teams: ["Teams chats", "محادثات Teams"],
  teamsChannels: ["Teams channels", "قنوات Teams"],
  outlook: ["Outlook email", "بريد Outlook"],
  gmail: ["Gmail", "بريد Gmail"],
  slack: ["Slack", "قنوات Slack"],
} as const;

// Match questions about a connection only. Extra words can be a search
// term or a request for specific messages and must follow ordinary intake.
function asksAboutAccess(text: string) {
  const request = text.replace(/^(?:hey )?(?:di)?raya[,،]? /iu, "").replace(/(?:,? please| الآن| الحين)$/iu, "");
  const source = /^(?:(?:my|me) )?(?:(?:microsoft )?teams(?: (?:chats?|channels?|messages?|dms?))?|(?:gmail|outlook|slack)(?: (?:inbox|emails?|mail|messages?|channels?|chats?))?|(?:personal |private )?(?:chats?|messages?|emails?|inbox))(?: (?:in|on) (?:teams|gmail|outlook|slack))?$/iu;
  const target = /^(?:(?:can|could) (?:you|u) (?:see|read|access|view|search)|(?:do|can) (?:you|u) (?:have|get) access to|are (?:you|u) connected to) (.+)$/iu.exec(request)
    ?? /^(?:is|are) (.+) (?:connected|enabled|linked|on)$/iu.exec(request);
  if (target) return source.test(target[1]!);
  const arabic = request.replace(/[\u064b-\u065fـ]/gu, "");
  const object = /^(?:هل )?(?:(?:يمكنك|تقدر|تستطيع|بإمكانك) (?:تشوف|تقرأ|قراءة|رؤية|الوصول (?:إلى|الى|ل)|الاطلاع على)|(?:عندك|لديك) (?:صلاحية (?:قراءة|الوصول إلى|الوصول الى)|وصول (?:إلى|الى))) (.+)$/u.exec(arabic)
    ?? /^(?:هل )?(.+) (?:متصل|متصلة|مربوط|مربوطة|مفعل|مفعلة)$/u.exec(arabic);
  return !!object && /^(?:(?:محادثاتي|محادثات|رسائلي|رسائل|قنواتي|قنوات|بريدي|حسابي)(?: الشخصية| الخاصة| الإلكتروني)?(?: (?:في |على )?(?:تيمز|تيمس|Teams|جيميل|Gmail|أوتلوك|اوتلوك|Outlook|سلاك|Slack))?|(?:تيمز|تيمس|Teams|جيميل|Gmail|أوتلوك|اوتلوك|Outlook|سلاك|Slack))(?: الخاصة بي)?$/iu.test(object[1]!);
}

export function personalSettingsRequest(text: string) {
  const request = text.trim().replace(/[.!?؟،…]+$/u, "").replace(/\s+/gu, " ");
  return asksAboutAccess(request) || /^(?:\/privacy|(?:please )?(?:(?:show(?: me)?|open|manage|change|update|reconnect) )?(?:my sources|(?:my )?(?:privacy|personal sources?|connected accounts?|source settings|privacy settings)))$/iu.test(request) ||
    /^(?:(?:اعرض|افتح|تغيير|إدارة|ادارة|شو|ما هي) )?(?:مصادري|مصادري الشخصية|الخصوصية|[إا]عدادات الخصوصية|[إا]عدادات المصادر|حساباتي المرتبطة)$/u.test(request);
}

export async function personalPrompt(settings: Settings, to: Address, locale: Locale, explicit: boolean): Promise<Reply | undefined> {
  const { db, tenant } = settings;
  if (to.group || to.tenant !== tenant) return;
  const local = (en: string, ar: string) => locale === "ar" ? ar : en;
  const options = (await Promise.all(configuredSources(settings).map(async source =>
    (await permittedResources(settings, source)).length ? source : undefined)))
    .filter((source): source is PersonalSource => source !== undefined);
  if (!options.length) {
    if (!explicit) return;
    if (!(await personalChoices(db, tenant, to.actor)).enabled.length) return {
      text: local("No personal sources are available. I can still help with approved company documents.",
        "لا تتوفر مصادر شخصية حاليًا. يمكنني مساعدتك بمستندات الشركة المعتمدة."),
      textFormat: "plain",
    };
  }
  const { rows: [row] } = await db.query<{ prompt: string; revision: string | null; enabled: PersonalSource[] }>(
    `INSERT INTO teams_personal_choices (tenant,actor,conversation,offered,prompt,prompt_until)
      VALUES ($1,$2,$3,$4,gen_random_uuid(),clock_timestamp()+interval '30 minutes')
      ON CONFLICT (tenant,actor) DO UPDATE SET conversation=excluded.conversation,offered=excluded.offered,
        prompt=excluded.prompt,prompt_until=excluded.prompt_until
      WHERE $5
      RETURNING prompt,revision::text,enabled`,
    [tenant, to.actor, to.conversation, options, explicit],
  );
  if (!row) return;
  const submit = (title: string, action: string) => ({
    type: "Action.Submit", title, data: { action, prompt: row.prompt },
  });
  const hidden = row.enabled.filter(source => !options.includes(source));
  const mailActions = options.includes("outlook") &&
    settings.policy?.actions?.some(route => route.mail && route.actors.includes(to.actor));
  const toggles = await Promise.all(options.map(async source => {
    const enabled = row.enabled.includes(source);
    const connected = enabled && row.revision &&
      await personalGrant(settings, to.actor, source).then(Boolean).catch(() => false);
    const status = !enabled ? local("off", "متوقف") : connected
      ? local("connected", "متصل") : local("reconnect", "أعد الاتصال");
    return {
      type: "Input.Toggle", id: source,
      title: labels[source][locale === "ar" ? 1 : 0] + " (" + status + ")",
      value: String(enabled), valueOn: "true", valueOff: "false", wrap: true,
    };
  }));
  return { attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: {
    type: "AdaptiveCard", version: "1.2", lang: locale, rtl: locale === "ar",
    body: [
      { type: "TextBlock", weight: "Bolder", wrap: true, text: local("Your personal sources", "مصادرك الشخصية") },
      { type: "TextBlock", wrap: true, text: local(
        "Choose which messages I can search for your private requests. I can use relevant excerpts with your organisation’s AI. Sharing with others needs your approval. You can still ask about company documents with all options off.",
        "اختر الرسائل التي يمكنني البحث فيها لطلباتك الخاصة. قد أستخدم مقتطفات ذات صلة مع خدمة الذكاء الاصطناعي لمؤسستك. مشاركة المعلومات مع الآخرين تتطلب موافقتك. يمكنك السؤال عن مستندات الشركة حتى مع إيقاف جميع الخيارات.") },
      ...(explicit ? [{ type: "TextBlock", wrap: true, text: local(
        "I can search connected sources when you ask. These are your saved settings. I didn’t read any messages to check them.",
        "يمكنني البحث في المصادر المتصلة عندما تطلب ذلك. هذه إعداداتك المحفوظة. لم أقرأ أي رسائل للتحقق منها.") }] : []),
      ...toggles,
      ...(mailActions ? [{ type: "TextBlock", wrap: true, text: local(
        "Outlook may request permission to draft or send mail. I’ll ask you to approve each action first.",
        "قد يطلب Outlook إذنًا لإنشاء مسودات أو إرسال البريد. سأطلب موافقتك قبل كل إجراء.") }] : []),
      ...(hidden.length ? [{ type: "TextBlock", wrap: true, text: local(
        "Saving also turns off unavailable sources — ", "يُوقف الحفظ أيضًا المصادر غير المتاحة — ") +
        hidden.map(source => labels[source][locale === "ar" ? 1 : 0]).join(", ") }] : []),
      { type: "TextBlock", wrap: true, text: local("Save again to reconnect. Say “privacy settings” here to change your choices.",
        "احفظ مجددًا لإعادة الاتصال. قل «إعدادات الخصوصية» هنا لتغيير اختياراتك.") },
    ],
    actions: [
      ...(options.length ? [submit(local("Save choices", "حفظ اختياراتي"), "save-personal")] : []),
      submit(row.enabled.length ? local("Turn all off", "إيقاف الكل") : local("Keep all off", "إبقاء الكل متوقفًا"), "disable-personal"),
    ],
  } }] };
}

export async function savePersonal(settings: Settings, to: Address, data: Record<string, unknown>, locale: Locale): Promise<Reply> {
  const { db, tenant } = settings;
  const local = (en: string, ar: string) => locale === "ar" ? ar : en;
  const stale: Reply = { text: local("I couldn’t save these choices. Ask for “privacy settings” to review them again.",
    "تعذّر حفظ اختياراتك. اطلب «إعدادات الخصوصية» لمراجعتها مجددًا."), textFormat: "plain" };
  if (to.group || to.tenant !== tenant || typeof data.prompt !== "string" ||
      (data.action !== "save-personal" && data.action !== "disable-personal") ||
      Object.keys(data).some(key => !["action", "prompt"].includes(key) &&
        (!personalSources.some(source => source === key) || (data[key] !== "true" && data[key] !== "false")))) return stale;
  const enabled = data.action === "save-personal" ? personalSources.filter(source => data[source] === "true") : [];
  for (const source of enabled) if (!(await permittedResources(settings, source)).length) return stale;
  if (!settings.accounts.employee(to.actor) || !await settings.eligible(tenant, to.actor)) return stale;
  const result = await db.query(
    `UPDATE teams_personal_choices SET enabled=$5,revision=gen_random_uuid(),decided_at=clock_timestamp(),
      prompt=NULL,conversation=NULL,offered='{}',prompt_until=NULL
      WHERE tenant=$1 AND actor=$2 AND conversation=$3 AND prompt::text=$4 AND prompt_until>clock_timestamp()
        AND offered @> $5::text[] RETURNING 1`,
    [tenant, to.actor, to.conversation, data.prompt, enabled],
  );
  if (!result.rows.length) return stale;
  const connect = await settings.connectPersonal?.(to.actor, enabled, locale);
  if (connect) return connect;
  return { text: local(
    enabled.length ? "Saved your choices. Ask for “privacy settings” to change them or reconnect." :
      "All personal sources are off. Ask for “privacy settings” to change this.",
    enabled.length ? "حفظت اختياراتك. اطلب «إعدادات الخصوصية» لتغييرها أو إعادة الاتصال." :
      "جميع المصادر الشخصية متوقفة. اطلب «إعدادات الخصوصية» لتغيير ذلك.",
  ), textFormat: "plain" };
}

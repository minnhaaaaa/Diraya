import type { Address } from "./activity.ts";
import type { Settings } from "./deployment.ts";
import { configuredSources, permittedResources, personalChoices, personalGrant, personalSources, type PersonalSource } from "./personal.ts";
import type { Locale, Reply } from "./replies.ts";

const labels = {
  teams: ["Teams chats", "محادثات Teams"],
  teamsMeetings: ["Teams meetings and attendance", "اجتماعات Teams والحضور"],
  teamsChannels: ["Teams channels", "قنوات Teams"],
  outlook: ["Outlook email", "بريد Outlook"],
  gmail: ["Gmail", "بريد Gmail"],
  slack: ["Slack", "قنوات Slack"],
} as const;

// An explicit command remains available for clients with saved shortcuts.
// Ordinary language goes through the same model intake as every question.
export function personalSettingsRequest(text: string) {
  return text.trim().toLowerCase() === "/privacy";
}

// A first private message reserves one greeting per employee.
export async function welcome(settings: Settings, to: Address, locale: Locale): Promise<Reply | undefined> {
  if (to.group || to.tenant !== settings.tenant) return;
  const { rows } = await settings.db.query(
    `INSERT INTO teams_personal_choices (tenant,actor) VALUES ($1,$2)
     ON CONFLICT (tenant,actor) DO NOTHING RETURNING 1`,
    [to.tenant, to.actor],
  );
  if (!rows.length) return;
  const ar = locale === "ar";
  return { attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: {
    type: "AdaptiveCard", version: "1.2", lang: locale, rtl: ar,
    body: [
      { type: "TextBlock", weight: "Bolder", wrap: true, text: ar ? "أهلًا، أنا دراية." : "Hi, I’m Diraya." },
      { type: "TextBlock", wrap: true, text: ar
        ? "اسألني بطريقتك. أقدر أساعدك في البحث عن المعلومات، وأعرض لك مصادرها، وأتابع العمل مع فريقك."
        : "Ask me in your own words. I can find answers, show you where they came from and help your team keep track of work." },
      { type: "TextBlock", wrap: true, text: ar
        ? "يمكنك سؤالي عن مستندات الشركة المتاحة لك الآن. اختر المصادر الإضافية التي تريد ربطها، أو تابع من دون ربطها."
        : "You can ask about company documents you have access to right away. Choose any extra sources you’d like to connect, or keep chatting without them." },
    ],
    // This button only opens a fresh settings card for the signed-in employee.
    actions: [{ type: "Action.Submit", title: ar ? "ربط المصادر" : "Connect sources", data: { action: "open-personal" } }],
  } }] };
}

export async function personalPrompt(settings: Settings, to: Address, locale: Locale): Promise<Reply | undefined> {
  const { db, tenant } = settings;
  if (to.group || to.tenant !== tenant) return;
  const local = (en: string, ar: string) => locale === "ar" ? ar : en;
  const options = (await Promise.all(configuredSources(settings).map(async source =>
    (await permittedResources(settings, source)).length ? source : undefined)))
    .filter((source): source is PersonalSource => source !== undefined);
  if (!options.length) {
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
      RETURNING prompt,revision::text,enabled`,
    [tenant, to.actor, to.conversation, options],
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
        "Choose what I can search for your private requests. I can use relevant excerpts with your organisation’s AI. Sharing with others needs your approval. You can still ask about company documents with all options off.",
        "اختر المصادر التي يمكنني البحث فيها لطلباتك الخاصة. قد أستخدم مقتطفات ذات صلة مع خدمة الذكاء الاصطناعي لمؤسستك. مشاركة المعلومات مع الآخرين تتطلب موافقتك. يمكنك السؤال عن مستندات الشركة حتى مع إيقاف جميع الخيارات.") },
      { type: "TextBlock", wrap: true, text: local(
        "I can search connected sources when you ask. These are your saved settings. I didn’t read any messages to check them.",
        "يمكنني البحث في المصادر المتصلة عندما تطلب ذلك. هذه إعداداتك المحفوظة. لم أقرأ أي رسائل للتحقق منها.") },
      ...(options.includes("teamsMeetings") ? [{ type: "TextBlock", wrap: true, text: local(
        "This includes scheduled times and available attendance reports for meetings you organise. To search meeting messages, also connect Teams chats if your organisation allows personal chat search.",
        "تشمل الاجتماعات المواعيد وتقارير الحضور المتاحة للاجتماعات التي تنظّمها. للبحث في رسائل الاجتماعات، اربط محادثات Teams أيضًا إذا سمحت مؤسستك بالبحث في محادثاتك.") }] : []),
      ...toggles,
      ...(mailActions ? [{ type: "TextBlock", wrap: true, text: local(
        "Outlook may request permission to draft or send mail. I’ll ask you to approve each action first.",
        "قد يطلب Outlook إذنًا لإنشاء مسودات أو إرسال البريد. سأطلب موافقتك قبل كل إجراء.") }] : []),
      ...(hidden.length ? [{ type: "TextBlock", wrap: true, text: local(
        "Saving also turns off unavailable sources — ", "يُوقف الحفظ أيضًا المصادر غير المتاحة — ") +
        hidden.map(source => labels[source][locale === "ar" ? 1 : 0]).join(", ") }] : []),
      { type: "TextBlock", wrap: true, text: local("You can change your choices here at any time. To reconnect, save again.",
        "يمكنك تغيير اختياراتك هنا في أي وقت. احفظ مجددًا لإعادة الاتصال.") },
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
  const stale: Reply = { text: local("I couldn’t save these choices. Use Connect sources to review them again.",
    "تعذّر حفظ اختياراتك. اضغط على «ربط المصادر» لمراجعتها مجددًا."), textFormat: "plain" };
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
    enabled.length ? "Saved your choices. Use Connect sources to change them or reconnect." :
      "All personal sources are off. Use Connect sources to change this.",
    enabled.length ? "حفظت اختياراتك. اضغط على «ربط المصادر» لتغييرها أو إعادة الاتصال." :
      "جميع المصادر الشخصية متوقفة. اضغط على «ربط المصادر» لتغيير ذلك.",
  ), textFormat: "plain" };
}

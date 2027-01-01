import type { SavedConnections } from "./source-connections.ts";
import type { Address } from "./activity.ts";
import type { Settings } from "./deployment.ts";
import { configuredSources, permittedResources, personalChoices, personalGrant, personalSources, type PersonalSource } from "./personal.ts";
import { connectionSuccess, type Locale, type Reply } from "./replies.ts";

const labels = {
  teams: ["Teams chats", "محادثات Teams"],
  teamsMeetings: ["Teams meetings and available attendance reports", "اجتماعات Teams وتقارير الحضور المتاحة"],
  teamsChannels: ["Teams channels", "قنوات Teams"],
  outlook: ["Outlook email", "بريد Outlook"],
  gmail: ["Gmail", "بريد Gmail"],
  slack: ["Slack", "قنوات Slack"],
  github: ["GitHub repositories", "مستودعات GitHub"],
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
      { type: "TextBlock", weight: "Bolder", wrap: true, text: ar ? "أهلًا، أنا دراية." : "Hi, this is Deraya." },
      { type: "TextBlock", wrap: true, text: ar
        ? "اسألني عن ملفات الشركة المتاحة لك. ربط مصادرك الشخصية اختياري."
        : "Ask about company files you can access. Connecting personal sources is optional." },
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
      ? local("connected", "متصل") : local("check connection", "تحقّق من الاتصال");
    return {
      type: "Input.Toggle", id: source,
      title: labels[source][locale === "ar" ? 1 : 0] + " (" + status + ")",
      value: String(enabled), valueOn: "true", valueOff: "false", wrap: true,
    };
  }));
  return { attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: {
    type: "AdaptiveCard", version: "1.3", lang: locale, rtl: locale === "ar",
    body: [
      { type: "TextBlock", weight: "Bolder", wrap: true, text: local("Your personal sources", "مصادرك الشخصية") },
      { type: "TextBlock", wrap: true, text: local(
        "Your organisation’s AI may use relevant excerpts. Sharing with others needs your approval. Disconnect anytime.",
        "قد يستخدم ذكاء مؤسستك الاصطناعي مقتطفات ذات صلة. لن أشاركها مع الآخرين دون موافقتك. يمكنك فصل المصادر متى شئت.") },
      ...(settings.policy?.personalChats && options.includes("teams") && options.includes("teamsMeetings")
        ? [{ type: "TextBlock", wrap: true, text: local(
          "For meeting messages, connect both Teams chats and meetings.",
          "للبحث في رسائل الاجتماعات، اربط محادثات Teams والاجتماعات معًا.") }] : []),
      ...toggles,
      ...(settings.callPilot?.actor===to.actor && row.enabled.includes("outlook") && settings.callPilot.until>Date.now()
        ? [{type:"TextBlock",wrap:true,text:local(
          "Optional trial. AI checks new Outlook previews for up to 15 minutes. One urgent call at most to your verified number ending ",
          "اختياري. يفحص الذكاء الاصطناعي معاينات بريد Outlook الجديد لمدة تصل إلى ١٥ دقيقة. اتصال عاجل واحد كحد أقصى برقمك الموثق المنتهي بـ ")
          +settings.callPilot.verifiedPhone.slice(-4)},
          {type:"ActionSet",actions:[
            {...submit(local("Start alerts","بدء التنبيهات"),"start-alerts"),associatedInputs:"none"},
            {...submit(local("Stop alerts","إيقاف التنبيهات"),"stop-alerts"),associatedInputs:"none"},
          ]}] : []),
      ...(mailActions ? [{ type: "TextBlock", wrap: true, text: local(
        "I’ll ask before drafting or sending email in Outlook.",
        "سأطلب موافقتك قبل إنشاء مسوّدة أو إرسال بريد في Outlook.") }] : []),
      ...(hidden.length ? [{ type: "TextBlock", wrap: true, text: local(
        "Saving also turns off unavailable sources — ", "يُوقف الحفظ أيضًا المصادر غير المتاحة — ") +
        hidden.map(source => labels[source][locale === "ar" ? 1 : 0]).join(", ") }] : []),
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
      Object.keys(data).some(key => !["action", "prompt", "repositoryLink", "brief-outlook", "brief-teams"].includes(key) &&
        (!personalSources.some(source => source === key) || (data[key] !== "true" && data[key] !== "false")))) return stale;
  const enabled = data.action === "save-personal" ? personalSources.filter(source => data[source] === "true") : [];
  for (const source of enabled) if (!(await permittedResources(settings, source)).length) return stale;
  if (!settings.accounts.employee(to.actor) || !await settings.eligible(tenant, to.actor)) return stale;
  // A repeated save should consume the card without invalidating a healthy
  // connection. An expired grant or any change requires a fresh revision.
  const key = [tenant, to.actor, to.conversation, data.prompt, enabled];
  const current = `tenant=$1 AND actor=$2 AND conversation=$3 AND prompt::text=$4
    AND prompt_until>clock_timestamp() AND offered @> $5::text[]`;
  const same = enabled.length > 0 && (await db.query(
    `SELECT 1 FROM teams_personal_choices WHERE ${current} AND enabled=$5::text[]`, key,
  )).rows.length === 1;
  const keep = same && (await Promise.all(enabled.map(source =>
    personalGrant(settings, to.actor, source).then(Boolean)))).every(Boolean);
  const saved = await db.transaction(async tx => {
    const revision = crypto.randomUUID();
    let retained: Record<string, string> = {};
    if (!keep && enabled.length && settings.retainPersonal) {
      // Serialize with rotation and callbacks. No network access under this lock.
      const { rows: [previous] } = await tx.query<SavedConnections>(
        `SELECT enabled,revision::text,connections FROM teams_personal_choices WHERE ${current} FOR UPDATE`, key,
      );
      if (!previous) return;
      retained = settings.retainPersonal(to.actor, previous, revision, enabled);
    }
    const { rows } = await tx.query<{ revision: string }>(
      `UPDATE teams_personal_choices SET enabled=$5,decided_at=clock_timestamp(),
        revision=CASE WHEN $6 THEN revision ELSE $7::uuid END,
        connections=CASE WHEN $6 THEN connections ELSE $8::jsonb END,
        prompt=NULL,conversation=NULL,offered='{}',prompt_until=NULL
        WHERE ${current} AND (NOT $6 OR enabled=$5::text[]) RETURNING revision::text`,
      [...key, keep, revision, JSON.stringify(retained)],
    );
    return rows[0];
  });
  if (!saved) return stale;
  // Only the provider's verified one-time callback may send a success
  // message. Its recipient comes from the original signed Teams activity.
  const notify = async (provider: string) => {
    if (!enabled.length || !await settings.eligible(tenant, to.actor) ||
        (await personalChoices(db, tenant, to.actor)).revision !== saved.revision ||
        !settings.accounts.employee(to.actor)) return;
    await settings.send(to, { text: connectionSuccess(locale, provider), textFormat: "plain" })
      .catch(error => settings.report?.("delivery_failed", error));
  };
  const connect = await settings.connectPersonal?.(to.actor, enabled, locale, notify);
  if (connect) return connect;
  if (keep) return { text: connectionSuccess(locale), textFormat: "plain" };
  return { text: enabled.length
    ? local("Choices saved. Use Connect sources to check access.", "حفظت اختياراتك. راجع الاتصال عبر «ربط المصادر».")
    : local("All personal sources are off.", "جميع المصادر الشخصية متوقفة."), textFormat: "plain" };
}

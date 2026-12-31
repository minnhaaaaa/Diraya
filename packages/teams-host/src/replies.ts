import { answerLanguage, citationUrl, type Answer, type Citation } from "@diraya/company-brain";

export type Locale = "en" | "ar";
export type Reply =
  | { text: string; textFormat: "plain" | "xml" }
  | { attachments: { contentType: string; content: object }[] };

// Match the evidence verifier even when a title is longer than the question.
export function localeOf(text: string): Locale {
  return answerLanguage(text) === "Arabic" ? "ar" : "en";
}

// This text is only for a completed provider handoff. Saving choices alone
// does not give Diraya access to messages.
export function connectionSuccess(locale: Locale, provider?: string): string {
  if (locale === "ar") return (provider ? "تم ربط " + provider : "تم الربط") + ". اسألني عمّا تحتاجه في عملك.";
  return (provider ? "Connected to " + provider : "Connected") + ". Ask me anything about your work.";
}

const notices = {
  not_enabled: [
    "Diraya isn’t enabled for your account. Please contact your IT administrator.",
    "دراية غير مفعّلة لحسابك. يرجى التواصل مع مسؤول تقنية المعلومات.",
  ],
  no_text: ["Send me your question as text.", "أرسل سؤالك كنص."],
  too_long: [
    "That question is too long. Please keep it under 2,000 characters.",
    "السؤال طويل جدًا. يرجى ألا يتجاوز 2000 حرف.",
  ],
  blocked: [
    "I can’t process that message. It may contain a password, key or other restricted content.",
    "لا يمكنني معالجة هذه الرسالة. قد تحتوي على كلمة مرور أو مفتاح أو محتوى مقيّد.",
  ],
  // The same words whether evidence is missing or restricted.
  no_answer: [
    "I couldn’t find enough evidence to answer that from the sources available to you.",
    "لم أجد أدلة كافية للإجابة عن ذلك من المصادر المتاحة لك.",
  ],
  delayed: [
    "This is taking longer than usual. I’ve saved your question and will reply here when I’ve checked it.",
    "يستغرق هذا وقتًا أطول من المعتاد. حفظت سؤالك وسأرد هنا بعد التحقق.",
  ],
  interrupted: [
    "I couldn’t finish checking that. Please ask me again later.",
    "تعذّر إكمال التحقق. يرجى إعادة السؤال لاحقًا.",
  ],
  sign_in_pending: [
    "Please finish the Microsoft sign-in above for your first question, then send this new message again.",
    "يرجى إكمال تسجيل الدخول إلى Microsoft للسؤال الأول، ثم إرسال الرسالة الجديدة مرة أخرى.",
  ],
  sign_in_failed: [
    "I couldn’t confirm your Microsoft account, so I haven’t searched anything. Please ask again. If this keeps happening, contact your IT administrator.",
    "تعذّر التحقق من حسابك في Microsoft، لذلك لم أبحث في أي مصدر. يرجى إعادة السؤال. إذا تكرر ذلك، تواصل مع مسؤول تقنية المعلومات.",
  ],
  no_assignment: [
    "What would you like me to find? Ask about sources available in this chat.",
    "ما الذي تريد أن أبحث عنه؟ اسألني عن المصادر المتاحة في هذه المحادثة.",
  ],
} as const;
export type Notice = keyof typeof notices;

export function notice(kind: Notice, locale: Locale): Reply {
  return { text: notices[kind][locale === "ar" ? 1 : 0], textFormat: "plain" };
}

// Teams answers this card by itself with a token for `resource`. The employee
// sees the button only if that silent sign-in fails.
export function signInCard(connectionName: string,
  resource: import("./bot-oauth.ts").SignInResource,
  locale: Locale): Reply {
  const ar = locale === "ar";
  return {
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.oauth",
        content: {
          text: ar ? "سجّل الدخول لأبحث في المستندات المتاحة لك." : "Sign in so I can search the documents you can open.",
          connectionName,
          tokenExchangeResource: resource.tokenExchangeResource,
          tokenPostResource: resource.tokenPostResource,
          buttons: [{ type: "signin", title: ar ? "تسجيل الدخول باستخدام Microsoft" : "Sign in with Microsoft", value: resource.signInLink }],
        },
      },
    ],
  };
}

// Keep each employee or source field on one line. Teams can auto-link plain
// text, so only append a verified citation URL outside these fields.
export function chatText(text: string): string {
  return text.replace(/\p{Bidi_Control}/gu, "").replace(/\s+/gu, " ").trim()
    .replace(/</g, "‹").replace(/>/g, "›").replace(/@/g, "[at]")
    .replace(/\b([a-z][a-z0-9+.-]*):(?=\/\/)|\b(https?|ftp|tel|mailto|javascript|data|file|msteams):(?=\S)/gi,
      scheme => scheme.slice(0, -1) + "[:]")
    .replace(/(?<=[\p{L}\p{N}-])[.。．｡](?!pdf\b)(?=[\p{L}]|\d+\.\d+\.\d+)/giu, "[.]");
}

export type PdfLink = (url: URL) => string | null;
export type ChatLine = string | { label: string; url: string };

// Teams web leaves bare URLs in plain messages inert. Use only its basic
// HTML subset for citations and escape all other text, including the label.
export function chatLines(lines: ChatLine[], pdfLink?: PdfLink): Extract<Reply, { text: string }> {
  if (lines.every(line => typeof line === "string"))
    return { text: lines.join("\n"), textFormat: "plain" };
  const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const text = lines.map(line => {
    if (typeof line === "string") return escape(line);
    const url = new URL(line.url);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid source link");
    const href = pdfLink ? pdfLink(url) : url.href;
    return href ? '<a href="' + escape(href) + '">' + escape(line.label) + '</a>' : escape(line.label);
  }).join("<br/>");
  return { text, textFormat: "xml" };
}

export function answerReply(answer: Answer, locale: Locale, pdfLink?: PdfLink): Reply {
  if (answer.status === "insufficient_evidence") return notice("no_answer", locale);
  const ar = locale === "ar";
  const sources = new Map<string, { number: number; labels: Set<string> }>();
  function reference(page: Citation) {
    const url = page.sharedExcerpt ? "" : citationUrl(page);
    let source = sources.get(url);
    if (!source) {
      source = { number: sources.size + 1, labels: new Set() };
      sources.set(url, source);
    }
    if (page.sharedExcerpt) source.labels.add(ar ? "مقتطف تمت مشاركته" : "Shared excerpt");
    else {
      const label = [chatText(page.title)];
      if (!page.source || page.attachment) label.push((ar ? "صفحة " : "Page ") + page.page);
      if (page.partial) label.push(ar ? "استخراج جزئي" : "Partial extraction");
      source.labels.add(label.join(" · "));
    }
    return "[" + source.number + "]";
  }
  const lines: ChatLine[] = answer.status === "conflict"
    ? [chatText(answer.message), ...answer.citations.map(page =>
        "“" + chatText(page.quote) + "” " + reference(page))]
    : answer.claims.map(({ statement, citation }) => chatText(statement) + " " + reference(citation));
  for (const [url, { number, labels }] of sources) {
    const label = "[" + number + "] " + [...labels].join(" · ");
    lines.push("", url ? { label, url } : label);
  }
  return chatLines(lines, pdfLink);
}

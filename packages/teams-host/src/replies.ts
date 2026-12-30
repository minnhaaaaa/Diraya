import type { Answer, Citation } from "@diraya/company-brain";

export type Locale = "en" | "ar";
export type Reply =
  | { text: string; textFormat: "plain" }
  | { attachments: { contentType: string; content: object }[] };

// Reply in the script that dominates the question.
export function localeOf(text: string): Locale {
  const count = (script: RegExp) => text.match(script)?.length ?? 0;
  return count(/\p{Script=Arabic}/gu) > count(/\p{Script=Latin}/gu) ? "ar" : "en";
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
    "What would you like me to find? Ask me about your company’s approved documents.",
    "ما الذي تريد أن أبحث عنه؟ اسألني عن مستندات شركتك المعتمدة.",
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

export function answerReply(answer: Answer, locale: Locale): Reply {
  if (answer.status === "insufficient_evidence") return notice("no_answer", locale);
  const ar = locale === "ar";
  // TextRuns keep any Markdown or links inside document text inert.
  const line = (text: string, style: object = {}) => ({
    type: "RichTextBlock",
    inlines: [{ type: "TextRun", text, ...style }],
  });
  function source(page: Citation) {
    if (page.sharedExcerpt) return line(ar ? "مقتطف تمت مشاركته" : "Shared excerpt");
    const url = new URL(page.url);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid source link");
    const label = [page.title, (ar ? "صفحة " : "Page ") + page.page];
    if (page.partial) label.push(ar ? "استخراج جزئي" : "Partial extraction");
    return line(label.join(" · "), {
      color: "Accent",
      selectAction: { type: "Action.OpenUrl", url: url.href },
    });
  }
  const body =
    answer.status === "conflict"
      ? [
          line(answer.message, { weight: "Bolder" }),
          ...answer.citations.flatMap((page) => [line(page.quote), source(page)]),
        ]
      : answer.claims.flatMap(({ statement, citation }) => [line(statement), source(citation)]);
  return {
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: { type: "AdaptiveCard", version: "1.2", lang: locale, rtl: ar, body },
      },
    ],
  };
}

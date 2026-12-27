import type { collaboration } from "./collaboration.ts";
import type { Citation } from "./index.ts";
import { readableText } from "./ranking.ts";

type Session = ReturnType<typeof collaboration>;
type Result<K extends keyof Session> = Awaited<ReturnType<Session[K]>>;

// Return an attachment for the Teams host, never send it from the reader.
// Resolve labels in the current tenant and for this card's audience.
export function collaborationCards(locale: "en" | "ar", labels: ReadonlyMap<string, string>) {
  const ar = locale === "ar";
  const local = (english: string, arabic: string) => (ar ? arabic : english);
  function name(id: string) {
    const value = labels.get(id);
    if (!value?.trim()) throw new Error("Participant label unavailable");
    return readableText(value);
  }
  // Plain TextRuns keep Markdown and links in source text inert.
  function line(text: string, heading = false, link?: string) {
    const run = {
      type: "TextRun",
      text: readableText(text),
      ...(heading ? { weight: "Bolder", size: "Medium" } : {}),
      ...(link ? { color: "Accent", selectAction: { type: "Action.OpenUrl", url: link } } : {}),
    };
    return { type: "RichTextBlock", horizontalAlignment: ar ? "Right" : "Left", inlines: [run] };
  }
  function source(page: Citation) {
    const url = new URL(page.url);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid source link");
    const label = [page.title, local("Page ", "صفحة ") + page.page, page.version];
    if (page.partial) label.push(local("Partial extraction", "استخراج جزئي"));
    return line(label.join(" · "), false, url.href);
  }
  function finding(actor: string, page: Citation & { quote: string }) {
    return [
      line(name(actor), true),
      line(page.quote),
      source(page),
      ...(page.via
        ? [line(local("Referenced by ", "المرجع ") + page.via.recordId), source(page.via.source)]
        : []),
    ];
  }
  function audience(ids: readonly string[]) {
    const names = ids.map(name);
    if (new Set(names).size !== ids.length)
      throw new Error("Participant labels must distinguish all readers");
    return [line(local("Shared with", "المشاركون"), true), line(names.join(local(", ", "، ")))];
  }
  function card(body: ReturnType<typeof line>[], title: string, data: object) {
    return {
      contentType: "application/vnd.microsoft.card.adaptive",
      content: {
        type: "AdaptiveCard",
        version: "1.2",
        lang: locale,
        body,
        actions: [{ type: "Action.Submit", title, data }],
      },
    };
  }
  function invitation(p: Result<"preview">) {
    return card(
      [
        line(local("Review before sharing", "مراجعة قبل المشاركة"), true),
        line(p.objective),
        ...audience(p.audience),
        line(
          local(
            "The group will see this goal. Your private chat stays private.",
            "سيظهر هذا الهدف للمجموعة. تبقى محادثتك الخاصة سرية.",
          ),
        ),
        ...(p.version !== "0"
          ? [
              line(
                local(
                  "Changing the audience clears previously shared findings.",
                  "عند تغيير المشاركين تُزال النتائج التي تمت مشاركتها سابقًا.",
                ),
              ),
            ]
          : []),
      ],
      local("Share assignment", "مشاركة المهمة"),
      { action: "confirm", token: p.token },
    );
  }
  function contribution(p: Result<"previewFinding">) {
    return card(
      [
        line(local("Share this passage?", "هل تريد مشاركة هذا المقتطف؟"), true),
        ...finding(p.actor, p.citation),
        ...audience(p.audience),
        line(
          local(
            "Your question and private reply stay in this chat.",
            "يبقى سؤالك والرد الخاص في هذه المحادثة.",
          ),
        ),
      ],
      local("Share passage", "مشاركة المقتطف"),
      { action: "publish", ...p.assignment, finding: p.id },
    );
  }
  function summary(p: Result<"summary">) {
    const status = {
      active: local("In progress", "قيد التنفيذ"),
      paused: local("Paused", "متوقفة مؤقتًا"),
      cancelled: local("Cancelled", "ملغاة"),
    };
    return card(
      [
        line(p.objective, true),
        line([status[p.status], local("Lead", "مسؤول المهمة"), name(p.lead)].join(" · ")),
        ...audience(p.audience),
        ...p.findings.flatMap((f) => finding(f.actor, f.citation)),
      ],
      local("Refresh", "تحديث"),
      { action: "refresh", id: p.id },
    );
  }
  return { invitation, contribution, summary };
}

// The activity ID and session are supplied by the authenticated host.
// Card data is untrusted. All approvals and current grants are rechecked.
export async function submitCollaboration(session: Session, activity: string, data: unknown) {
  if (!data || typeof data !== "object") throw new Error("Invalid collaboration action");
  const { action, token, id, version, revision, finding } = data as Record<string, unknown>;
  if (action === "confirm" && typeof token === "string") return session.confirm(token);
  if (action === "refresh" && typeof id === "string") return session.summary(id);
  if (
    action === "publish" &&
    typeof id === "string" &&
    typeof revision === "string" &&
    typeof version === "string" &&
    typeof finding === "string"
  )
    return session.change({ id, revision, version }, activity, { kind: "publish", finding });
  throw new Error("Invalid collaboration action");
}

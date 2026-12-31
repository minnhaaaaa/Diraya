import { activityLabels } from "../../company-brain/src/cards.ts";
import { citationUrl, type collaborationCards } from "@diraya/company-brain";
import { chatLines, chatText, type ChatLine, type Locale, type PdfLink, type Reply } from "./replies.ts";

type Cards = ReturnType<typeof collaborationCards>;
type Summary = Parameters<Cards["summary"]>[0];

// Only flatten the read-only result lines that Company Brain renders.
// Sign-in, human input and approval forms must keep their submit actions.
export function resultReply(card: ReturnType<Cards["execution"]> | ReturnType<Cards["evidence"]>, pdfLink?: PdfLink): Reply {
  const { content } = card;
  if ("actions" in content && content.actions.length) return { attachments: [card] };
  const lines: ChatLine[] = [];
  for (const block of content.body) {
    if (!("inlines" in block)) return { attachments: [card] };
    for (const run of block.inlines) {
      const text = chatText(run.text);
      if (run.selectAction) {
        // The full ETag is retained with the evidence, not displayed as a page label.
        const label = text.replace(/ · (?:W\/)?"\{[0-9a-f-]{36}\},\d+"(?= · |$)/i, "");
        lines.push({ label, url: run.selectAction.url });
      } else lines.push(text);
    }
  }
  return chatLines(lines, pdfLink);
}

// Report only work visible to the whole group. Never imply that a participant's
// progress report is an independently verified completion.
export function progressReply(view: Summary, locale: Locale, labels: Map<string, string>, handoff = false, history = false): Reply {
  const ar = locale === "ar";
  const { done, total, blocked } = view.progress;
  const lines: string[] = [];
  if (view.status === "cancelled") lines.push(ar ? "أُلغيت المهمة." : "The assignment was cancelled.");
  if (view.status === "paused") lines.push(ar ? "المهمة متوقفة مؤقتًا." : "The assignment is paused.");
  if (total) {
    const completed = ar ? `أبلغ الفريق عن إنجاز ${done} من ${total}.` : `The team marked ${done} of ${total} as done.`;
    const blockers = blocked
      ? (ar ? `عدد المهام المتعثرة ${blocked}.` : `${blocked} blocked.`)
      : (ar ? "لا توجد عوائق." : "Nothing is blocked.");
    lines.push(completed + " " + blockers);
  } else {
    if (view.status === "active") lines.push(ar ? "قيد التنفيذ." : "In progress.");
    lines.push(ar ? "لا توجد مهام بعد." : "No tasks yet.");
  }
  const state = ar
    ? { working: "قيد التنفيذ", open: "لم تبدأ", blocked: "متعثرة", disputed: "بانتظار قرار", done: "أُبلغ عن إنجازها" }
    : { working: "In progress", open: "Open", blocked: "Blocked", disputed: "Decision needed", done: "Reported done" };
  const lead = labels.get(view.lead);
  if (handoff) lines.push(ar ? "تم تسليم المسؤولية." : "Handed off.");
  if (lead) lines.push((ar ? "المسؤول · " : "Lead · ") + chatText(lead));
  lines.push(chatText(view.objective));
  const visible = view.work.map((item, i) => ({ item, i }));
  // Keep short answers useful even for long assignments.
  visible.sort((a, b) => Number(a.item.state === "done") - Number(b.item.state === "done"));
  for (const { item, i } of visible.slice(0, 5)) {
    const label = item.waiting && item.state === "open" ? (ar ? "قيد الانتظار" : "Waiting") : state[item.state];
    lines.push(`${i + 1}. ${chatText(item.title).slice(0, 400)} · ${label}`);
    if (item.waiting && item.dependsOn) {
      const number = view.work.findIndex(w => w.id === item.dependsOn) + 1;
      if (number) lines.push((ar ? "بانتظار المهمة " : "Waiting for task ") + number);
    }
    if (item.note) lines.push(chatText(item.note).slice(0, 400));
    if (item.decision) lines.push((ar ? "القرار · " : "Decision · ") + chatText(item.decision).slice(0, 400));
  }
  if (total > 5) lines.push(ar ? `و${total - 5} مهام أخرى.` : `${total - 5} more tasks.`);
  if (view.activity.length) {
    lines.push(ar ? "آخر التغييرات" : "Recent changes");
    const events = activityLabels(locale);
    for (const entry of [...view.activity].reverse()) {
      const item = view.work.findIndex(w => w.id === entry.item);
      const who = labels.get(entry.actor);
      lines.push([who && chatText(who), events[entry.action], item >= 0 && "#" + (item + 1)].filter(Boolean).join(" · "));
    }
  }
  if (view.findings.length) lines.push(ar ? `عدد المصادر المشتركة: ${view.findings.length}.` : `Shared sources · ${view.findings.length}`);
  if (history) {
    for (const { actor, citation } of view.findings.slice(-5)) {
      const who = labels.get(actor);
      lines.push([who && chatText(who), chatText(citation.quote).slice(0, 500)].filter(Boolean).join(" · "));
    }
  }
  return chatLines(lines);
}

export function sourcesReply(view: Summary, locale: Locale, pdfLink?: PdfLink): Reply {
  const ar = locale === "ar";
  if (!view.findings.length) return chatLines([ar ? "لا توجد مصادر مشتركة متاحة." : "No shared sources are available."]);
  const lines: ChatLine[] = [];
  // Leave room for the Teams envelope. Never split a source link or quote
  // across messages, or let a long list prevent the whole reply.
  let remaining = 16_000;
  for (const [i, { citation }] of view.findings.entries()) {
    const title = citation.sharedExcerpt ? (ar ? "مقتطف معتمد" : "Approved excerpt") :
      chatText(citation.title) + (ar ? " · صفحة " : " · Page ") + citation.page;
    const label = String(i + 1) + ". " + title;
    const entry: ChatLine[] = [citation.sharedExcerpt ? label : { label, url: citationUrl(citation) }];
    if (citation.partial && !citation.sharedExcerpt)
      entry.push(ar ? "استخراج جزئي" : "Partial extraction");
    entry.push(chatText(citation.quote));
    if (!citation.sharedExcerpt && citation.via)
      entry.push({ label: chatText(citation.via.recordId), url: citationUrl(citation.via.source) });
    const { text } = chatLines(entry, pdfLink);
    remaining -= Buffer.byteLength(text, "utf16le") + 2;
    if (remaining < 0) {
      lines.push(ar ? `للمزيد اسأل عن مصدر برقم، مثل «ماذا يقول المصدر ${i + 1}؟»`
        : `Ask about a specific source for more, for example “What does source ${i + 1} say?”`);
      break;
    }
    lines.push(...entry);
  }
  return chatLines(lines, pdfLink);
}

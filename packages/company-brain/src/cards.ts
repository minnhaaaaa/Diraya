import type { DocumentPreview } from "./documents.ts";
import type { ExecutionResult } from "./execution.ts";
import { needsUpload } from "./mail.ts";
import { safeUrl } from "./microsoft.ts";
import type { Assignment } from "./assignments.ts";
import type { collaboration } from "./collaboration.ts";
import type { WorkChange } from "./progress.ts";
import type { Citation } from "./index.ts";
import type { HumanInput } from "./clarifications.ts";
import type { RunReport } from "./orchestration.ts";
import type { ActiveSpecialist } from "./specialists.ts";
import type { DraftPreview, DraftResult } from "./drafts.ts";
import { needsTranslation, readableText } from "./ranking.ts";

type Session = ReturnType<typeof collaboration>;
type Result<K extends keyof Session> = Awaited<ReturnType<Session[K]>>;

// The original source URL remains the evidence identity. Only direct PDF
// links on rendered cards get a viewer hint. Message links stay unchanged.
export function citationUrl(page: Citation) {
  const url = new URL(page.url);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid source link");
  if (!page.source && /\.pdf$/i.test(url.pathname) && (!url.hash || /^#page=\d+$/i.test(url.hash)) &&
      Number.isSafeInteger(page.page) && page.page > 0) {
    url.hash = "page=" + page.page;
  }
  return url.href;
}

// Return an attachment for the Teams host, never send it from the reader.
// Resolve labels in the current tenant and for this card's audience.
export function activityLabels(locale: "en" | "ar") {
    const local = (en: string, ar: string) => locale === "ar" ? ar : en;
    return {
      add: local("Added work", "إضافة بند"),
      working: local("Updated work", "تحديث العمل"),
      blocked: local("Reported a blocker", "الإبلاغ عن عائق"),
      done: local("Reported done", "أُبلغ عن إنجازها"),
      dispute: local("Requested a decision", "طلب قرار"),
      decide: local("Recorded a decision", "تسجيل قرار"),
      correct: local("Corrected work", "تصحيح بند"),
      redirect: local("Changed goal", "تغيير الهدف"),
      pause: local("Paused", "إيقاف مؤقت"),
      resume: local("Resumed", "استئناف"),
      handoff: local("Handed off", "تسليم المسؤولية"),
      takeover: local("Took over", "تولّي المسؤولية"),
      cancel: local("Cancelled", "إلغاء"),
    };
}

export function collaborationCards(
  locale: "en" | "ar",
  labels: ReadonlyMap<string, string>,
  timeZone = "UTC",
) {
  const ar = locale === "ar";
  const local = (english: string, arabic: string) => (ar ? arabic : english);
  const formatter = (zone: string) =>
    new Intl.DateTimeFormat(ar ? "ar-AE" : "en-GB", {
      timeZone: zone,
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "short",
    });
  // Teams can supply Windows zone names. A bad display preference must
  // never hide a confirmed operation. The fallback includes the UTC label.
  let time: Intl.DateTimeFormat;
  try {
    time = formatter(timeZone === "Arabian Standard Time" ? "Asia/Dubai" : timeZone);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    time = formatter("UTC");
  }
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
    // The renderer aligns relative to the card direction. "Right" in an RTL
    // container would put Arabic at the left edge.
    return { type: "RichTextBlock", inlines: [run] };
  }
  function messageLine(text: string, heading = false) {
    const block = line(text, heading);
    const run = block.inlines[0]!;
    // Isolate whole lines after removing direction controls from untrusted text.
    const first = run.text.match(/\p{Letter}/u)?.[0];
    if (first && /\p{Script=Arabic}/u.test(first) !== ar)
      run.text = (ar ? "\u2066" : "\u2067") + run.text + "\u2069";
    return block;
  }
  function source(page: Citation) {
    if (page.sharedExcerpt) return line(local("Approved mailbox excerpt", "مقتطف معتمد من البريد"));
    const label = page.source
      ? [
          { outlook: "Outlook", teams: "Teams", teamsChannels: "Teams", teamsMeetings: "Teams meetings", gmail: "Gmail", slack: "Slack", github: "GitHub" }[page.source],
          page.title,
          ...(page.attachment ? [local("Page ", "صفحة ") + page.page] : []),
        ]
      : [page.title, local("Page ", "صفحة ") + page.page, page.version];
    if (page.partial) label.push(local("Partial extraction", "استخراج جزئي"));
    return line(label.join(" · "), false, citationUrl(page));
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
  function card(
    body: (ReturnType<typeof line> | { type: string; actions: ReturnType<typeof editor>[] })[],
    title: string,
    data: object,
    extra: ReturnType<typeof editor>[] = [],
  ) {
    return {
      contentType: "application/vnd.microsoft.card.adaptive",
      content: {
        type: "AdaptiveCard",
        version: "1.2",
        lang: locale,
        rtl: ar,
        body,
        actions: [{ type: "Action.Submit", title, data }, ...extra] as const,
      },
    };
  }
  // Render only in the original personal chat after a fresh authorised read.
  // A request is neither a grant to act nor a claim that work has finished.
  function privateBrief(assignment: Assignment) {
    const { interpretation, objective, constraints, completionCheck } = assignment;
    if (!interpretation) return null;
    const headings = {
      question: local("Your question", "سؤالك"),
      research: local("What to investigate", "موضوع البحث"),
      deliverable: local("What to prepare", "المطلوب إعداده"),
      action: local("Requested action", "الإجراء المطلوب"),
      unclear: local("What I understood so far", "ما فهمته حتى الآن"),
    };
    const labels = {
      context: local("Context", "السياق"),
      source: local("Requested source", "المصدر المطلوب"),
      deadline: local("Due", "الموعد المطلوب"),
      audience: local("Intended audience", "الجمهور المقصود"),
      reserved: local("Outside my task", "خارج نطاق مهمتي"),
      constraint: local("Instruction", "تعليمات"),
      answer: local("Clarification", "توضيح"),
    };
    const body = [line(headings[interpretation.intent], true), messageLine(objective)];
    for (const [i, value] of constraints.entries()) {
      const role = interpretation.constraintRoles[i]!;
      if (role !== interpretation.constraintRoles[i - 1]) body.push(line(labels[role], true));
      body.push(messageLine(value));
    }
    if (interpretation.explicitCompletion)
      body.push(
        line(local("How to check the result", "كيفية التحقق من النتيجة"), true),
        messageLine(completionCheck),
      );
    return {
      contentType: "application/vnd.microsoft.card.adaptive",
      content: { type: "AdaptiveCard", version: "1.2", lang: locale, rtl: ar, body },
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
                  "Changing the group, audience or private revision clears shared work and findings.",
                  "يؤدي تغيير المجموعة أو المشاركين أو نسخة المهمة الخاصة إلى إزالة العمل والنتائج المشتركة.",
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
  type View = Result<"summary">;
  const state = {
    open: local("Open", "لم يبدأ"),
    working: local("In progress", "قيد التنفيذ"),
    blocked: local("Blocked", "متعثر"),
    disputed: local("Decision needed", "بانتظار قرار"),
    done: local("Reported done", "أُبلغ عن إنجازه"),
  };
  function editor(view: View, action: string, title: string, body: object[]) {
    const { id, revision, version } = view;
    return {
      type: "Action.ShowCard",
      title,
      card: {
        type: "AdaptiveCard",
        rtl: ar,
        body,
        actions: [
          {
            type: "Action.Submit",
            title: local("Share with group", "مشاركة مع المجموعة"),
            data: { action, id, revision, version },
          },
        ],
      },
    };
  }
  function editors(view: View) {
    if (view.status === "cancelled") return { work: [], goal: [] };
    const active = view.status === "active";
    const choices = view.work.map((w, i) => ({ title: readableText(`${i + 1}. ${w.title}`), value: w.id }));
    const text = (id: string) => ({ type: "Input.Text", id, isMultiline: true, maxLength: 2000 });
    const forms = [];
    if (active)
      forms.push(
        editor(view, "add", local("Add work", "إضافة عمل"), [
          line(local("What needs doing?", "ما العمل المطلوب؟"), true),
          text("task"),
          ...(choices.length
            ? [
                line(local("Wait for another item (optional)", "انتظار بند آخر (اختياري)")),
                { type: "Input.ChoiceSet", id: "dependsOn", choices },
              ]
            : []),
          ...(view.findings.length
            ? [
                line(local("Supporting passage (optional)", "المقتطف الداعم (اختياري)")),
                {
                  type: "Input.ChoiceSet",
                  id: "finding",
                  choices: view.findings.map((f, i) => ({
                    value: f.id,
                    title: readableText(
                      f.citation.sharedExcerpt
                        ? `${i + 1}. ${local("Mailbox excerpt", "مقتطف من البريد")}`
                        : `${i + 1}. ${f.citation.title} · ${local("Page", "صفحة")} ${f.citation.page}`,
                    ),
                  })),
                },
              ]
            : []),
        ]),
      );
    if (choices.length)
      forms.push(
        editor(view, "progress", local("Update work", "تحديث العمل"), [
          line(local("Work item", "بند العمل"), true),
          { type: "Input.ChoiceSet", id: "item", choices },
          line(local("Change", "التغيير"), true),
          {
            type: "Input.ChoiceSet",
            id: "operation",
            choices: [
              ...(active
                ? [
                    { value: "working", title: local("Start or update work", "بدء العمل أو تحديثه") },
                    { value: "blocked", title: local("Report a blocker", "الإبلاغ عن عائق") },
                    { value: "done", title: local("Report as done", "الإبلاغ عن الإنجاز") },
                    {
                      value: "dispute",
                      title: local("Flag conflicting instructions", "الإبلاغ عن تعليمات متعارضة"),
                    },
                  ]
                : []),
              { value: "decide", title: local("Record a decision", "تسجيل قرار") },
              { value: "correct", title: local("Correct and reopen this item", "تصحيح البند وإعادة فتحه") },
            ],
          },
          line(
            local(
              "Add a note, explain the blocker or enter the corrected wording or decision.",
              "أضف ملاحظة، أو اشرح العائق، أو اكتب التصحيح أو القرار.",
            ),
          ),
          text("detail"),
        ]),
      );
    const goal = [
      editor(view, "redirect", local("Change goal", "تغيير الهدف"), [
        line(
          local(
            "This reopens all work in this group. Enter the new goal.",
            "سيُعاد فتح كل العمل في المجموعة. اكتب الهدف الجديد.",
          ),
        ),
        text("goal"),
      ]),
    ];
    return { work: forms.length ? [{ type: "ActionSet", actions: forms }] : [], goal };
  }
  function tracking(p: View) {
    const lines = [];
    const number = (id: string) => p.work.findIndex((w) => w.id === id) + 1;
    const { done, total, blocked } = p.progress;
    if (total)
      lines.push(
        line(
          local(
            `Reported done ${done} of ${total} · Blocked ${blocked}`,
            `أُبلغ عن إنجاز ${done} من ${total} · المتعثر ${blocked}`,
          ),
          true,
        ),
      );
    for (const [i, w] of p.work.entries()) {
      const label = w.waiting && w.state === "open" ? local("Waiting", "قيد الانتظار") : state[w.state];
      lines.push(line(`${i + 1}. ${w.title} · ${label}`, true));
      if (w.waiting && w.dependsOn)
        lines.push(line(local("Waiting for item ", "بانتظار البند ") + number(w.dependsOn)));
      if (w.note) lines.push(line(w.note));
      if (w.decision) lines.push(line(local("Decision · ", "القرار · ") + w.decision));
      if (w.finding) lines.push(source(p.findings.find((f) => f.id === w.finding)!.citation));
    }
    const events = activityLabels(locale);
    if (p.activity.length) lines.push(line(local("Recent changes", "آخر التغييرات"), true));
    for (const event of p.activity) {
      const label = events[event.action] + (event.item ? ` #${number(event.item)}` : "");
      lines.push(line([name(event.actor), label, time.format(event.at)].join(" · ")));
    }
    return lines;
  }
  // Explicit editing requests need the controls, without a copy of shared evidence.
  function edit(view: View) {
    const forms = editors(view);
    return {
      contentType: "application/vnd.microsoft.card.adaptive",
      content: {
        type: "AdaptiveCard", version: "1.2", lang: locale, rtl: ar,
        body: [line(local("What would you like to change?", "ما الذي تريد تغييره؟")), ...forms.work],
        actions: forms.goal,
      },
    };
  }
  function summary(p: Result<"summary">) {
    const forms = editors(p);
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
        ...tracking(p),
        ...p.findings.flatMap((f) => finding(f.actor, f.citation)),
        ...forms.work,
      ],
      local("Refresh", "تحديث"),
      { action: "refresh", id: p.id },
      forms.goal,
    );
  }
  const responsibilities = {
    search: local("Source search", "البحث في المصادر"),
    gmail: local("Gmail search", "البحث في بريد Gmail"),
    slack: local("Slack search", "البحث في Slack"),
    github: local("GitHub search", "البحث في GitHub"),
    outlook: local("Outlook mail search", "البحث في بريد Outlook"),
    teams: local("Teams chat search", "البحث في محادثات Teams"),
    teamsMeetings: local("Teams meeting search", "البحث في اجتماعات Teams"),
    teamsChannels: local("Teams channel search", "البحث في قنوات Teams"),
    procedure: local("Procedure check", "التحقق من الإجراء"),
    review: local("Evidence review", "مراجعة الأدلة"),
  };
  function specialists(workers: readonly ActiveSpecialist[]) {
    if (!workers.length) return null;
    const body = [line(local("Research in progress", "البحث جارٍ"), true)];
    for (const w of workers) {
      body.push(line(`${w.step}. ${responsibilities[w.tool]}`, true), messageLine(w.objective));
      if (w.dependencies.length)
        body.push(
          line(
            local("Using evidence from steps ", "باستخدام أدلة الخطوات ") +
              w.dependencies.join(ar ? "، " : ", "),
          ),
        );
    }
    return {
      contentType: "application/vnd.microsoft.card.adaptive",
      content: { type: "AdaptiveCard", version: "1.2", lang: locale, rtl: ar, body },
    };
  }
  function clarification(input: HumanInput) {
    const heading = input.escalated
      ? local("Decision passed to you", "أُحيل القرار إليك")
      : local("A decision is needed", "يلزم اتخاذ قرار");
    const body = [
      line(heading, true),
      line(local("For ", "إلى ") + name(input.assignee)),
      messageLine(input.focus),
    ];
    if (input.backup) {
      const backup = name(input.backup);
      if (backup === name(input.assignee)) throw new Error("Participant labels must distinguish responders");
      body.push(
        line(local("If unsure, pass this question to ", "عند الحاجة، يمكنك إحالة السؤال إلى ") + backup),
      );
    }
    for (const page of input.citations ?? []) {
      body.push(source(page));
      if (page.via) body.push(source(page.via.source));
    }
    const prompts = {
      clarify: local("Your answer", "إجابتك"),
      conflict: local(
        "The sources disagree. Which should guide this assignment?",
        "تختلف المصادر. أيّها نعتمد لهذه المهمة؟",
      ),
      capability: local(
        "This action is unavailable. How should the work proceed?",
        "هذا الإجراء غير متاح. كيف نتابع العمل؟",
      ),
      missing: local(
        "Which permitted source or narrower scope should we use?",
        "ما المصدر المسموح به أو النطاق الأدق الذي نعتمده؟",
      ),
    };
    return {
      contentType: "application/vnd.microsoft.card.adaptive",
      content: {
        type: "AdaptiveCard",
        version: "1.3",
        lang: locale,
        rtl: ar,
        body: [
          ...body,
          line(
            local(
              "Your reply guides this assignment only. Leave out credentials.",
              "تُستخدم إجابتك لهذه المهمة فقط. لا تُدرج بيانات الدخول.",
            ),
          ),
          {
            type: "Input.Text",
            id: "answer",
            isMultiline: true,
            isRequired: true,
            maxLength: input.maxLength,
            label: prompts[input.reason],
            errorMessage: local("Enter your answer.", "أدخل إجابتك."),
          },
        ],
        actions: [
          {
            type: "Action.Submit",
            title: local("Save answer", "حفظ الإجابة"),
            data: { action: "answer", request: input.id },
          },
          ...(input.backup
            ? [
                {
                  type: "Action.Submit",
                  title: local("Pass to backup", "إحالة إلى البديل"),
                  associatedInputs: "none",
                  data: { action: "escalate", request: input.id },
                },
              ]
            : []),
        ],
      },
    };
  }
  function verifiedLines(step: RunReport["steps"][number]) {
    const body = [];
    for (const claim of step.claims ?? []) body.push(messageLine(claim.statement));
    for (const page of step.citations) {
      if (!step.claims?.length) {
        if (needsTranslation(step.question, page.quote))
          body.push(line(local("Original source excerpt", "مقتطف من المصدر الأصلي"), true));
        body.push(messageLine(page.quote));
      }
      body.push(source(page));
      if (page.via) body.push(source(page.via.source));
    }
    return body;
  }
  function evidenceCard(body: ReturnType<typeof line>[]) {
    return {
      contentType: "application/vnd.microsoft.card.adaptive",
      content: { type: "AdaptiveCard", version: "1.2", lang: locale, rtl: ar, body },
    };
  }
  // This attachment has no submit action. Showing an evidence report can
  // neither spend the organisation's budget nor mark a work item done.
  function evidence(report: RunReport) {
    const labels = {
      pending: local("Pending", "قيد الانتظار"),
      needs_input: local("Waiting for a decision", "بانتظار القرار"),
      verified: local("Evidence verified", "تم التحقق من الدليل"),
      unavailable: local("Capability unavailable", "الإمكانية غير متاحة"),
      conflict: local("Sources disagree. A decision is needed.", "تختلف المصادر. يلزم اتخاذ قرار."),
      insufficient_evidence: local("Insufficient evidence", "الأدلة غير كافية"),
      waiting: local("Waiting for evidence", "بانتظار الدليل"),
      budget: local("Model allowance reached", "تم بلوغ حد استخدام النموذج"),
      interrupted: local(
        "Interrupted. Check access before retrying.",
        "توقف التنفيذ. تحقق من الصلاحية قبل إعادة المحاولة.",
      ),
      evidence_changed: local("Evidence needs a new check", "تحتاج الأدلة إلى مراجعة جديدة"),
    };
    const total = report.steps.length,
      count = report.steps.filter((s) => s.status === "verified").length;
    const body = [
      line(
        total
          ? local(
              `Evidence verified for ${count} of ${total} ${total === 1 ? "question" : "questions"}`,
              `تحققنا من الأدلة (${count} من ${total})`,
            )
          : report.limit === "capabilities"
            ? local(
                "I can’t check the sources for this assignment yet.",
                "لا أستطيع التحقق من مصادر هذه المهمة حاليًا.",
              )
            : local(
                "Updated instructions are waiting for a new plan",
                "التعليمات المحدّثة بانتظار خطة جديدة",
              ),
        true,
      ),
    ];
    const completion = report.completion;
    if (completion?.status === "blocked") {
      const reasons = {
        steps: local(
          "The objective is still open. Some questions lack verified evidence.",
          "لا يزال الهدف قيد المراجعة. بعض الأسئلة تفتقر إلى أدلة موثّقة.",
        ),
        budget: local(
          "The model allowance ran out before the objective check.",
          "نفد حد استخدام النموذج قبل التحقق من الهدف.",
        ),
        unavailable: local("The objective check is unavailable.", "تعذّر التحقق من الهدف."),
      };
      body.push(line(reasons[completion.reason], true));
    } else if (completion) {
      const outcomes = {
        verified: local("Research objective verified", "تم التحقق من هدف البحث"),
        incomplete: local("Part of the request is still open", "لم يُستوفَ الطلب بالكامل"),
        destination_required: local(
          "Confirmation from the destination is still required.",
          "لا يزال تأكيد النتيجة من النظام المستهدف مطلوبًا.",
        ),
      };
      body.push(line(outcomes[completion.status], true));
      const labels = {
        objective: local("Missing evidence", "الدليل المطلوب"),
        constraint: local("Unverified constraint", "شرط لم يتم التحقق منه"),
        completion_check: local("Unmet completion check", "معيار إتمام لم يتحقق"),
      };
      for (const check of completion.checks)
        if (check.gap) {
          body.push(
            line(
              check.verdict === "destination_required"
                ? local("Awaiting confirmation", "بانتظار التأكيد")
                : labels[check.kind],
              true,
            ),
            messageLine(check.gap),
          );
        }
    }
    if (total && report.planRevision > 1) {
      const retained = report.steps.filter((s) => s.reused).length;
      const reason =
        report.change === "evidence"
          ? local("Evidence changed", "تغيّرت الأدلة")
          : report.change === "help"
            ? local("Additional evidence requested", "طُلبت أدلة إضافية")
            : local("Instructions changed", "تغيّرت التعليمات");
      body.push(
        line(local(`Plan ${report.planRevision} · ${reason}`, `الخطة ${report.planRevision} · ${reason}`)),
      );
      if (retained)
        body.push(
          line(
            local(
              `Reused ${retained} verified ${retained === 1 ? "step" : "steps"}`,
              retained === 1
                ? "احتفظنا بخطوة واحدة بعد التحقق منها"
                : `احتفظنا بـ ${retained} من الخطوات السابقة بعد التحقق منها`,
            ),
          ),
        );
    }
    if (report.limit)
      body.push(
        line(
          report.limit === "capabilities"
            ? local(
                "Check access or ask an authorised colleague for help.",
                "تحقق من صلاحيات الوصول أو اطلب المساعدة من زميل مخوّل.",
              )
            : report.limit === "budget"
              ? labels.budget
              : local("Replanning limit reached", "تم بلوغ حد إعادة التخطيط"),
        ),
      );
    for (const [i, step] of report.steps.entries()) {
      if (step.specialist && step.tool !== "unavailable" && step.tool !== "clarify")
        body.push(line(`${i + 1}. ${responsibilities[step.tool]}`, true), messageLine(step.question));
      else body.push(messageLine(`${i + 1}. ${step.question}`, true));
      const exhausted =
        step.status === "budget" && step.specialist && step.specialist.calls >= step.specialist.maxModelCalls;
      body.push(
        line(
          exhausted
            ? local("Specialist allowance reached", "بلغ المختص حد الاستخدام المسموح")
            : labels[step.status],
        ),
      );
      if (step.help === "reused") body.push(line(local("Used an existing lookup.", "استُخدم بحث سابق.")));
      if (step.status === "insufficient_evidence" && step.help === "limit")
        body.push(
          line(local("The current limits prevent another lookup.", "لا تسمح الحدود الحالية ببحث إضافي.")),
        );
      if (step.status === "insufficient_evidence" && step.help === "declined")
        body.push(line(local("No additional lookup was approved.", "لم يُعتمد بحث إضافي.")));
      if (step.status !== "verified") continue;
      body.push(...verifiedLines(step));
    }
    return evidenceCard(body);
  }
  function draft(preview: DraftPreview) {
    const { operation, content, mailbox, expiresAt } = preview;
    const sending = preview.action === "outlook_send";
    const { original, selected, files = [] } = preview.details ?? {};
    const mode = selected?.thread?.kind;
    const button =
      mode === "replyAll"
        ? local("Reply all", "الرد على الجميع")
        : mode === "reply"
          ? local("Send reply", "إرسال الرد")
          : mode === "forward"
            ? local("Forward email", "إعادة التوجيه")
            : local("Send email", "إرسال البريد الإلكتروني");
    const actions = [
      {
        type: "Action.Submit",
        title: sending ? button : local("Approve draft", "اعتماد المسودة"),
        data: { action: sending ? "approveSend" : "approveDraft", operation },
      },
      {
        type: "Action.Submit",
        title: local("Reject", "رفض"),
        data: { action: sending ? "rejectSend" : "rejectDraft", operation },
      },
    ];
    const body = [
      line(
        sending
          ? mode === "replyAll"
            ? local("Review reply to all", "مراجعة الرد على الجميع")
            : mode === "reply"
              ? local("Review reply", "مراجعة الرد")
              : mode === "forward"
                ? local("Review forward", "مراجعة إعادة التوجيه")
                : local("Review email before sending", "مراجعة الرسالة قبل الإرسال")
          : local("Review Outlook draft", "مراجعة مسودة Outlook"),
        true,
      ),
      line(
        sending
          ? preview.details && needsUpload(preview.details)
            ? local(
                "Approval creates an Outlook draft, uploads the listed files, then sends the checked message to everyone below.",
                "بعد الموافقة، تُنشأ مسودة في Outlook وتُرفع الملفات المُدرجة، ثم تُرسل الرسالة بعد التحقق منها إلى جميع المستلمين أدناه.",
              )
            : local(
                "Selecting “" + button + "” sends this message immediately to all listed recipients.",
                "عند اختيار الإرسال، ستُرسل هذه الرسالة فورًا إلى جميع المستلمين أدناه.",
              )
          : local(
              "Approval saves a draft only. Nothing will be sent.",
              "الموافقة تحفظ المسودة فقط. لن تُرسل الرسالة.",
            ),
      ),
      ...(original
        ? [
            line(
              mode === "reply" || mode === "replyAll"
                ? local("Replying to", "الرد على")
                : local("Forwarding", "الرسالة الأصلية"),
              true,
            ),
            messageLine(original.subject),
            messageLine(original.from),
            messageLine(time.format(new Date(original.sentAt))),
            ...((mode === "reply" || mode === "replyAll") &&
            !content.to.some((address) => address.toLowerCase() === original.from.toLowerCase())
              ? [
                  line(
                    local(
                      "The Reply-To address differs from the sender. Check the recipients below.",
                      "يختلف عنوان الرد عن عنوان المرسل. تحقّق من المستلمين أدناه.",
                    ),
                    true,
                  ),
                ]
              : []),
            ...(mode === "forward" && original.hasFiles
              ? [
                  line(
                    local("Only files listed below will be forwarded.", "ستُرسل فقط الملفات المدرجة أدناه."),
                  ),
                ]
              : []),
          ]
        : []),
      line(sending ? local("From", "من") : local("Mailbox", "صندوق البريد"), true),
      messageLine(mailbox),
      line(local("To", "إلى"), true),
      ...content.to.map((address) => messageLine(address)),
      ...(content.cc?.length
        ? [line(local("CC", "نسخة"), true), ...content.cc.map((address) => messageLine(address))]
        : []),
      ...(content.bcc?.length
        ? [
            line(local("BCC · Hidden from other recipients", "نسخة مخفية عن بقية المستلمين"), true),
            ...content.bcc.map((address) => messageLine(address)),
          ]
        : []),
      ...(files.length || original
        ? [
            line(local("Attachments", "المرفقات") + " (" + files.length + ")", true),
            ...files.flatMap((file, i) => [
              messageLine(file.name),
              messageLine(
                (selected?.attachments?.[i]?.source === "sharepoint" ? "SharePoint" : "Outlook") +
                  " · " +
                  file.contentType +
                  " · " +
                  file.size.toLocaleString(ar ? "ar-AE" : "en-GB") +
                  local(" bytes", " بايت"),
              ),
            ]),
          ]
        : []),
      line(local("Subject", "الموضوع"), true),
      messageLine(content.subject),
      line(local("Message", "الرسالة"), true),
      ...content.body.split("\n").map((part) => messageLine(part || "\u00a0")),
      line(local("Approval expires ", "تنتهي صلاحية الموافقة في ") + time.format(expiresAt)),
    ];
    return {
      contentType: "application/vnd.microsoft.card.adaptive",
      content: {
        type: "AdaptiveCard",
        version: "1.2",
        lang: locale,
        rtl: ar,
        body,
        actions,
      },
    };
  }
  function draftResult(result: DraftResult) {
    const sending = result.action === "outlook_send";
    const messages = sending
      ? {
          verified: local(
            "Outlook confirmed this email in Sent Items. Delivery to recipients is unconfirmed.",
            "تم التحقق من الرسالة في العناصر المرسلة في Outlook. لم يتأكّد وصولها إلى المستلمين.",
          ),
          uncertain:
            "uploadPending" in result
              ? local(
                  "Upload unconfirmed. Check Outlook Drafts before starting again.",
                  "لم يتأكّد رفع الملفات. راجع المسودات في Outlook قبل البدء من جديد.",
                )
              : local(
                  "Sending is unconfirmed. Check Sent Items before sending again.",
                  "لم يتأكّد الإرسال. تحقّق من العناصر المرسلة قبل إعادة الإرسال.",
                ),
          stale: local(
            "The email is in Sent Items. Review the updated assignment.",
            "الرسالة في العناصر المرسلة. راجع المهمة المحدّثة.",
          ),
          changed: local(
            "The Sent Items copy differs from your approval. Review it in Outlook.",
            "تختلف نسخة الرسالة في العناصر المرسلة عمّا وافقت عليه. راجعها في Outlook.",
          ),
        }
      : {
          verified: local(
            "Draft verified in Outlook. Nothing was sent.",
            "تم التحقق من المسودة في Outlook. لم تُرسل الرسالة.",
          ),
          uncertain: local(
            "The draft is unconfirmed. Check Outlook before proceeding.",
            "لم يتم تأكيد حفظ المسودة. تحقّق من Outlook قبل المتابعة.",
          ),
          stale: local(
            "The original draft was found. Review the updated assignment.",
            "عثرنا على المسودة الأصلية. راجع المهمة المحدّثة.",
          ),
          changed: local(
            "The saved message differs from the approval. Review it in Outlook.",
            "تختلف الرسالة المحفوظة عن المسودة المعتمدة. راجعها في Outlook.",
          ),
        };
    return {
      contentType: "application/vnd.microsoft.card.adaptive",
      content: {
        type: "AdaptiveCard",
        version: "1.2",
        lang: locale,
        rtl: ar,
        body: [
          line(messages[result.state], true),
          ...(result.state === "verified" && result.artifacts.webLink
            ? [
                line(
                  local("Open in Outlook", "فتح في Outlook"),
                  false,
                  safeUrl(result.artifacts.webLink, "outlook"),
                ),
              ]
            : []),
          ...(!sending && result.state === "verified" && result.completion
            ? [
                line(
                  local(
                    "The approved draft meets the requested outcome.",
                    "تفي المسودة المعتمدة بالنتيجة المطلوبة.",
                  ),
                ),
              ]
            : []),
        ],
      },
    };
  }
  function document(preview: DocumentPreview) {
    const { operation, content, destination, expiresAt } = preview;
    const { drive, folder, name, replace } = destination;
    const body = [
      line(
        replace
          ? local("Replace this Word document?", "هل تريد استبدال مستند Word هذا؟")
          : local("Create a Word document in SharePoint?", "هل تريد إنشاء مستند Word في SharePoint؟"),
        true,
      ),
      messageLine([drive, folder, name].join(" / ")),
      ...(replace
        ? [
            line(local("This replaces the entire file.", "سيحل هذا المستند محل الملف بالكامل."), true),
            messageLine(replace.id + " · " + replace.version),
          ]
        : []),
      messageLine(content.title, true),
      ...content.paragraphs.flatMap((p) => [
        messageLine(p.text),
        messageLine(p.source + " · “" + p.quote + "”"),
      ]),
      line(local("Approval expires ", "تنتهي صلاحية الموافقة في ") + time.format(expiresAt)),
    ];
    const actions = [
      {
        type: "Action.Submit",
        title: replace ? local("Replace file", "استبدال الملف") : local("Create file", "إنشاء الملف"),
        data: { action: "approveDocument", operation },
      },
      { type: "Action.Submit", title: local("Reject", "رفض"), data: { action: "rejectDocument", operation } },
    ];
    return {
      contentType: "application/vnd.microsoft.card.adaptive",
      content: { type: "AdaptiveCard", version: "1.2", lang: locale, rtl: ar, body, actions },
    };
  }

  // Only the next operation can be submitted. Control payloads carry no
  // destination, text, mailbox identifiers or earlier approvals.
  function execution(state: ExecutionResult) {
    const links = state.documents.map((d) => {
      const url = new URL(d.url);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid document link");
      return line(local("Verified in SharePoint · ", "تم التحقق في SharePoint · ") + d.name, false, url.href);
    });
    function view() {
      if (state.status === "needs_input") return clarification(state.input);
      if (state.status === "approval")
        return state.action === "document" ? document(state.preview) : draft(state.preview);
      if (state.mail) return draftResult(state.mail);
      if (state.report) {
        const failure = state.report.lookupFailure;
        if (state.status === "blocked" && failure) {
          if (failure.reason === "unverified") return evidenceCard([line(local(
            "I couldn’t verify the full answer from the available evidence. Can you give me a little more context?",
            "لم أتمكن من التحقق من الإجابة كاملةً من المصادر المتاحة. هل يمكنك توضيح سؤالك أكثر؟",
          ))]);
          const responses = failure.source === "mail" ? {
            denied: local("I couldn’t access that mailbox. Check your connected sources.", "تعذّر الوصول إلى البريد. تحقّق من مصادرك المتصلة."),
            empty: local("I couldn’t find a matching email. Can you share the subject or sender?", "لم أجد رسالة مطابقة. ما الموضوع أو اسم المرسل؟"),
            unavailable: local("I couldn’t check your email. Please try again later.", "تعذّر التحقق من بريدك. حاول لاحقًا."),
          } : failure.source === "attendance" ? {
            denied: local(
              "Microsoft didn’t let me check attendance. Ask the organizer for the Teams attendance report.",
              "لم تسمح Microsoft لحسابك بالاطّلاع على الحضور. اطلب تقرير الحضور من منظّم الاجتماع.",
            ),
            empty: local(
              "I couldn’t match a complete attendance report to this meeting. Ask the organizer for a copy.",
              "لم أتمكن من ربط الاجتماع بتقرير حضور مكتمل. اطلب التقرير من منظّم الاجتماع.",
            ),
            unavailable: local("I couldn’t check attendance. Please try again later.", "تعذّر التحقق من الحضور. حاول لاحقًا."),
          } : failure.source === "calendar" ? {
            denied: local("Microsoft denied access to your calendar.", "لم تسمح Microsoft بقراءة تقويمك."),
            empty: local(
              "I couldn’t find a matching Teams meeting in that time range. Can you give me the meeting name or date?",
              "لم أجد اجتماع Teams مطابقًا في تلك الفترة. ما اسم الاجتماع أو تاريخه؟",
            ),
            unavailable: local("I couldn’t check your calendar. Please try again later.", "تعذّر التحقق من تقويمك. حاول لاحقًا."),
          } : {
            denied: local(
              "Microsoft denied this Teams chat request. Can you include the exact chat or meeting title, or the person’s full name? If you already did, ask your admin to check your access.",
              "لم تسمح Microsoft بهذا الطلب لمحادثات Teams. ما عنوان المحادثة أو الاجتماع بالضبط، أو الاسم الكامل للشخص؟ إذا ذكرته بالفعل، اطلب من المسؤول مراجعة صلاحياتك.",
            ),
            empty: local(
              "I couldn’t verify a matching Teams message. Can you include the exact chat or meeting title, or the person’s full name?",
              "لم أجد رسالة مطابقة في Teams يمكنني التحقق منها. ما عنوان المحادثة أو الاجتماع بالضبط، أو الاسم الكامل للشخص؟",
            ),
            unavailable: local("I couldn’t check Teams chats. Please try again later.", "تعذّر التحقق من محادثات Teams. حاول لاحقًا."),
          };
          return evidenceCard([line(responses[failure.reason])]);
        }
        // For one completed question, lead with the answer and its current
        // sources. Keep the full report for gaps, replans and multi-step work.
        const { steps, planRevision, completion } = state.report;
        const step = steps[0];
        if (
          state.status === "verified" &&
          completion?.status === "verified" &&
          planRevision === 1 &&
          steps.length === 1 &&
          step?.status === "verified" &&
          step.citations.length
        )
          return evidenceCard(verifiedLines(step));
        return evidence(state.report);
      }
      const labels = {
        verified: local("Documents verified in SharePoint", "تم التحقق من المستندات في SharePoint"),
        blocked: local(
          "Assignment paused. Check access and the current instructions.",
          "توقف تنفيذ المهمة. راجع الصلاحيات والتعليمات الحالية.",
        ),
        rejected: local(
          "Action declined. No further actions will run.",
          "تم رفض الإجراء. لن تُنفّذ إجراءات أخرى.",
        ),
        uncertain: local(
          "The result is unconfirmed. Check the destination before proceeding.",
          "لم يتم تأكيد النتيجة. تحقّق من الوجهة قبل المتابعة.",
        ),
        changed: local(
          "A document or its instructions changed. Review the assignment.",
          "تغير المستند أو التعليمات. راجع المهمة.",
        ),
      };
      return {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          type: "AdaptiveCard",
          version: "1.2",
          lang: locale,
          rtl: ar,
          body: [line(labels[state.status], true)],
        },
      };
    }
    const base = view();
    return { ...base, content: { ...base.content, body: [...base.content.body, ...links] } };
  }
  return {
    document,
    execution,
    privateBrief,
    invitation,
    contribution,
    edit,
    summary,
    specialists,
    evidence,
    clarification,
    draft,
    draftResult,
  };
}

// The activity ID and session are supplied by the authenticated host.
// Card data is untrusted. All approvals and current grants are rechecked.
export async function submitCollaboration(session: Session, activity: string, data: unknown) {
  if (!data || typeof data !== "object") throw new Error("Invalid collaboration action");
  const { action, token, id, version, revision, finding, dependsOn, task, goal, operation, detail, item } =
    data as Record<string, unknown>;
  if (action === "confirm" && typeof token === "string") return session.confirm(token);
  if (action === "refresh" && typeof id === "string") return session.summary(id);
  if (typeof id !== "string" || typeof revision !== "string" || typeof version !== "string")
    throw new Error("Invalid collaboration action");
  const ref = { id, revision, version };
  if (action === "publish" && typeof finding === "string")
    return session.change(ref, activity, { kind: "publish", finding });
  // Return the newly authorised view so the host can replace this group card
  // immediately. A private approval still returns only a reference.
  async function apply(edit: WorkChange) {
    const saved = await session.change(ref, activity, edit);
    return session.summary(saved.id);
  }
  if (action === "redirect" && typeof goal === "string") return apply({ kind: "redirect", text: goal });
  if (
    action === "add" &&
    typeof task === "string" &&
    (dependsOn === undefined || typeof dependsOn === "string") &&
    (finding === undefined || typeof finding === "string")
  )
    return apply({
      kind: "add",
      text: task,
      dependsOn: dependsOn || undefined,
      finding: finding || undefined,
    });
  if (
    action === "progress" &&
    typeof item === "string" &&
    (detail === undefined || typeof detail === "string")
  ) {
    if (operation === "working" || operation === "blocked" || operation === "done")
      return apply({
        kind: "update",
        item,
        state: operation,
        text: detail || undefined,
      });
    if ((operation === "dispute" || operation === "decide" || operation === "correct") && detail)
      return apply({ kind: operation, item, text: detail });
  }
  throw new Error("Invalid collaboration action");
}

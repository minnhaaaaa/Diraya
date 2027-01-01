import { changePilot } from "./call-pilot.ts";
import { activityLabels } from "../../company-brain/src/cards.ts";
import { progressReply, resultReply, sourcesReply } from "./chat.ts";
import { groupDiscovery } from "./group-discovery.ts";
import { mailChoice } from "./mail-choice.ts";
import { collaborationCards, type Deployment, type SharedRef } from "@diraya/company-brain";
import type { Session, Settings } from "./deployment.ts";
import type { deliveries } from "./deliveries.ts";
import { answerReply, chatLines, chatText, notice, type Locale, type Reply } from "./replies.ts";
import { personalPrompt, personalSettingsRequest, savePersonal, welcome } from "./personal-settings.ts";
import { personalChoices, personalGrant } from "./personal.ts";

type Card = Extract<Reply, { attachments: unknown }>["attachments"][number];
type Reference = { id: string; revision: string; version?: string };
function requireAccess(ok: unknown): asserts ok {
  if (!ok) throw new Error("Assignment unavailable");
}
function itemIndex(key: string | undefined) {
  const digits = key?.replace(/[٠-٩۰-۹]/gu, digit => String(digit.charCodeAt(0) % 16));
  return digits && /^[1-9][0-9]*$/.test(digits) ? Number(digits) - 1 : -1;
}
function button(card: Card, title: string, data: object): Card {
  const content = card.content as { actions?: object[] };
  return {
    ...card,
    content: { ...content, actions: [...(content.actions ?? []), { type: "Action.Submit", title, data }] },
  };
}
export function withWatch(reply: Reply, locale: Locale, ref: Reference, planRevision: number, item?: string): Reply {
  const card = "attachments" in reply ? reply.attachments[0]! : {
    contentType: "application/vnd.microsoft.card.adaptive",
    content: { type: "AdaptiveCard", version: "1.2", lang: locale, rtl: locale === "ar", body: [] },
  };
  return { ...reply, attachments: [button(card, locale === "ar" ? "متابعة التغييرات" : "Watch changes", {
    action: "watch", ...ref, planRevision, ...(item ? { item } : {}),
  })] };
}

export function interactions<Admin>(
  settings: Settings,
  sessions: WeakSet<Session>,
  deliver: ReturnType<typeof deliveries>,
): NonNullable<Deployment<Session, Admin>["interact"]> {
  const { tenant, db, policy, accounts } = settings;
  const discovery = groupDiscovery(settings);

  return async ({ session, event }, service) => {
    const { to, locale, timeZone } = session;
    const { actor, conversation } = to;
    const current = async () =>
      sessions.has(session) &&
      to.tenant === tenant &&
      !!accounts.employee(actor) &&
      (await settings.eligible(tenant, actor));
    // Ordinary private questions go straight to intake. Their authenticated
    // session still passes the live intake, source and delivery checks.
    if (event.type === "message" && session.privateQuestion && !to.group && !session.purpose &&
        !session.intent && !session.greeting && !session.offerPersonal &&
        !event.text.trimStart().startsWith("/") && !personalSettingsRequest(event.text)) {
      return sessions.has(session) && to.tenant === tenant && accounts.employee(actor) ? null : 403;
    }
    if (!(await current())) return 403;
    const local = (en: string, ar: string) => (locale === "ar" ? ar : en);
    const data =
      event.type === "submit" && event.data && typeof event.data === "object"
        ? (event.data as Record<string, unknown>)
        : {};
    const action = typeof data.action === "string" ? data.action : "";
    const preview = !to.group && !session.purpose && action === "open-share";
    const text = event.type === "message" ? session.intent ?? event.text : preview ? "/share" : "";
    const [command, argument] = text.split(/\s+/);
    const key = preview && typeof data.choice === "string" ? data.choice : argument;
    const cmd = command?.toLowerCase();
    const content = text.replace(/^\S+\s+\S+\s*/, "").trim();
    let receipt: string | null = null;
    const send = async (reply: Reply, outcome: "answer" | "progress" | "other" = "other") => {
      requireAccess(await current());
      if (!to.group && (cmd === "/mail" || action === "open-mail") && "attachments" in reply) {
        const expected = session.personalSelections?.outlook;
        const grant = expected && await personalGrant(settings, actor, "outlook", expected);
        requireAccess(grant && (action !== "open-mail" || grant.mailActions) &&
          (await personalChoices(db, tenant, actor)).revision === session.personalRevision);
      }
      receipt = await deliver(to, "reply", reply, outcome);
      return receipt ? (200 as const) : (503 as const);
    };
    const note = (en: string, ar: string) => send({ text: local(en, ar), textFormat: "plain" });
    const card = (value: Card) => send({ attachments: [value] });
    const live = " AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())";
    async function latest() {
      const {
        rows: [row],
      } = await db.query<{ id: string; revision: string; start_activity: string }>(
        "SELECT a.id,a.revision::text,a.start_activity FROM assignments a JOIN assignment_revisions r ON " +
          "a.tenant=r.tenant AND a.id=r.assignment AND a.revision=r.revision WHERE a.tenant=$1 AND a.owner_id=$2 " +
          "AND a.conversation=$3 AND NOT r.source_withdrawn" +
          live +
          " ORDER BY a.created_at DESC,a.id LIMIT 1",
        [tenant, actor, conversation],
      );
      requireAccess(row);
      return row;
    }
    function briefControls(ref: {id:string;revision:string} | null) {
      const body: object[] = [];
      const channels = (["outlook","teams"] as const).filter(c => session.personalSelections?.[c]);
      if (session.personalSelections?.github && service.briefing && ref && channels.length) {
        body.push({type:"Input.Text",id:"repositoryLink",label:local(
          "GitHub issue or pull request for your latest question", "رابط مشكلة أو طلب دمج في GitHub لسؤالك الأخير")});
        for (const source of channels) body.push({type:"Input.Toggle",id:"brief-"+source,
          title:source==="outlook" ? "Outlook" : "Teams", value:"false"});
        body.push({type:"ActionSet",actions:[{type:"Action.Submit",
          title:local("Check privately","تحقق بشكل خاص"),
          data:{action:"private-brief",id:ref.id,revision:ref.revision}}]});
      }
      return body;
    }
    async function findShared(destination: string) {
      const {
        rows: [row],
      } = await db.query<SharedRef>(
        "SELECT a.id,a.revision::text,g.version::text FROM assignment_groups g JOIN assignments a ON " +
          "g.tenant=a.tenant AND g.assignment=a.id AND g.revision=a.revision WHERE a.tenant=$1 AND $2=ANY(g.audience) " +
          "AND g.destination=$3" +
          live +
          " ORDER BY g.updated_at DESC,a.id LIMIT 1",
        [tenant, actor, destination],
      );
      return row;
    }
    async function shared(destination: string) {
      const ref = await findShared(destination);
      requireAccess(ref);
      return ref;
    }
    try {
      if (preview) {
        requireAccess(policy?.autoGroups || policy?.groups?.length);
        if (data.choice !== undefined)
          requireAccess(key && (discovery.resolve(actor, key) || policy?.groups?.some(g => g.key === key)));
      }
      const preferences = !session.purpose && (personalSettingsRequest(text) || action === "open-personal");
      const saving = action === "save-personal" || action === "disable-personal";
      if (to.group && (preferences || saving)) return note(
        "Open your private chat with Diraya to manage your sources.",
        "افتح محادثتك الخاصة مع دراية لإدارة مصادرك.",
      );
      if (action==="start-alerts" || action==="stop-alerts") {
        requireAccess(!to.group && !session.purpose);
        const start=action==="start-alerts";
        if (!await changePilot(settings,to,locale,data.prompt,start))
          return note("Check Outlook and reopen Connect sources. Each trial starts once.",
            "تحقق من Outlook وافتح ربط المصادر مجددًا. تبدأ كل تجربة مرة واحدة.");
        return start ? note("Alerts on. Reopen Connect sources to stop.", "التنبيهات مفعلة. افتح ربط المصادر لإيقافها.")
          : note("Alerts stopped.", "تم إيقاف التنبيهات.");
      }
      if (saving) return send(await savePersonal(settings, to, data, locale));
      if (action === "private-brief") {
        requireAccess(!to.group && !session.purpose && session.personalSelections?.github && service.briefing &&
          typeof data.repositoryLink === "string");
        const ref = await latest();
        requireAccess(ref.id === data.id && ref.revision === data.revision);
        const channels = (["outlook","teams"] as const).filter(c => data["brief-"+c] === "true");
        requireAccess(channels.length && channels.every(c=>session.personalSelections?.[c]));
        const {target,findings} = await service.briefing(session, {id:ref.id,revision:ref.revision},
          data.repositoryLink.trim(),channels);
        requireAccess(target.tenant===tenant && target.actor===actor && target.conversation===conversation &&
          target.activity===to.id && (await personalChoices(db,tenant,actor)).revision===session.personalRevision);
        return send(chatLines(findings.flatMap(f=>[f.statement,{label:f.source,url:f.url}])),"answer");
      }
      if (action === "open-mail" || action === "choose-mail") {
        requireAccess(!to.group);
        const next = await mailChoice(settings, session, data);
        return "opening" in next ? next : send(next);
      }
      if (!to.group && event.type === "message" && session.offerPersonal) {
        const intro = await welcome(settings, to, locale);
        // Keep the ordinary answer slot free for the original question.
        if (intro && await current())
          await deliver(to, "notice", intro).catch(error => settings.report?.("delivery_failed", error));
      }
      if (preferences) {
        const prompt = await personalPrompt(settings, to, locale);
        requireAccess(prompt);
        if (session.personalSelections?.github && "attachments" in prompt) {
          const controls = briefControls(await latest().catch(()=>null));
          const content = prompt.attachments[0]?.content as {body?:object[]};
          if (controls.length && Array.isArray(content?.body)) content.body.push(...controls);
        }
        return send(prompt);
      }
      if (session.greeting) return send(notice("no_assignment", locale));
      if (session.purpose && !to.group) return null;
      const consent = settings.watches?.role === "application" ? settings.watches : undefined;
      if (!to.group && cmd === "/disconnect-watch") {
        requireAccess(consent && await consent.disconnect(actor));
        return note("Diraya removed your offline access. Use /connect-watch to authorise it again.",
          "أزالت دراية إذن الوصول في غيابك. استخدم ‎/connect-watch لمنحه مجددًا.");
      }
      if ((!to.group && cmd === "/connect-watch") ||
          (action === "watch" && consent && !await consent.connected(actor))) {
        if (to.group) return note("Open your private chat with Diraya and send /connect-watch first.",
          "افتح محادثتك الخاصة مع دراية وأرسل ‎/connect-watch أولًا.");
        const url = await consent?.link(actor, locale);
        requireAccess(url);
        return card({ contentType: "application/vnd.microsoft.card.adaptive", content: {
          type: "AdaptiveCard", version: "1.2",
          body: [{ type: "TextBlock", wrap: true, text: local(
            "Allow Diraya to recheck files for watched assignments while you’re away. Group work also requires checking chat membership. Return here and choose Watch changes after signing in. Use /disconnect-watch to withdraw access.",
            "اسمح لدراية بمراجعة ملفات المهام التي تتابعها في غيابك. يتطلب العمل الجماعي التحقق من عضوية المحادثة أيضًا. بعد تسجيل الدخول، اختر متابعة التغييرات. استخدم ‎/disconnect-watch لإلغاء الإذن.") }],
          actions: [{ type: "Action.OpenUrl", title: local("Review Microsoft permissions", "مراجعة أذونات Microsoft"), url }],
        } });
      }
      if (action === "watch") {
        const { id, revision, version, planRevision } = data;
        requireAccess(
          typeof id === "string" &&
            typeof revision === "string" &&
            typeof planRevision === "number" &&
            (to.group ? typeof version === "string" : version === undefined),
        );
        const reference = { id, revision, ...(typeof version === "string" ? { version } : {}) };
        // watch() reopens the saved run, checks its owner, audience, citations
        // and plan revision and rejects private message evidence.
        const jobs = await service.watches(session);
        requireAccess(data.item === undefined || (to.group && typeof data.item === "string"));
        const watch = await jobs.watch({ reference, planRevision }, data.item);
        return card(
          button(
            {
              contentType: "application/vnd.microsoft.card.adaptive",
              content: {
                type: "AdaptiveCard",
                version: "1.2",
                body: [
                  {
                    type: "TextBlock",
                    wrap: true,
                    text: local(
                      "Watching this assignment for changes.",
                      "تتم الآن متابعة تغييرات هذه المهمة.",
                    ),
                  },
                ],
              },
            },
            local("Stop watching", "إيقاف المتابعة"),
            { action: "unwatch", watch },
          ),
        );
      }
      if (action === "unwatch" || cmd === "/stop") {
        const watch = action === "unwatch" ? data.watch : null;
        requireAccess(watch === null ? cmd === "/stop" : typeof watch === "string");
        const { rows } = await db.query<{ id: string }>(
          "SELECT id FROM assignment_watches WHERE tenant=$1 AND actor=$2 AND conversation=$3 AND " +
            "(group_version>0)=$4 AND ($5::text IS NULL OR id::text=$5)",
          [tenant, actor, conversation, !!to.group, watch],
        );
        const jobs = await service.watches(session);
        for (const row of rows) await jobs.stop(row.id);
        return note(
          "Stopped your selected watches in this chat.",
          "تم إيقاف المتابعة المحددة في هذه المحادثة.",
        );
      }
      if (!to.group && cmd === "/resume") return { type: "resume", opening: (await latest()).start_activity };
      if (!to.group && cmd === "/do" && !session.purpose)
        return note(
          "Choose an approved action and include the assignment.",
          "اختر إجراءً معتمداً وأضف المهمة.",
        );
      if (
        !to.group &&
        !["/share", "/contribute", "/mail"].includes(cmd ?? "") &&
        !["confirm", "publish", "invite-one", "review-mail", "review-earlier", "shared-history"].includes(action)
      )
        return null;
      if (session.intent === "clarify")
        return note(
          "Which item do you mean? Say “update work” to choose a task, or ask about one source, like “what does the first source say?” Nothing has been changed.",
          "أي بند تقصد؟ قل «تحديث العمل» لاختيار مهمة، أو اسأل عن مصدر واحد مثل «شو يقول المصدر الأول؟». لم أغيّر شيئًا.",
        );
      const connection = await service.collaboration(session);
      const group = connection.session;
      // Only a signed group activity can introduce an unnamed destination.
      // The employee still approves the precise goal and live roster privately.
      const isQuestion = cmd === "/ask" || (!!text && !text.startsWith("/"));
      let labels = new Map<string, string>();
      let discovered: SharedRef | undefined;
      if (to.group && policy?.autoGroups && isQuestion) discovered = await findShared(conversation);
      if (to.group && policy?.autoGroups && (cmd === "/work" || cmd === "/share" || (isQuestion && !discovered))) {
        const room = await discovery.remember(to);
        labels = room.labels;
        if (cmd === "/work") discovered = await findShared(conversation);
        if (!discovered) {
          return note(
            "I found this group (" + room.key + "). Ask me privately to share your assignment within 10 minutes. You’ll review the goal and people first.",
            "تعرّفت على المجموعة (" + room.key + "). اطلب مني في الخاص مشاركة مهمتك خلال 10 دقائق. ستراجع الهدف والمشاركين أولًا.",
          );
        }
      } else if (to.group && !isQuestion) {
        labels = (await discovery.inspect(actor, conversation)).labels;
      }
      function cards(ids: readonly string[]) {
        for (const id of ids) if (!labels.has(id)) labels.set(id, id);
        return collaborationCards(locale, labels, timeZone);
      }
      if (!to.group) {
        if (action === "invite-one") {
          const ref = await latest();
          const room = await discovery.invite(to, JSON.stringify([ref.id, ref.revision]), data.ticket, data.colleague)
            .catch(() => null);
          if (!room) return note(
            "I couldn’t verify a new chat. Check Teams before trying again. No work was shared.",
            "تعذر التحقق من المحادثة. راجع Teams قبل المحاولة مجددًا. لم تتم مشاركة العمل.");
          labels = room.labels;
          const draft = await group.preview(ref, room.id, room.members);
          requireAccess(draft.version === "0");
          return card(cards(draft.audience).invitation(draft));
        }
        if (action === "review-mail" || action === "review-earlier" || action === "shared-history") {
          requireAccess(typeof data.id === "string");
          if (action === "shared-history") {
            requireAccess(typeof data.revision === "string" && typeof data.version === "string" &&
              (data.cursor === undefined || typeof data.cursor === "string"));
            const { id, revision, version } = data;
            const page = await group.history({ id, revision, version }, data.cursor);
            const room = await discovery.inspect(actor, page.destination);
            requireAccess(page.audience.length === room.members.length &&
              page.audience.every(member => room.members.includes(member)));
            labels = room.labels;
            const names = { ...activityLabels(locale), start: local("Shared goal", "الهدف المشترك"),
              question: local("Question", "سؤال"), publish: local("Shared evidence", "دليل مشترك") };
            const body: object[] = [];
            const line = (text: string) => ({ type: "RichTextBlock", inlines: [{ type: "TextRun", text: chatText(text) }] });
            const clock = new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "medium", timeStyle: "short" });
            if (!data.cursor && !page.entries.some(e => e.label === "start")) body.push(line(page.objective));
            for (const entry of page.entries) {
              body.push(line([clock.format(new Date(entry.at)), labels.get(entry.actor), names[entry.label],
                entry.target && labels.get(entry.target)].filter(Boolean).join(" · ")));
              if (entry.item && entry.item !== entry.text) body.push(line(entry.item));
              if (entry.text) body.push(line(entry.text));
              if (entry.reply) {
                const excerpt = entry.evidence[0]?.quote;
                if (excerpt) body.push(line(local("Evidence · ", "الدليل · ") +
                  (excerpt.length > 350 ? excerpt.slice(0, 350) + "…" : excerpt)));
                const url = new URL("https://teams.microsoft.com/l/message/" +
                  encodeURIComponent(page.destination) + "/" + encodeURIComponent(entry.reply));
                url.searchParams.set("context", JSON.stringify({ contextType: "chat" }));
                url.searchParams.set("tenantId", tenant);
                body.push({ type: "RichTextBlock", inlines: [{ type: "TextRun",
                  text: local("Open original reply in Teams", "فتح الرد الأصلي في Teams"),
                  selectAction: { type: "Action.OpenUrl", url: url.href } }] });
              } else for (const citation of entry.evidence) body.push(line(citation.quote));
            }
            if (!body.length) return note("No more visible history.", "لا توجد أحداث أخرى متاحة.");
            return card({ contentType: "application/vnd.microsoft.card.adaptive",
              content: { type: "AdaptiveCard", version: "1.5", lang: locale, rtl: locale === "ar", body,
                actions: page.next ? [{ type: "Action.Submit", title: local("Continue", "متابعة"),
                  data: { action, id, revision, version, cursor: page.next } }] : [] } });
          }
          const view = await group.summary(data.id);
          requireAccess(view.version === data.version && view.revision === data.revision);
          labels = (await discovery.inspect(actor, view.destination)).labels;
          if (action === "review-earlier") {
            requireAccess(data.offset === undefined || typeof data.offset === "number");
            const draft = await group.previewEarlier(view, data.offset).catch(() => null);
            if (!draft) return note("No earlier passage is available to everyone.",
              "لا يوجد مقتطف سابق متاح للجميع.");
            const review = cards(draft.audience).contribution(draft);
            return card(draft.next ? button(review, local("Next passage", "المقتطف التالي"), {
              action, id: view.id, revision: view.revision, version: view.version, offset: draft.next,
            }) : review);
          }
          requireAccess(policy?.pairMail?.length && view.audience.length === 2);
          const grants = await Promise.all(policy.pairMail.map(async source => {
            const expected = session.personalSelections?.[source];
            return expected && await personalGrant(settings, actor, source, expected) ? source : null;
          }));
          requireAccess(data.through === undefined || typeof data.through === "string");
          const suggestion = await group.suggestMailbox(view, grants.filter(source => source !== null), data.through);
          if (!suggestion) return note("No suggestion available from your connected mail.",
            "لم أجد اقتراحًا من بريدك المتصل.");
          const { source, draft } = suggestion;
          requireAccess(await personalGrant(settings, actor, source, session.personalSelections?.[source]) &&
            (await personalChoices(db, tenant, actor)).revision === session.personalRevision);
          return card(cards(draft.audience).contribution(draft));
        }
        if (action === "confirm" || action === "publish") {
          await connection.submit(data);
          return note(
            "Shared. Mention Diraya in the group whenever you want an update.",
            "تمت المشاركة. اذكر دراية في المجموعة لمعرفة آخر المستجدات.",
          );
        }
        if (cmd === "/share" && !key && policy && (action === "open-share" || policy.invitationAppId || policy.pairMail?.length || session.personalSelections?.github)) {
          const body: object[] = [];
          const actions: object[] = [];
          const ref = await latest().catch(() => null);
          const offset = typeof data.offset === "number" && Number.isSafeInteger(data.offset) && data.offset > 0 ? data.offset : 0;
          const { rows } = await db.query<SharedRef & { destination: string; owner: boolean }>(
            "SELECT g.assignment AS id,g.revision::text,g.version::text,g.destination," +
            "(a.owner_id=$2 AND a.conversation=$4) AS owner FROM assignment_groups g " +
            "JOIN assignments a ON a.tenant=g.tenant AND a.id=g.assignment AND a.revision=g.revision " +
            "WHERE g.tenant=$1 AND $2=ANY(g.audience)" + live + " ORDER BY g.updated_at DESC,g.assignment LIMIT 6 OFFSET $3",
            [tenant, actor, offset, conversation]);
          if (!offset) body.push(...briefControls(ref));
          if (policy.invitationAppId && ref && !(await db.query(
            "SELECT 1 FROM assignment_groups WHERE tenant=$1 AND assignment=$2", [tenant, ref.id])).rows.length) {
            body.push({ type: "Input.ChoiceSet", id: "colleague", style: "filtered", isMultiSelect: false,
              label: local("Invite a colleague", "دعوة زميل"), choices: [],
              "choices.data": { type: "Data.Query", dataset: "graph.microsoft.com/users" } },
              { type: "TextBlock", wrap: true, text: local(
                "Create an empty Teams chat with this person. Review the goal before sharing.",
                "أنشئ محادثة Teams فارغة مع هذا الشخص. راجع الهدف قبل المشاركة.") });
            actions.push({ type: "Action.Submit", title: local("Create chat", "إنشاء محادثة"),
              data: { action: "invite-one", ticket: discovery.issue(to, JSON.stringify([ref.id, ref.revision])) } });
          }
          for (const choice of [...discovery.recent(actor), ...(policy.groups ?? [])].slice(0, 5)) {
            const room = await discovery.inspect(actor, choice.id).catch(() => null);
            if (room && ref) actions.push({ type: "Action.Submit", associatedInputs: "none",
              title: local("Review · ", "مراجعة · ") + chatText(room.label), data: { action: "open-share", choice: choice.key } });
          }
          if (rows.length > 5) actions.push({ type: "Action.Submit", associatedInputs: "none",
            title: local("Older assignments", "مهام أقدم"), data: { action: "open-share", offset: offset + 5 } });
          if (policy.pairMail?.length && rows.length)
            body.push({ type: "Input.Date", id: "through",
              label: local("Mail through (optional, UTC)", "رسائل البريد حتى تاريخ (اختياري، UTC)") });
          for (const { id, revision, version, destination, owner } of rows.slice(0, 5)) {
            const room = await discovery.inspect(actor, destination).catch(() => null);
            if (!room) continue;
            const view = await group.summary(id).catch(() => null);
            if (!view || view.version !== version) continue;
            const buttons = [{ type: "Action.Submit", associatedInputs: "none", title: local("History", "السجل"),
              data: { action: "shared-history", id, revision, version } }];
            if (owner) buttons.push({ type: "Action.Submit", associatedInputs: "none",
              title: local("Review earlier evidence", "مراجعة الدليل السابق"),
              data: { action: "review-earlier", id, revision, version } });
            if (policy.pairMail?.length && view.audience.length === 2)
              buttons.push({ type: "Action.Submit", associatedInputs: "auto",
                title: local("Suggest from my mail", "اقتراح من بريدي"),
                data: { action: "review-mail", id, revision, version } });
            body.push({ type: "RichTextBlock", inlines: [{ type: "TextRun", text: room.label + " · " + view.objective }] },
              { type: "ActionSet", actions: buttons });
          }
          if (body.length || (rows.length > 5)) return card({ contentType: "application/vnd.microsoft.card.adaptive",
            content: { type: "AdaptiveCard", version: "1.5", lang: locale, rtl: locale === "ar", body, actions } });
        }
        const named = policy?.groups?.find((g) => g.key === key);
        // Mailbox disclosure stays confined to explicitly configured destinations.
        if (cmd === "/mail") requireAccess(named && policy?.shareMail);
        const implicitQuestion = cmd === "/contribute" && !named && !key?.startsWith("#");
        const destination = named ?? discovery.resolve(actor, implicitQuestion ? undefined : key);
        if (!destination && policy?.autoGroups) {
          const choices = discovery.recent(actor).slice(0, 5);
          if (choices.length) {
            // A revoked chat must neither block other choices nor silently select one.
            const options = await Promise.all(choices.map(async choice => {
              const room = await discovery.inspect(actor, choice.id).catch(() => null);
              if (!room) return;
              const people = room.members.slice(0, 3).map(id => room.labels.get(id)).join(local(", ", "، "));
              const label = chatText(room.label) + " · " + chatText(people) + (room.members.length > 3 ? " …" : "");
              return { label, key: choice.key };
            }));
            const visible = options.filter(option => option !== undefined);
            if (cmd === "/share" && visible.length) return card({
              contentType: "application/vnd.microsoft.card.adaptive",
              content: {
                type: "AdaptiveCard", version: "1.2", lang: locale, rtl: locale === "ar",
                body: [{ type: "TextBlock", wrap: true, text: local(
                  "Choose a chat to review the assignment and people before sharing.",
                  "اختر محادثة لمراجعة المهمة والمشاركين قبل المشاركة.") }],
                actions: visible.map(option => ({ type: "Action.Submit", title: option.label + " · " + option.key,
                  data: { action: "open-share", choice: option.key } })),
              },
            });
            const list = visible.map(o => o.label + " · " + cmd + " " + o.key).join("\n");
            if (list) return note("Choose a chat and include its key.\n" + list, "اختر محادثة وأضف مفتاحها.\n" + list);
          }
          return note("Mention Diraya in the Teams group you want to share with, then come back here.",
            "اذكر دراية في مجموعة Teams التي تريد المشاركة معها ثم ارجع إلى هنا.");
        }
        requireAccess(destination);
        const room = await discovery.inspect(actor, destination.id);
        labels = room.labels;
        const title = (named?.label ?? room.label) + " · " + destination.key;
        if (cmd === "/share") {
          const preview = await group.preview(await latest(), destination.id, room.members);
          const invitation = cards(preview.audience).invitation(preview);
          invitation.content.body.unshift({
            type: "RichTextBlock",
            inlines: [{ type: "TextRun", text: title }],
          });
          return card(invitation);
        }
        const ref = await shared(destination.id);
        const question = implicitQuestion ? text.slice(command!.length).trim() : content;
        requireAccess(question);
        if (cmd === "/mail") {
          const [query, quote, ...rest] = content.split("|").map((s) => s.trim());
          requireAccess(policy?.shareMail && query && quote && !rest.length);
          const hits = (await group.searchMailbox(ref, "outlook", query)).filter((h) =>
            h.page.quote.includes(quote),
          );
          requireAccess(hits.length === 1);
          const preview = await group.previewMailbox(ref, {
            source: "outlook",
            query,
            quote,
            choice: hits[0]!.choice,
          });
          return card(cards(preview.audience).contribution(preview));
        }
        const preview = await group.previewFinding(ref, question);
        const passage = cards(preview.audience).contribution(preview);
        passage.content.body.unshift({
          type: "RichTextBlock", inlines: [{ type: "TextRun", text: title }],
        });
        return card(passage);
      }

      // Group submits have their own allowlist. A private approval or a new
      // personal assignment must never be routed into a shared conversation.
      let ref: SharedRef;
      let item: string | undefined;
      if (event.type === "submit" && !["answer", "escalate"].includes(action)) {
        requireAccess(["add", "refresh", "progress", "redirect"].includes(action));
        const saved = await connection.submit(data);
        ref = { id: saved.id, revision: saved.revision, version: saved.version };
      } else {
        if (action === "answer" || action === "escalate") {
          requireAccess(typeof data.request === "string");
          // Resolve the exact pending question even if a newer assignment was shared.
          const { rows } = await db.query<SharedRef & { subject: string }>(
            "SELECT g.assignment AS id,g.revision::text,g.version::text,r.subject FROM assignment_groups g " +
              "JOIN assignment_runs r ON g.tenant=r.tenant AND g.assignment=r.assignment AND g.version=r.group_version " +
              "AND g.revision=r.revision WHERE g.tenant=$1 AND g.destination=$2 AND $3=ANY(g.audience) " +
              "AND r.human_input->>'assignee'=$3 AND r.human_input->>'id'=$4 LIMIT 2",
            [tenant, conversation, actor, data.request],
          );
          requireAccess(rows.length === 1);
          item = rows[0]!.subject || undefined;
          const updated = await group.submitInput(rows[0]!, to.id, data, item);
          if (updated.status === "escalated") return note("Escalated.", "تم التصعيد.");
          ref = updated.reference;
        } else if (cmd === "/handoff") {
          requireAccess(key);
          // A retry after a handoff must target the original assignment, even after a new share.
          const activity = JSON.stringify([conversation, to.id]);
          const { rows: [prior, duplicate] } = await db.query<SharedRef & { finished: boolean }>(
            "SELECT g.assignment AS id,g.revision::text,g.version::text," +
              "(g.destination<>$2 OR e.summary_action IS NULL OR " +
              "EXISTS (SELECT 1 FROM teams_deliveries d WHERE d.tenant=e.tenant AND d.actor=e.actor " +
              "AND d.conversation=$2 AND d.activity=$5 AND d.kind='reply' AND d.state='delivered')) AS finished " +
              "FROM assignment_group_events e JOIN assignment_groups g USING (tenant,assignment) " +
              "WHERE e.tenant=$1 AND e.actor=$3 AND e.activity=$4 AND e.action='handoff' LIMIT 2",
            [tenant, conversation, actor, activity, to.id],
          );
          if (prior?.finished || duplicate) return 200;
          ref = prior ?? await group.change(await shared(conversation), activity, { kind: "handoff", to: key });
        } else {
          ref = discovered ?? await shared(conversation);
          if (cmd === "/pause" || cmd === "/cancel" || cmd === "/resume" || cmd === "/takeover") {
            const kind =
              cmd === "/pause"
                ? "pause"
                : cmd === "/resume"
                  ? "resume"
                  : cmd === "/cancel"
                    ? "cancel"
                    : "takeover";
            ref = await group.change(ref, to.id, { kind });
          } else if (cmd === "/withdraw") {
            const view = await group.summary(ref.id);
            const finding = view.findings[itemIndex(key)];
            requireAccess(finding && finding.actor === actor);
            ref = await group.change(ref, to.id, { kind: "withdraw", finding: finding.id });
          } else if (isQuestion) {
            const finding = cmd === "/ask" ? { index: itemIndex(key) } : undefined;
            requireAccess(!finding || (finding.index >= 0 && content));
            const answer = !finding && policy?.pairMail?.length
              ? await group.askTogether(ref, text, policy.pairMail)
              : await group.ask(ref, finding ? content : text, finding);
            const status = await send(answerReply(answer, locale, settings.pdfLink), answer.status === "answered" ? "answer" : "other");
            if (receipt) await group.delivered(answer, to.id, receipt)
              .catch(error => settings.report?.("delivery_failed", error));
            return status;
          } else if (!["/work", "/run", "/edit", "/sources"].includes(cmd ?? "")) {
            return note(
              "Ask “where are we?” for progress or “update work” to change a task.",
              "اسأل «وين وصلنا؟» لمعرفة التقدّم أو قل «تحديث العمل» لتعديل مهمة.",
            );
          }
        }
      }
      if (cmd === "/run" || action === "answer") {
        if (cmd === "/run") {
          const view = await group.summary(ref.id);
          requireAccess(view.version === ref.version && view.revision === ref.revision);
          if (view.work.length > 1 && !key)
            return note("Choose the task by number, for example /run 1.", "حدد رقم البند، مثل /run 1.");
          if (view.work.length || key) {
            item = view.work[itemIndex(key ?? "1")]?.id;
            requireAccess(item);
          }
        }
        const report = await group.orchestrate(ref, item);
        const view = await group.summary(ref.id);
        requireAccess(
          view.version === report.reference.version && view.revision === report.reference.revision,
        );
        const render = cards(view.audience);
        if (report.humanInput) return card(render.clarification(report.humanInput));
        const reply = resultReply(render.evidence(report), settings.pdfLink);
        if (report.status === "verified" && policy?.background?.actors.includes(actor) &&
            Date.parse(policy.background.until) > Date.now())
          return send(withWatch(reply, locale, report.reference, report.planRevision, item));
        return send(reply);
      }

      // Each activity gets its own reply. Never redirect an answer to an old
      // Teams message or restore its contents after a reader loses access.
      const view = await group.summary(ref.id);
      if (cmd === "/edit" && view.status !== "cancelled") return card(cards(view.audience).edit(view));
      if (cmd === "/sources") return send(sourcesReply(view, locale, settings.pdfLink));
      return send(progressReply(view, locale, labels, cmd === "/handoff"), "progress");
    } catch {
      if (to.group && (cmd === "/work" || action === "refresh"))
        return note(
          "I couldn’t confirm access to the shared work. Ask everyone to mention Diraya here and say “where are we?” so I can check again.",
          "تعذّر تأكيد صلاحية الوصول إلى العمل المشترك. اطلب من الجميع ذكر دراية هنا وسؤالها «وين وصلنا؟» لأتحقق مرة أخرى.",
        );
      // No retrieved text, Graph errors, participant names or assignment IDs in failures.
      return note(
        "Unable to confirm this operation. Check access and refresh the assignment.",
        "تعذر تأكيد العملية. تحقق من الصلاحيات وحدّث المهمة.",
      );
    }
  };
}

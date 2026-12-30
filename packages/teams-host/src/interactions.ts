import { groupDiscovery } from "./group-discovery.ts";
import { collaborationCards, type Deployment, type SharedRef } from "@diraya/company-brain";
import type { Session, Settings } from "./deployment.ts";
import type { deliveries } from "./deliveries.ts";
import { answerReply, type Locale, type Reply } from "./replies.ts";

type Card = Extract<Reply, { attachments: unknown }>["attachments"][number];
type Reference = { id: string; revision: string; version?: string };
function requireAccess(ok: unknown): asserts ok {
  if (!ok) throw new Error("Assignment unavailable");
}
function boardIndex(key: string | undefined) {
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
export function watchCard(card: Card, locale: Locale, ref: Reference, planRevision: number, item?: string) {
  return button(card, locale === "ar" ? "متابعة التغييرات" : "Watch changes", {
    action: "watch",
    ...ref,
    planRevision,
    ...(item ? { item } : {}),
  });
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
    if (!(await current())) return 403;
    if (session.purpose && !to.group) return null;
    const local = (en: string, ar: string) => (locale === "ar" ? ar : en);
    const data =
      event.type === "submit" && event.data && typeof event.data === "object"
        ? (event.data as Record<string, unknown>)
        : {};
    const action = typeof data.action === "string" ? data.action : "";
    const text = event.type === "message" ? event.text : "";
    const [command, key] = text.split(/\s+/);
    const cmd = command?.toLowerCase();
    const content = text.replace(/^\S+\s+\S+\s*/, "").trim();
    const send = async (reply: Reply) => {
      requireAccess(await current());
      return (await deliver(to, "reply", reply)) ? (200 as const) : (503 as const);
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
        !["confirm", "publish"].includes(action)
      )
        return null;
      const connection = await service.collaboration(session);
      const group = connection.session;
      // Only a signed group activity can introduce an unnamed destination.
      // The employee still approves the precise goal and live roster privately.
      let labels = new Map<string, string>();
      let discoveredBoard: SharedRef | undefined;
      if (to.group && policy?.autoGroups && (cmd === "/work" || cmd === "/share")) {
        const room = await discovery.remember(to);
        labels = room.labels;
        if (cmd === "/work") discoveredBoard = await findShared(conversation);
        if (!discoveredBoard) {
          return note(
            "Send /share in your private Diraya chat within 10 minutes. To select this chat specifically, send /share " +
              room.key + ". Review the goal and people before sharing.",
            "أرسل ‎/share في محادثتك الخاصة مع دراية خلال 10 دقائق. لاختيار هذه المحادثة تحديدًا، أرسل ‎/share " +
              room.key + ". راجع الهدف والمشاركين قبل المشاركة.",
          );
        }
      } else if (to.group) {
        labels = (await discovery.inspect(actor, conversation)).labels;
      }
      function cards(ids: readonly string[]) {
        for (const id of ids) if (!labels.has(id)) labels.set(id, id);
        return collaborationCards(locale, labels, timeZone);
      }
      if (!to.group) {
        if (action === "confirm" || action === "publish") {
          await connection.submit(data);
          return note(
            "Shared. Mention Diraya with /work in the selected group to open the board.",
            "تمت المشاركة. اذكر دراية مع /work في المجموعة المحددة لفتح لوحة المهمة.",
          );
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
              return room.label + " · " + people + (room.members.length > 3 ? " …" : "") + " · " + cmd + " " + choice.key;
            }));
            const list = options.filter(Boolean).join("\n");
            if (list) return note("Choose a chat and include its key.\n" + list, "اختر محادثة وأضف مفتاحها.\n" + list);
          }
          return note("Mention Diraya with /work in the Teams group first, then try again here.",
            "اذكر دراية مع ‎/work في محادثة المجموعة أولاً، ثم حاول هنا مجددًا.");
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
          // Resolve the exact pending question even if a newer board was opened.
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
          // A retry arrives after the sender has given up the lead. Never apply it
          // to a newer assignment. If delivery failed, refresh the original board
          // below with the usual live membership and evidence checks.
          const activity = JSON.stringify([conversation, to.id]);
          const { rows: [prior, duplicate] } = await db.query<SharedRef & { finished: boolean }>(
            "SELECT g.assignment AS id,g.revision::text,g.version::text," +
              "(g.destination<>$2 OR e.summary_action IS NULL OR " +
              "(b.message_id IS NOT NULL AND b.version >= e.version)) AS finished " +
              "FROM assignment_group_events e JOIN assignment_groups g USING (tenant,assignment) " +
              "LEFT JOIN teams_boards b ON b.tenant=g.tenant AND b.assignment=g.assignment AND b.conversation=g.destination " +
              "WHERE e.tenant=$1 AND e.actor=$3 AND e.activity=$4 AND e.action='handoff' LIMIT 2",
            [tenant, conversation, actor, activity],
          );
          if (prior?.finished || duplicate) return 200;
          ref = prior ?? await group.change(await shared(conversation), activity, { kind: "handoff", to: key });
        } else {
          ref = discoveredBoard ?? await shared(conversation);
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
            const finding = view.findings[boardIndex(key)];
            requireAccess(finding && finding.actor === actor);
            ref = await group.change(ref, to.id, { kind: "withdraw", finding: finding.id });
          } else if (cmd === "/ask" || (text && !text.startsWith("/"))) {
            const before = await group.summary(ref.id);
            const finding = cmd === "/ask" ? before.findings[boardIndex(key)] : undefined;
            requireAccess(cmd !== "/ask" || (finding && content));
            const answer = await group.ask(ref, finding ? content : text, finding?.id);
            const after = await group.summary(ref.id);
            requireAccess(
              after.version === ref.version &&
                after.revision === ref.revision &&
                (!finding || after.findings.some((f) => f.id === finding.id)),
            );
            return send(answerReply(answer, locale));
          } else if (cmd !== "/work" && cmd !== "/run") {
            return note(
              "Use /work for the shared board or /run to work on its goal.",
              "استخدم /work لعرض لوحة المهمة أو /run لتنفيذ الهدف المشترك.",
            );
          }
        }
      }
      if (cmd === "/run" || action === "answer") {
        if (cmd === "/run") {
          const view = await group.summary(ref.id);
          requireAccess(view.version === ref.version && view.revision === ref.revision);
          if (view.work.length > 1 && !key)
            return note("Choose the board item by number, for example /run 1.", "حدد رقم البند، مثل /run 1.");
          if (view.work.length || key) {
            item = view.work[boardIndex(key ?? "1")]?.id;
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
        const evidence = render.evidence(report);
        return card(
          report.status === "verified" &&
            policy?.background?.actors.includes(actor) &&
            Date.parse(policy.background.until) > Date.now()
            ? watchCard(evidence, locale, report.reference, report.planRevision, item)
            : evidence,
        );
      }
      // Serialise replacements and use only a bot message ID returned by Teams.
      // Fetch the board again under the lease so a delayed activity cannot undo a newer edit.
      const params = [tenant, ref.id, conversation];
      const {
        rows: [board],
      } = await db.query<{ message_id: string | null; lease: string }>(
        "INSERT INTO teams_boards AS b (tenant,assignment,conversation,version,lease,lease_until) " +
          "VALUES ($1,$2,$3,$4,gen_random_uuid(),clock_timestamp()+interval '2 minutes') " +
          "ON CONFLICT (tenant,assignment,conversation) DO UPDATE SET lease=excluded.lease,lease_until=excluded.lease_until " +
          "WHERE b.lease IS NULL OR b.lease_until<=clock_timestamp() RETURNING message_id,lease",
        [...params, ref.version],
      );
      if (!board) return 503;
      try {
        const view = await group.summary(ref.id);
        const reply = { attachments: [cards(view.audience).summary(view)] };
        requireAccess(await current());
        const owned = " WHERE tenant=$1 AND assignment=$2 AND conversation=$3 AND lease=$4";
        const lease = [...params, board.lease];
        requireAccess(
          (
            await db.query(
              "SELECT 1 FROM teams_boards" +
                owned +
                " AND lease_until>clock_timestamp()+interval '30 seconds'",
              lease,
            )
          ).rows.length,
        );
        const id = board.message_id
          ? await settings.send(to, reply, board.message_id)
          : await deliver(to, "reply", reply);
        requireAccess(id && (!board.message_id || id === board.message_id));
        const result = await db.query(
          "UPDATE teams_boards SET message_id=$5,version=$6,lease=NULL,lease_until=NULL" +
            owned +
            " RETURNING 1",
          [...lease, id, view.version],
        );
        return result.rows.length ? 200 : 503;
      } finally {
        await db.query(
          "UPDATE teams_boards SET lease=NULL,lease_until=NULL WHERE tenant=$1 AND assignment=$2 " +
            "AND conversation=$3 AND lease=$4",
          [...params, board.lease],
        );
      }
    } catch {
      // No retrieved text, Graph errors, participant names or assignment IDs in failures.
      return note(
        "Unable to confirm this operation. Check access and refresh the assignment.",
        "تعذر تأكيد العملية. تحقق من الصلاحيات وحدّث المهمة.",
      );
    }
  };
}

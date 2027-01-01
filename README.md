# Diraya | دراية

**Everything your company knows, working together.**

Diraya is a bilingual company agent designed for UAE teams. The company adds Diraya to Microsoft Teams once. Every eligible employee gets a private chat where they can ask for help with any task in English, Arabic or both.

> **In development** · The [Company Brain](packages/company-brain/README.md) can search approved SharePoint libraries together, [link people, projects, decisions and procedures](packages/company-brain/README.md#knowledge-graph) and look up employee codes in Entra. [Conflict handling](packages/company-brain/README.md#linked-sources-and-conflicts) uses the organisation’s authority checks or returns the disputed pages for review. The first [multiplayer implementation](packages/company-brain/README.md#multiplayer-collaboration) lets two colleagues share a goal, approve cited PDF passages or selected email excerpts, ask follow-ups and hand off the same assignment. The bilingual [progress card](packages/company-brain/README.md#shared-progress-and-corrections) tracks work, blockers, corrections and decisions. [Offline, browser and database checks](TEAM.md#shared-progress-and-corrections) passed. For each assignment, [capability discovery](packages/company-brain/README.md#dynamic-capability-discovery) checks which tools and approved procedures the current participants can use. The [read-only planner](packages/company-brain/README.md#dynamic-agent-orchestration) keeps simple questions direct. [Temporary specialists](packages/company-brain/README.md#dynamic-specialist-creation) can search in parallel, review cited pages and [resume interrupted work](TEAM.md#dynamic-agent-orchestration) within their original budgets. With [specialist coordination](packages/company-brain/README.md#autonomous-specialist-coordination) enabled, reviewers can ask for missing evidence and share one lookup. With [adaptive replanning](packages/company-brain/README.md#adaptive-replanning) enabled, Diraya revises work after a correction or changed citation and keeps evidence it can still verify. An opt-in [background worker](packages/company-brain/README.md#background-orchestration) can refresh verified research after a new instruction, group decision or cited PDF revision while the chat is idle. The [Outlook draft approval service](packages/company-brain/README.md#outlook-draft-approval) supports private review and checks the saved result through a connector. [Objective verification](packages/company-brain/README.md#objective-completion-verification) can flag an unanswered part of the request even when every planned search succeeded. [Human clarification](packages/company-brain/README.md#human-clarification-and-escalation) lets the authorised person answer a focused question or pass it to a designated colleague while unrelated work continues. [Private Microsoft 365 search](packages/company-brain/README.md#private-microsoft-365-search) can combine Outlook, Teams and SharePoint evidence. The [draft planner](packages/company-brain/README.md#plan-a-draft-from-verified-research) can prepare a proposal for the employee to approve. The Graph connectors verify saved drafts and [separately approved sends](packages/company-brain/README.md#send-an-outlook-email). The [assignment coordinator](packages/company-brain/README.md#assignment-execution) can create cited Word reports in SharePoint and include the verified links in an Outlook draft or email. Each external action needs its own approval. [Controlled checks](TEAM.md#coordinated-assignments-and-connected-evidence) cover these integrations. The [Teams host](packages/teams-host/README.md#teams-assignments) connects verified personal and group activities to the planner, approved actions and opt-in background research. In a [live Teams retest](TEAM.md#live-teams-pilot), two employees received four cited English and Arabic answers on the first try. Both were already signed in to Teams and had installed Diraya. Neither needed another sign-in click for the bot. Customer acceptance remains open.

[Product plan](plan.md) · [Architecture](architecture.md) · [Technology choices](tech_stack.md) · [Team checkpoints](TEAM.md) · [Contributor guide](agents.md)

## How employees work with Diraya

**Start in your own chat.** Describe the outcome you need, without choosing a workflow or setting up a personal bot. Diraya can look through your connected work Gmail or Outlook mailbox on demand and use the company records you’re allowed to see. It explains any gap in access or evidence.

**Bring colleagues into the work.** Preview what they’ll see, then continue the same assignment in a Teams group chat. Everyone shares the goal, progress, decisions and deliverables. Your earlier private conversation stays private.

**Each colleague brings their own context.** A coworker can ask Diraya privately to check their own email or files, then contribute a permitted finding to the group. Diraya updates the shared work without giving anyone else access to that mailbox. No one has to start over.

## How Diraya learns company knowledge

An administrator selects the company sources Diraya can use. From then on, people keep working in their existing apps. Diraya automatically finds authorised records and follows changes at the source. There is no knowledge upload or employee teaching step.

For example, when a policy changes in SharePoint, Diraya checks the current document and cites the relevant page. If the update is still processing, it checks the source directly where possible or says what it cannot verify. A comment in an assignment stays with that assignment.

## One assignment, two languages

> Find the latest agreement, check the delivery date with the team and prepare an email draft for my review.
>
> ابحث عن أحدث اتفاقية، وأكّد موعد التسليم مع الفريق، وجهّز مسودة بريد إلكتروني لمراجعتها.

Here is how the proposed experience works.

1. **Find the evidence.** The requester asks Diraya to compare a client email in Outlook with an agreement in SharePoint. Diraya cites the relevant PDF page in their private chat.
2. **Confirm the date together.** A colleague joins the assignment, checks a supplier message in their own Gmail through Diraya and shares the permitted delivery date. The group sees the date while both emails stay private.
3. **Verify the result.** Diraya saves the draft in Outlook, reads it back and gives the requester a link. For a [new email, reply, reply all or forward](packages/company-brain/README.md#attachments-replies-and-forwarding), Diraya privately shows To, CC, BCC, the message and selected files and waits for separate approval before sending. [Larger attachments](packages/company-brain/README.md#large-outlook-attachments) use an Outlook draft that Diraya checks before submission.

The example illustrates one possible assignment. The objective, available information and company policies determine each plan.

## Launch scope

| Area | Planned support |
|---|---|
| Employee experience | Microsoft Teams, individual work identities, English and Arabic including mixed and right-to-left text |
| Company Brain | Approved SharePoint libraries, Entra records, shared mailboxes and permitted channel content |
| Individual context | Authorised Gmail, Outlook, Teams, Slack and GitHub lookups under each employee’s identity |
| Documents | Automatic PDF text extraction, OCR for scans and page citations |
| Dynamic agent orchestration | Diraya handles simple requests directly, delegates independent steps when useful and revises the plan when facts change |
| Multiplayer collaboration | Invitations, evidence, approvals, corrections, takeover and handoff on one persistent assignment |
| AI providers | Customer-funded Claude, OpenAI, Grok or Gemini, plus an optional shared free allowance for Llama 3.3 |

## Proposed option · Urgent email calls

Once you enable alerts for a connected work inbox and verify your phone, Diraya starts watching new mail around the clock, even when Teams is closed. The default is **High**. Diraya calls when you need to act soon and waiting could have a serious consequence. You can start without writing any rules.

Refine what counts as urgent in your private Teams chat.

> **You** — Call me if a supplier says today’s delivery will miss its deadline.
>
> **Diraya** — I’ll call for a delivery due today that’s at risk. Other urgent alerts stay on.
>
> **You** — Don’t call me about those delays if a replacement has already been confirmed.
>
> **Diraya** — I’ll keep those updates in Teams. I’ll still call if there’s no confirmed replacement or another urgent issue needs your attention.

Ask “What will you call me about?” to review your preferences, or “Undo that exception” to restore the previous behaviour.

[How monitoring works](architecture.md#urgent-email-calls) · [Live call checks](TEAM.md#urgent-email-call-checkpoint)

## Commercial model

One enterprise platform subscription per organisation. The company connects its own authorised AI account or approves Diraya's [limited free option](deploy/azure/onboarding.md#ai-connections) where available. Employees use their existing work identities. Each person keeps their own access rights.

## Project status

[Azure hosting guide](deploy/azure/README.md) · [Teams host](packages/teams-host/README.md) · [Integration evidence](TEAM.md#teams-host)

[Self-service setup](deploy/azure/onboarding.md) starts at `/setup` in English or Arabic. A Microsoft Global Administrator approves access, chooses an AI connection, SharePoint site and audience, and can request [automatic Teams installation](deploy/azure/onboarding.md#automatic-teams-installation). Diraya provisions a separate database and discovers new organisations without redeployment. The source panel shares the setup session. The worker checks each installation in Microsoft Graph before counting it. [Acceptance checks](TEAM.md#self-service-onboarding) distinguish local verification from the remaining live tests. The [fixed directory registry](deploy/azure/tenants.md) remains available for operator-managed installations.

Both Docker images include the Teams host. The manifest includes personal and group chats. A pilot administrator signs in at `/admin/sign-in` to select SharePoint libraries and, when enabled, personal Outlook and specific Teams chats. The running web and worker images passed an isolated PostgreSQL check. The Azure trial verified personal Teams delivery for two employees using manually installed apps.

The [source management panel and API](packages/company-brain/README.md#source-management) support English and Arabic. Administrators can offer Teams chats, Teams channels, Teams meetings, Outlook, Gmail, Slack and GitHub independently in the [self-service host](packages/teams-host/README.md#employee-connection-setup). In the local build the first private message brings up a short welcome and **Connect sources** (**ربط المصادر**). All seven personal sources start off. Ask in your own words to review connections or use the button again. A successful connection is confirmed privately. After the one-time upgrade, encrypted renewal keeps approved personal connections available across application restarts. Permission changes or provider requirements can still require sign-in. Meeting messages require both meeting and chat access. Only an available attendance report establishes who joined. The Entra directory reader requires a separate host binding. Administrators can check scan progress and review what a removal will affect. SharePoint supplies the shared PDF index. [Gmail and Slack](packages/company-brain/README.md#gmail-and-slack-search) join Outlook and Teams in private, on-demand searches. A participant can [share an approved mailbox excerpt](packages/company-brain/README.md#individual-mailbox-contributions). The [Next.js admin route](packages/web/app/admin/sources/page.tsx) is available at `/admin/sources` when the host supplies verified administrator sessions. The trial covered SharePoint PDFs, a named Teams chat and [scheduled meeting times](TEAM.md#live-calendar-test--31-december-2026). First-use onboarding, attendance, meeting chat, employee-wide chat search and the five-second target still need live verification. See [employee acceptance](TEAM.md#employee-source-access-and-response-time).

For a new Outlook message, ask in ordinary language. Diraya offers the destinations IT approved for you. Select one to prepare the message, check the preview and decide whether to approve it. Gmail search is read-only. The [connection and mailbox checks](TEAM.md#connection-continuity-and-mail) used simulated providers.

A private [English, Arabic or mixed-language request](packages/company-brain/README.md#natural-language-assignment-intake) can now start an assignment on the server. The employee can see the goal, constraints and work they kept for themselves in a private summary. When a choice blocks the entire task, Diraya can ask the employee before starting research. [Offline checks](TEAM.md#natural-language-assignment-intake) covered the handoff to the planner. Live language accuracy and delivery in Teams still need testing.

[Private assignment memory](packages/company-brain/README.md#private-assignment-memory) can reopen a saved goal, pending question and waiting state after a restart. It rechecks source access before showing saved citations. In a personal chat, `/resume` reopens the latest available assignment for that employee and conversation. For new organisations, IT enables [group collaboration](packages/teams-host/README.md#employee-and-group-access) once. In a group where Diraya is available, mention it and ask “Where are we?” or “وين وصلنا؟” In private, say “Share this with my team”, check the destination and people, and confirm the goal. Ask for progress in the group to receive a new chat message. Existing tenants keep their saved settings.

The [Microsoft 365 test record](TEAM.md#microsoft-365-operations-and-destination-checks) covers personal searches, employee approval, changed source messages, lost Outlook responses and recovery. These tests used controlled HTTP responses. [Send tests](TEAM.md#approved-outlook-sending) checked the Sent Items copy and recovery without duplicate sends. [Attachment and thread checks](TEAM.md#outlook-attachments-replies-and-forwarding) compared file contents and reply headers with controlled Outlook responses. [Reply-all and large-file checks](TEAM.md#outlook-reply-all-copies-and-large-attachments) covered recipient privacy, upload interruption and changes before sending. A live tenant test is still pending.

Run the [Company Brain checks](packages/company-brain/README.md#run-the-checks) with Node.js 24 and pnpm. They exercise assignment recovery, PDF extraction, PostgreSQL, pgvector, access changes and answer validation without connecting to a customer tenant.

The [Microsoft 365 server integration](packages/company-brain/README.md#microsoft-365-server-integration) connects a verified Teams activity to a persistent assignment and a cited reply. It can check a permitted PDF while the first library scan runs, handle private approvals and refresh watched work. The [offline walkthrough and live test plan](TEAM.md#microsoft-365-server-integration) cover the boundary between this package and the hosted Teams app.

The [application and worker](packages/company-brain/README.md#start-the-application-and-worker) run as separate processes with one matched profile per organisation. The Next.js preview stays independent of Microsoft credentials. The [production setup](packages/company-brain/README.md#production-configuration) adds a PostgreSQL migration command, checks database and PDF dependencies, and applies each organisation’s limits to the live assignment. See the [database restart and worker checks](TEAM.md#production-configuration) before connecting the hosted Teams service.

The first deployment milestone is a hosted service with verified work identities, administrator-controlled connections and assignments that survive interruption. See the [12 release checks](plan.md#release-evidence) for how progress will be assessed.

## Licence

[MIT](LICENSE) · Copyright © 2026 Minha Shameer

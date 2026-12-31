# Diraya | Product and delivery plan

[Overview](README.md) · [Architecture](architecture.md) · [Technology decisions](tech_stack.md)

**Status · 29 December 2026** — The Company Brain supports private assignments, admin source controls, a [knowledge graph](packages/company-brain/README.md#knowledge-graph) and [conflict handling across linked sources](packages/company-brain/README.md#linked-sources-and-conflicts). The first [multiplayer service](packages/company-brain/README.md#multiplayer-collaboration) supports one existing Teams group chat per assignment, private passage previews, questions, handoff and [shared progress](packages/company-brain/README.md#shared-progress-and-corrections). The [test record](TEAM.md#shared-progress-and-corrections) covers offline checks, card rendering, concurrent corrections and restart. The first [read-only planner](packages/company-brain/README.md#dynamic-agent-orchestration) supports private and shared research. [Parallel execution and restart](TEAM.md#dynamic-agent-orchestration) and [adaptive replanning](TEAM.md#adaptive-replanning) passed with controlled providers. [Draft approval and recovery](TEAM.md#outlook-draft-approval) passed with a controlled destination. [Idle assignment refresh](TEAM.md#background-orchestration) passed with controlled providers and a database restart. [Capability discovery](TEAM.md#dynamic-capability-discovery) passed offline for SharePoint research and private Outlook draft eligibility. [Specialist creation](TEAM.md#dynamic-specialist-creation) passed offline, including concurrent budget checks and recovery after a database restart. [Specialist coordination](TEAM.md#autonomous-specialist-coordination) passed offline for private, group and background reviews. [Objective verification](TEAM.md#objective-completion-verification) passed offline for cited research and an approved draft checked through a controlled connector. [Clarification and escalation](TEAM.md#human-clarification-and-escalation) support one pending decision per run and a handoff within the existing group. [Approved sending](TEAM.md#approved-outlook-sending) passed with controlled Outlook responses. [Assignment execution, mailbox contributions and connected search](TEAM.md#coordinated-assignments-and-connected-evidence) have offline coverage. The [Teams host](packages/teams-host/README.md#teams-assignments) now binds these services to approved chat destinations, employee-scoped Outlook and Teams retrieval, private write approvals and a separate assignment worker. [Controlled integration checks](TEAM.md#production-orchestration-in-teams) cover this path. Production release checks remain open.

**30 December 2026 · Employee controls and response time.** The administrator offers sources and the employee connects them privately. Verify each source with the [two-employee checks](TEAM.md#employee-source-access-and-response-time). The target is a verified chat answer within five seconds of each question, including delivery. A progress update, sign-in prompt or access denial cannot satisfy it. The 31 December live PDF control and seven successful named Teams chat lookups missed this target. The [live calendar test](TEAM.md#live-calendar-test--31-december-2026) produced four cited answers, all over five seconds. The [follow-up tests](TEAM.md#private-retrieval-and-latency--31-december-2026) used live Cloudflare with simulated Microsoft connections. Verify final Teams delivery for both employees, including schedules, meeting attendance, meeting chat, group chat and personal chat search.

## Product direction

**31 December 2026 · [Employee experience checkpoint](PRODUCT_CHECKPOINT.md).** The next multiplayer milestone is to invite one colleague directly, preserve the permitted conversation history and use each participant’s separately connected sources. The checkpoint distinguishes the intended experience from live results.

**31 December 2026 · Employee connections.** Test 2 is the only available live account for this pass. The [connection and mailbox checks](TEAM.md#connection-continuity-and-mail) cover encrypted renewal across application restarts, consent changes, mailbox retrieval and approved Outlook delivery with simulated services. Before rollout, apply the [Teams upgrade](packages/teams-host/README.md#employee-connection-setup). Verify the same connection after replacing the application. Time answers through the receiving Teams client.

**Production goal.** Deliver a hosted service connected to real organisations through authorised Microsoft 365, Google Workspace and Slack connections. For the first production release, prove that an employee can start an assignment in an existing app, bring in a colleague with different permissions, and resume the same work after an interruption. Finish by checking the result in its destination. This tests the central promise of the product while the team can still change how it stores context and verifies access.

**Confirmed direction.** Build for production from the first milestone. Target UAE operations teams across industries. Launch with Teams and Entra for interaction and identity. Administrators choose Company Brain sources, including Gmail, Outlook, Teams, Slack, SharePoint and the Entra directory. Automatically extract knowledge from authorised PDFs. Prioritise Next.js. Offer one enterprise platform subscription per organisation. Support customer-funded Claude, OpenAI, Grok and Gemini and offer a limited free model without a customer key. Agree support hours without a guaranteed SLA during evaluation.

The [employee experience](README.md#how-employees-work-with-diraya) defines the first release. IT centrally deploys one agent. Each employee starts in a personal Teams chat. Coworkers join the same assignment in a group chat and can contribute permitted findings from their own private context. Diraya automatically follows approved procedures in the company’s existing systems. IT administrators manage sources, employee eligibility, organisation-wide group collaboration and budgets. Employees choose where to share. They do not need an administrator to register each chat. Buyers evaluate verified results, time saved and cost.

## Required launch features

[Minha owns all three features end to end](TEAM.md#who-owns-what). Each must pass its live checks before launch.

- **Company Brain** [learns automatically from connected company sources](architecture.md#automatic-company-knowledge). No direct uploads or manual knowledge submissions. Verify current answers during initial sync, after changes and after revocation.
- **Multiplayer collaboration** keeps the same assignment ID when colleagues join. Colleagues can report progress, flag conflicting instructions, record decisions and correct work. Connect the returned summary to the existing Teams message so both people see changes in place. Verify [individual mailbox contributions](packages/company-brain/README.md#individual-mailbox-contributions) under two real identities. Check that only an approved excerpt reaches the group and that withdrawal stops further use.
- **Dynamic agent orchestration** uses [capability discovery](packages/company-brain/README.md#dynamic-capability-discovery) to select eligible searches, approved procedure lookups and reviews for each audience. For multiple reachable questions, [temporary specialists](packages/company-brain/README.md#dynamic-specialist-creation) take one question each. The host can show their current responsibilities in English or Arabic. With [coordination](packages/company-brain/README.md#autonomous-specialist-coordination) enabled, reviewers can request one additional source check. Verify that overlapping requests share work and that the original permissions and limits still apply. If an operation is unavailable, dependent reviews wait while independent work continues. With organisation approval, [adaptive replanning](packages/company-brain/README.md#adaptive-replanning) revises active work after corrections or evidence changes and rechecks reusable citations within the original allowance. The [background worker](packages/company-brain/README.md#background-orchestration) can pick up changes to explicitly authorised idle assignments. [Objective verification](packages/company-brain/README.md#objective-completion-verification) checks original requirements separately from worker results. When an unresolved choice affects the work, [ask the designated participant](packages/company-brain/README.md#human-clarification-and-escalation) in the original chat. Preserve independent results and recheck the affected work under the original allowance. Keep external outcomes open until independently confirmed at the destination. Test live permissions, delivery and unfamiliar objectives before enabling it in a customer environment.

## Optional feature under consideration

[Urgent email calls](architecture.md#urgent-email-calls) start monitoring new Gmail or Outlook mail continuously after opt-in and phone verification. High urgency is the default from the first message. Employees can add priorities or narrow exceptions directly in private Teams chat without configuring a score or filling in a form. Confirm rollout timing, call costs and provider readiness. Measure time from message arrival to alert, false alarms, missed urgent messages and duplicate calls against employee-reviewed outcomes. Use the [live checkpoint](TEAM.md#urgent-email-call-checkpoint) before enabling this feature.

## Commercial decisions

One enterprise plan covers eligible employees within the organisation’s agreed capacity. The customer pays its AI provider directly. Individual consumer subscriptions are not required. There is no included model allowance.

Validate the buyer, first real assignment, manual baseline, platform fee, capacity and escalation contacts with a customer. Agree service-level targets after evaluation. No price, production region or delivery date has been fixed.

## Before processing live data

- The business owner confirms an objective, intended audience, completion evidence and equivalent manual baseline.
- The administrator confirms eligible groups, source permissions, background access, disclosure rules, approvals and spend limits.
- The customer and operator agree processing locations, transfers, model use, retention, deletion, backups and recovery. Verify these against the actual deployment, including logs and model inference.

Verify isolation, revocation, backup restoration, rollback, monitoring, spending controls and suspension before processing live assignments. Use an isolated hosted environment for destructive recovery checks. Keep those results outside customer metrics.

## Proposed build order

### 1. Deploy the hosted service and establish identity and persistent work

**Release requirement · Self-service onboarding.** A company IT administrator starts on the public Diraya website and signs in with their work account. Verify the directory and administrator authority before creating anything. Obtain the company's Microsoft consent, connect its approved AI provider, let IT choose sources and employees, and guide the authorised Teams rollout. The company must be able to retry or return without creating a duplicate organisation. No founder should have to edit a tenant list, collect keys, create a database or redeploy the service for each customer.

**Current implementation.** [Self-service hosting](deploy/azure/onboarding.md) adds verified Microsoft sign-in, consent, an organisation settings form, automatic storage setup, application and worker discovery, and readiness checks. IT can approve automatic installation of the published personal Teams app for one audience. The free model uses a shared Cloudflare Workers Free account when configured. Verify [independent enrolment](TEAM.md#self-service-onboarding) in two real directories, including consent withdrawal, installation readback, restart, simultaneous use and per-reader permissions. The next working day remains a rollout target until measured.

Map the selected host, directory, source and destination to their supported operations, permissions, formats, update mechanisms, limits and failure behaviour. Separate read, draft, write, send and approve. Configure central deployment, eligible groups, consent, [source controls](architecture.md#company-brain-sources) and the four [enterprise AI options](tech_stack.md#enterprise-ai-connections).

Persist the organisation, assignment, work steps, evidence, decisions, approvals and action receipts under the applicable retention policy. Record the completion check when capturing the objective. Save progress before waiting for input.

Start automatic discovery when an approved source connects. Keep authorised live search available during initial indexing where the provider supports it.

The first [Microsoft 365 integration](packages/company-brain/README.md#microsoft-365-server-integration) now routes verified activities, private approvals, group interactions, admin source commands and worker jobs. A private question can trigger a scoped PDF lookup during the first scan. Run the [two-account test](TEAM.md#microsoft-365-server-integration) after connecting hosted identity, the organisation’s provider and real Microsoft grants.

The [production configuration](packages/company-brain/README.md#production-configuration) now binds each service to one verified organisation. The [isolated checks](TEAM.md#production-configuration) cover migration, worker startup, permission changes and recovery. For the first hosted run, follow the [Azure hosting guide](deploy/azure/README.md), run the role-specific host checks with restricted runtime credentials and verify both employees against the same PDF.

**Implementation status.** The [source panel and server controls](packages/company-brain/README.md#source-management) support independent selections, SharePoint scan status and confirmed scope reductions. [Private assignment recovery](TEAM.md#private-assignment-recovery) and [natural language intake](TEAM.md#natural-language-assignment-intake) passed offline with controlled responses. Check the interpretation of new requests in English, Arabic and both languages with the organisation’s approved model in Teams. Verify the packaged `/admin/sign-in` flow and SharePoint grants in the real tenant, then check worker startup and withdrawal in the [joint walkthrough](TEAM.md#source-management).

**Source checks.** Test Gmail alone, Outlook alone, both and neither as mail sources. Verify a non-admin cannot change the configuration, changes persist only for the selected company, and a user declining Gmail consent can continue with permitted sources. Disconnect Gmail mid-assignment and confirm no further use of its mail or cached results.

**Slack checks.** Verify selected and excluded channels, restricted file access, removal from a channel and workspace disconnection. Confirm that a user with message access alone cannot retrieve a restricted PDF.

**Exit check.** An eligible employee starts in the host app under their existing identity. Delayed consent preserves the assignment. Two organisations can use the same record identifiers without sharing state.

### 2. Prove one assignment from request to result

Retrieve permitted evidence with source, owner, version, freshness and audience. Keep private retrieval separate from shared knowledge. Let the planner discover capabilities and complete straightforward work directly. Add an authorised colleague through a sharing preview. Show the goal, participants, work, blockers, decisions and result link in the native summary.

Before a tool call, check enabled operations, acting identity, assignment scope and current approval policy. Before a write, recheck input versions and the exact approved change. Record the operation ID, outcome and destination verification. If the outcome is unknown, check the destination before retrying. If a capability is missing, preserve completed work and explain what remains.

[Private Microsoft 365 search](packages/company-brain/README.md#private-microsoft-365-search) adds on-demand Outlook and Teams evidence to the planner. Check mailbox access and approved chat IDs separately. Private messages must remain outside shared planning and background refreshes.

The [assignment coordinator](packages/company-brain/README.md#assignment-execution) connects intake, clarification and research to the destinations explicitly selected for the assignment. The initial multi-step path supports one or more cited Word reports in SharePoint and an optional Outlook draft or send with verified links. Validate each approval, recheck earlier documents and stop when a result changes or cannot be confirmed. Test a concurrent human edit and a lost response before enabling an external action for a customer.

The [Outlook draft path](packages/company-brain/README.md#outlook-draft-approval) checks eligibility after verified research and supports private review, approval, rejection, invalidation and receipt checks. The [draft planner and Graph adapter](packages/company-brain/README.md#plan-a-draft-from-verified-research) passed [controlled tests](TEAM.md#microsoft-365-operations-and-destination-checks). Connect the live delegated identity broker and test the handoff with authorised employees. Leave an unknown result open. Draft approval only saves a draft.

For an explicit request to [send an Outlook email](packages/company-brain/README.md#send-an-outlook-email), require permission to send and verify, confirm the exact text and recipients in the employee’s personal chat, then check Sent Items independently. Keep ambiguous results open. Test [revocation, replay and recovery](TEAM.md#approved-outlook-sending) in an authorised tenant before release. Confirm [replies, forwards and attachments](TEAM.md#outlook-attachments-replies-and-forwarding) with an independent recipient. Check the original thread, changed Reply-To, revoked files, revised content and exclusion of unselected attachments. Verify [reply all, copies and large attachments](TEAM.md#outlook-reply-all-copies-and-large-attachments) in the same tenant. Confirm the original blind recipients stay out of replies, test an interrupted upload and compare each recipient’s view with the approved roles.

**[PDF checks](architecture.md#automatic-pdf-extraction).** Verify page citations against a text PDF, a scanned Arabic PDF and a mixed-language document with both text and images. Repeat with a revised file, a locked file and a revoked attachment. Verify that an invited colleague cannot see restricted excerpts, filenames or summaries.

**Exit check.** Run the walkthrough below. Repeat it with a different objective using existing capabilities and no code change.

### 3. Extend collaboration and dynamic execution

Support invitations, contributions, evidence requests, withdrawal, correction, pause, resume, takeover, handoff, approval, rejection and cancellation. Keep restricted conversations separate. On conflicting instructions, pause the dependent work and route the decision to the authorised person.

Delegate independent work only when useful. Give each worker a bounded objective, permitted tools and evidence, dependencies, budget and stopping condition. Prevent duplicate work, circular dependencies, competing writes and authority expansion. On a revision, stop affected actions, invalidate stale approvals and retain valid results.

**Exit check.** Change membership, instructions, policy and source versions during execution. Verify that only authorised, current work proceeds and that takeover stops competing automation.

### 4. Complete knowledge, integration and operating coverage

Synchronise selected shared sources, reconcile missed changes and remove stale access across caches and derived material. Test exact, relationship and semantic retrieval against current evidence. Keep corrections scoped to their assignment. Verify that changes to approved procedures in the source system take effect automatically and that withdrawn versions stop being used.

Repeat the same assignment checks across supported combinations of Microsoft 365, Google Workspace, Slack and business systems. Exercise role changes, offboarding, connection removal, bounded retries, rate limits, recovery, usage controls, subscriptions, billing, audit, permitted export and deletion.

**Exit check.** Run the full release matrix under varied customer configurations. Verify that changes to groups, policies and existing connector capabilities need no product code changes.

## First assignment walkthrough

Use a customer-selected objective and its actual completion criteria. These are test variations, never a workflow embedded in the product.

1. Start privately. Record the assignment ID, objective, constraints and destination check. Confirm that the live summary reflects observed work.
2. Retrieve a private source and a shared source. Invite a colleague who lacks access to the private source. Compare the sharing preview, shared context, activity labels, files and follow-up answers. None should reveal the restricted material or imply its existence.
3. Have the colleague contribute permitted evidence. Interrupt the service while it awaits input. Resume with the same ID, revision and valid contributions.
4. Where approval applies, change an input after approval. Verify that the affected action stops and the previous approval cannot authorise the revised change.
5. Interrupt the destination response and replay the event. Confirm that the service checks the destination, records only one effect and leaves unresolved outcomes visible until verified.
6. Repeat in English, Arabic and mixed-language conversations. Check right-to-left reading order alongside names, dates and links. Confirm that updates remain understandable when read aloud and that only changes needing attention interrupt the conversation.

## Release evidence

In the [live Teams pilot](TEAM.md#live-teams-pilot), both employees initially lost their first question at sign-in. After the fix, the bot verified each employee automatically and answered all four English and Arabic questions on the first try. The interactive sign-in fallback still needs a live check. All release checks remain open. [Component evidence](TEAM.md#company-brain-build-record) covers parts of the release criteria. The stage indicates when to first exercise the check. Repeat all checks before release.

| Check | Stage | Evidence required to pass |
|---|---|---|
| 01 · Native start | 1 | Eligible employee starts without personal bot setup, a new account or roster selection. Count setup interactions separately from IT deployment. The preauthorised aim is 0–2 clicks. |
| 02 · New objective | 2 | A new request works with the available operations. Removing one yields an accurate gap and preserves valid work. |
| 03 · Delegation | 3 | Step history shows useful parallel execution, respected dependencies and changed worker responsibilities as evidence changes. |
| 04 · Multiplayer | 3 | Two employees use their own connected mailboxes, contribute permitted findings and hand off under one assignment ID. Verify that private history and mailbox access stay separate through joining, redirection and withdrawal. |
| 05 · Privacy | 2 | Compare private and shared model inputs, replies, labels, previews, files, notifications, follow-ups and logs for unauthorised disclosure. |
| 06 · Revocation | 2 | Change a role, revoke access or delete a source. Fresh retrieval, cached results and derived context all stop using restricted evidence. |
| 07 · Changes | 2 | Revised instructions, policy or inputs invalidate affected approvals. A concurrent human edit survives. |
| 08 · Duplicate prevention | 2 | Concurrent attempts, replay and a lost response produce one verified effect. Unknown outcomes are reconciled before retry. |
| 09 · Recovery | 2 | After interruption, the assignment resumes from confirmed state. Each reported result matches destination evidence. |
| 10 · Isolation | 1 | Overlapping IDs across organisations remain separate in searches, background jobs, caches, model context and audit records. |
| 11 · Procedures | 2–4 | Trace approval, scope, revision and withdrawal to the authoritative company system. Verify automatic updates, measure delay and confirm that chat corrections never become company policy. |
| 12 · Administration | 1–4 | Administrator selects, scopes and disconnects sources, inspects access and consumption, controls deployment, suspends automation and verifies offboarding against agreed retention terms. |

## How to measure the result

### Proposed counting rules

- Record eligibility against the agreed scope at intake. Keep later failures and blocks in the eligible group. Report out-of-scope requests separately.
- Count the first useful result when an authorised employee can open the first verified deliverable. Record availability and IT setup separately.
- For a group of assignments started in the same period, apply the same follow-up duration to each. Exclude immature observations from the rate and show them as pending. Within the closed group, count verified assignments once and report all remaining outcomes separately. A zero denominator gives no rate.
- Compare equivalent manual work with assisted work using the same start and finish conditions. Record human effort separately from elapsed time. Without a documented baseline, report observed effort only.
- Reconcile verified counts against destination receipts and costs against usage records. Include the cost of failed attempts. Use only permitted identifiers, timestamps, status and usage data in routine reporting.

Use the organisation and assignment ID to reconcile outcomes without counting retries, workers or conversations as separate assignments. Keep confidential content out of routine measurement records.

| Question | Measure |
|---|---|
| Can employees get started? | Time and interactions from availability to first useful result. Report IT deployment separately. |
| Did the service finish? | Verified completions divided by eligible assignments for the same closed observation window. Break out blocked, abandoned and partial work. Identify pending work separately. |
| Did collaboration help? | Time to resolve missing information, successful handoffs and instances of repeated context after joining. |
| Can the result be trusted? | Corrections, unsupported claims, rejected actions and duplicate effects. Treat unauthorised disclosures as incidents. |
| Did the customer save effort? | Compare elapsed time, active effort and rework with the documented baseline for equivalent assignments. |
| What did delivery cost? | Divide platform costs by verified outcomes for the same organisation and period. Report customer-paid model costs separately using authorised provider records. If unavailable, show usage and mark spend unknown. If none were verified, report spend and zero outcomes separately. Track renewal and expansion by organisation. |

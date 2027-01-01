# Diraya | System architecture

[Overview](README.md) · [Delivery plan](plan.md) · [Technology decisions](tech_stack.md)

**Proposed design.** An assignment keeps its identity as people, conversations, evidence and workers change. The company owns the policies, knowledge and permitted records. Each participant acts under their own authority.

```mermaid
flowchart TD
    Admin[Company administrator] --> Policy[Source grants and versioned policies]
    Teams[Teams request] --> Identity[Verify organisation and actor]
    Identity --> Assignment[Load or create assignment]
    Assignment <--> State[(Durable assignment records)]
    Assignment --> Planner[Plan or revise work]
    Planner --> Gate[Check authority, scope and audience]
    Policy --> Gate
    Policy --> Sources[Authorised company sources]
    Sources -->|Initial sync and permitted changes| Brain[Company Brain]
    Gate -->|Permitted retrieval| Brain
    Brain -->|Live lookup under current grants| Sources
    Brain -->|Authorised evidence| Planner
    Gate -->|Approved context| Model[Customer AI provider]
    Model -->|Proposed steps| Planner
    Gate -->|Decision needed| Human[Authorised participant]
    Human --> Assignment
    Gate -->|Authorised action| Tool[Destination connector]
    Tool --> Verify[Verify destination outcome]
    Verify --> State
    Verify -->|Permitted update| Teams
```

## Identity and authority

Resolve a verified organisation and work identity before loading any state. Link additional accounts through verified provider identities. Scope records, jobs, credentials, indexes, model context, caches and audit entries to the organisation. If access cannot be verified, omit the material.

The service checks enabled operations, acting identity, assignment scope and current policy before each call. A worker can only narrow those permissions. Separate read, draft, write, send and approve. Background work requires explicit authority and stops when that authority expires.

The [production configuration](packages/company-brain/README.md#production-configuration) binds each service to a verified tenant and a server-side register of SharePoint libraries. The application and worker processes use checked PostgreSQL pools. Schema changes run in a migration job or the dedicated provisioner. The profile limits available operations, tools and execution budgets. The service checks live policy for each assignment and combines the two policy revisions when resuming work. The profile carries no tokens, recipients or write authority. Revocation takes effect through the live host checks. Fixed deployments replace affected instances when configuration changes.

In [shared hosting](deploy/azure/tenants.md), a server-managed registry maps each directory to its own profile, credentials, worker supervisors and restricted database on a shared PostgreSQL server. The application routes a bounded Teams activity by its consistent directory fields and then authenticates the original request in exactly one host. Admin login uses a directory-specific start link, a common callback and a random cookie bound to a single host. Sign-in state, delegated tokens, model clients and source decisions stay local to that host. The runtime checks the migration-owned database binding on startup. Database foreign keys reject a write for another tenant.

In [self-service mode](deploy/azure/onboarding.md) the signed Microsoft directory claim identifies the organisation. A verified administrator consents, then selects a provider, employee audience and SharePoint site. The service validates the approved library with both identities and seals the settings against the directory and revision. The private provisioner reserves one database and role, applies the schemas and verifies the restricted connection. The app and worker reconcile current revisions independently. Each reports readiness only after opening the matching installation. The same ten-minute administrator session opens source management and expires on sign-out. A first-run indexing approval uses the existing selection history and cannot restore a later disconnect.

An optional [Teams installation](packages/company-brain/src/rollout.ts) starts after both services report the approved revision. The control database leases one page or employee at a time. Directory cursors, employee IDs and progress stay inside the encrypted record. The worker rechecks each member and published package and saves its intent before calling [Graph](packages/teams-host/src/installation.ts). A lost response permits verification only. A change of revision invalidates the lease. A verified installation is separate from the employee's right to use Diraya or open a document.

The [Teams host](packages/teams-host/src/production.ts) pairs the approved answer and embedding services. Claude and Grok use a second customer key for search. The optional [Workers Free adapter](packages/company-brain/src/cloudflare.ts) uses one platform account for both tasks after administrator approval. Organisations share its daily usage limit and keep separate databases, permission checks and evidence. Exhaustion pauses model requests without transferring data to another provider.

The [Microsoft 365 integration](packages/company-brain/README.md#microsoft-365-server-integration) receives verified host sessions. A private opening is keyed by organisation, employee, conversation and activity. A card submission resolves a saved request or operation under the current private owner and revision. A private turn holds a five-minute assignment lease through lookup and approval. Concurrent deliveries receive `in_progress` without a competing card. Repeating the exact clarification recovers its new revision through a receipt bound to the activity, request and answer. A group activity uses the current Graph roster. Delivery stays with the Teams host, which rechecks the intended destination and records its receipt.

The [Teams policy](packages/teams-host/README.md#teams-assignments) is supplied separately from the organisation profile. The application selects a configured action by an explicit private command and binds the route and policy revision to the saved purpose. The [destination adapter](packages/teams-host/src/actions.ts) resolves recipients and document paths from that binding. Changing a route invalidates its prior binding. Each write requires a separate employee approval and a read at the destination. Private message evidence stays outside the worker and the company index.

## Private and shared assignment context

An administrator deploys one Teams app to eligible employees. Each person opens a personal chat under their own Entra identity. Whether Diraya can search historical Teams messages is a separate source setting.

| Moment | What Diraya does | Who sees the result |
|---|---|---|
| An employee starts a task | Bind the personal chat to a durable assignment. Retrieve relevant work email and company evidence under that employee’s grants. | The requester sees the private answer. |
| The employee invites a colleague | Verify membership and preview the permitted summary. Create or reuse an authorised Teams group chat linked to the same assignment and revision. | The group sees the shared objective, open work and permitted findings. The original private transcript stays separate. |
| A colleague asks for help privately | Resolve the colleague’s own verified mailbox and source permissions. Keep the lookup tied to that participant and assignment. | Only the colleague sees private results. |
| The colleague contributes a finding | Check source disclosure rules and the current audience before accepting the selected fact. Preserve its provenance and recalculate affected steps. | The group sees only the authorised contribution. Show a source link only to people allowed to open it. |
| Someone joins, leaves or loses access | Recheck access to every affected item and suspend steps that lack authority. | Future summaries, files and answers reflect current access. Already delivered copies cannot be recalled. |

Build the model input for the current audience on every turn. Never pool participants’ mailbox permissions or pass raw private histories into a shared model call. A group request cannot silently search another member’s inbox. If a private fact is needed, ask its holder to contribute what they are permitted to share.

### Current multiplayer service

Every question or progress request receives a fresh reply in its originating Teams conversation. The [chat renderer](packages/teams-host/src/chat.ts) formats the latest authorised progress and citations. A repeated delivery of the same activity reuses its delivery record. A new question gets its own reply, even when the wording is identical. Earlier messages remain in Teams history. Only interactive steps such as sign-in, confirmation and editing need controls. An existing Refresh button also replies in chat.

When the organisation enables automatic group discovery, a verified Teams group mention asking for progress or sharing gives that employee a destination for a private preview. Diraya verifies the group type, tenant, current membership and eligibility through Microsoft Graph. A bounded cache per organisation stores only routing details for ten minutes. Multiple recent groups require an explicit choice. Settings reload, restart or routing to a different replica can require a new mention. The shared assignment survives these events. The host rechecks live membership and access before disclosure. This flow never enumerates chats or retrieves message history. Named destinations remain available for aliases, designated backups and separately authorised mailbox excerpts.

The [server package](packages/company-brain/README.md#multiplayer-collaboration) binds a private assignment to one existing Teams group chat. Only the owner in the original chat can preview and approve the objective and exact membership. The host verifies the identity, resolves policy and delivers the cards. The service checks delegated group membership at preview, confirmation, model calls and return. A private revision or membership mismatch blocks reuse. Confirming a changed revision, audience or destination clears previous findings.

A private question uses the employee’s permissions. A group question requires evidence accessible to every reader. To share a passage, the contributor previews the citation privately and confirms it in the same chat. The service saves references and a digest, checks the source again on each read and omits changed or unavailable evidence. A follow-up can target one published finding. No chat content is indexed.

The group version changes independently of the private revision. An assignment row lock and version check let one concurrent edit win. The activity record identifies a retry of the latest change. Handoff changes the lead, while the personal chat and its grants stay with the owner. The host must check the recipient list again at delivery and verify the result in Teams. [Mailbox contributions](packages/company-brain/README.md#individual-mailbox-contributions) bind a selected Outlook or Gmail text range to an employee, message version and approved group. A separate host decision allows disclosure to that exact audience. The server reopens the message as the contributor. It gives a targeted follow-up just the excerpt. The [Teams host](packages/teams-host/src/interactions.ts) supports automatic discovery and explicitly named groups. A delivery receipt ties each reply to the original Teams activity. The next authorised question can use a privately approved passage. Permission changes prevent further disclosure. No server process recalls old copies in Teams chat history.

### Shared progress and corrections

The [progress service](packages/company-brain/src/progress.ts) records human reports in PostgreSQL. The current title, state, note, decision and optional evidence reference belong to a work item. Each item can wait on one earlier item. This keeps the dependency chain acyclic. A correction reopens the item and clears outdated reports and decisions downstream. A disputed item remains on hold until an authorised decision. A new group goal reopens all undisputed work and leaves the owner’s private instructions untouched.

A single transaction commits the group version, affected items and attributed event. The server checks the audience and rebuilds the [summary](packages/company-brain/README.md#shared-progress-and-corrections) after a form submission. Only visible items feed counts, form choices and recent activity. A missing source permission hides the linked item and its descendants. Withdrawing its finding removes that branch. A new audience starts with the freshly approved objective. Earlier group instructions and activity stay out of the new view.

Progress describes human reports. A completed work item cannot authorise an external operation, verify a deliverable or close an assignment. The host posts a fresh Teams message and checks its delivery receipt. Approval and editing controls appear only when an interaction requires them.

## Company Brain

| Layer | Contents and boundary |
|---|---|
| Organisational knowledge | Index selected shared documents, people, responsibilities, decisions and approved procedures with source permissions, ownership and version. |
| Individual access | Retrieve permitted mail, messages and private files on demand. Keep private evidence outside shared context until disclosure is authorised. |
| Assignment memory | Retain the goal, constraints, participants, contributions, decisions, dependencies and deliverables across interruptions under company retention rules. |

### Automatic company knowledge

Only authorised records in connected company systems can supply organisational knowledge. An administrator chooses the sources and their scope once. Diraya has no direct knowledge upload, teaching prompt or workflow to turn an assignment into a company procedure. Refreshing evidence requires no model retraining.

1. **Start immediately.** On connection, discover existing records within the approved scope. Begin indexing where allowed and serve live lookups in parallel. Keep a separate progress marker for each organisation and source. Never describe an incomplete scan as complete.
2. **Follow source changes.** Use change notifications where supported. Fetch the current record and permissions when an event arrives. Reconcile periodically to recover missed events. Version each fact and relationship against its original record, effective dates and audience. Ignore duplicate or older events.
3. **Check the original.** When an index is incomplete, a change is pending or the answer depends on current information, query the permitted source directly. Recheck access and the applicable version before use. If an update cannot be verified, report the gap without repeating obsolete information. If access is uncertain, omit the restricted record entirely.
4. **Follow authority.** A policy comes from the current approved record in the company’s own system. A discussion in an authorised shared channel may provide context within that audience, but it cannot override a policy. Keep private messages, personal preferences, Diraya conversations, generated answers and assignment corrections outside the company index, even when a connected channel contains them.
5. **Retire stale evidence.** On revision, withdrawal, deletion or access loss, invalidate affected excerpts, relationships, summaries and cached answers. Recheck dependent steps and approvals. Keep unrelated work moving.

An authorised colleague can help resolve conflicting evidence for the current task. Future assignments still rely on the connected source. If the company changes its procedure there, Diraya picks up the change automatically.

### First retrieval implementation

[Company Brain](packages/company-brain/README.md) persists a separate change cursor and versioned index per organisation and SharePoint library. A worker processes changes in the background. A private request can also [prioritise one permitted PDF](packages/company-brain/README.md#finding-a-pdf-while-the-library-is-syncing) from a delegated search of the active library. The lookup checks the source generation, scan revision and prior file revision before queueing. A foreground version change prevents an older scan from committing. Only the scanner advances the delta cursor. A denied service read stays queued. Repeated next-page links stop the scan, and throttling delays the next request. For each question, keyword and vector searches run in parallel. Diraya checks the current revision and the read privileges of everyone in the audience, then fuses permitted ranks with reciprocal rank fusion. Only the selected passages enter the generation request.

**[Record relationships](packages/company-brain/README.md#record-relationships).** An index connects passages through exact record codes across explicitly linked libraries in one organisation. A question that names a record searches only its matching passages. Otherwise, the best permitted result can provide a code that leads to supporting evidence in another PDF. Both revisions must be readable by the current audience. Diraya presents the supporting page and identifies the page that led to it. The reference grants no access and makes no claim about which record is authoritative. A source revision, deletion or disconnect breaks the old path.

**[Knowledge graph](packages/company-brain/README.md#knowledge-graph).** When an organisation enables extraction, the worker reads approved PDF passages and checks whether each identifies a relationship between people, projects, decisions or procedures. PostgreSQL ties each relationship to its source passage. For example, a server can look up a project, follow a decision ID, then find the decision maker and implementing procedure. Each lookup checks the current audience and returns only the evidence every reader can open. Matching names alone never join people across passages. A document can describe an approval, but only the authoritative system can grant it.

The graph can give a source passage another vote in retrieval. Answers still require verified, current page citations. Replacing a document removes its old relationships. When the organisation enables [Entra lookups](packages/company-brain/README.md#directory-links), the server can match a person’s exact employee code against the directory for each reader. A missing or ambiguous match leaves the original document label intact.

**[Linked sources and conflicts](packages/company-brain/README.md#linked-sources-and-conflicts).** The server links only approved libraries whose record codes have the same meaning. Each keeps its own worker, version tracking and access checks. The server resolves duplicates and compares the permitted passages relevant to one question. The organisation’s live policy identifies whether each page governs that question, provides background or has been withdrawn. The model can flag a disagreement but cannot grant precedence.

When only one side of a disagreement governs, the answer model receives the remaining evidence and the server identifies the preferred page. An unresolved disagreement leaves the assignment question open. Route the cited alternatives to an authorised participant in the connected app. Their decision applies only to that assignment. A change to company policy must come from the connected source.

Diraya maps each cited excerpt to its original page, checks its text and runs a separate support assessment. It withholds an answer if any claim fails or access changes. Each question carries a fixed audience and an assignment revision. The host must check both against the live assignment on each authorisation and again at delivery. Shared citations use only the final title and URL that all readers have in common. Teams membership and the first PDF lookup need live tenant verification. Mixed-region OCR and coverage beyond the first delegated search page remain open.

With Workers AI, [numbered source selection](packages/company-brain/src/answers.ts) gives Llama a temporary list of permitted passages in the final presentation order. It may select one number or explicitly decline. Diraya uses its own copy of the selected text, page and version for verification and citation. A number from another question has no persistent meaning. The other providers continue to identify evidence by a phrase copied from a single passage.

### Company Brain sources

In **Company Brain → Sources**, an authorised company administrator can connect each source independently. **Configure** opens the approved resources and the **Disconnect** action. Only the selected company is affected. AI provider selection is independent of source selection.

| Launch source | What admins configure |
|---|---|
| Gmail (Google Workspace) | Eligible users or groups for on-demand search and reading of their own authorised mail. |
| Outlook | Eligible users and separately authorised shared mailboxes. Draft and send permissions are separate from reading. |
| Teams | Permitted conversations and channels. Using the agent in Teams alone grants no history access. |
| Slack | Connect a workspace, select permitted channels and configure message, thread and file access. Apply the employee’s own Slack permissions to every lookup. |
| GitHub | Up to five repositories for read-only search of code, commits, issues and pull requests. Apply the employee’s own GitHub access to every lookup. |
| SharePoint | Approved sites and document libraries, subject to each reader’s existing permissions. |
| Entra directory | Permitted people and responsibility lookups. Signing in remains separate from directory retrieval. |

**Connect** starts provider authorisation or shows an existing grant. **Configure** lets admins choose eligible groups, permitted resources and operations within the available grant. **Save changes** validates the selection, records who changed it and shows the resulting status. An enabled source can still require an individual employee’s consent.

The [current implementation](packages/company-brain/README.md#source-management) stores a separate revision history for each organisation and source. The [administrator page](packages/web/app/admin/sources/page.tsx) binds actions to the tenant and administrator who opened it. The [packaged host](packages/teams-host/src/admin.ts) keeps administrator tokens in memory, verifies the delegated subject on each request and checks both administrator and service access to the configured library. Teams employee tokens are separate. The policy can expose the employee's own Outlook mailbox and approved Teams history chats as independent admin choices. Only the employee's delegated grant can read those messages. Other source controls remain unavailable until their own connectors supply grants. The service rechecks authority inside the write transaction. A committed SharePoint selection controls the library rows used by the PDF worker. Scan failures, pending files and incomplete extraction remain visible independently of consent. The host must reconcile running workers after a configuration change and on restart. The [Microsoft 365 reader](packages/company-brain/src/messages.ts) uses the Outlook and Teams selections on each private lookup. The [connected readers](packages/company-brain/src/connected.ts) apply separate Gmail and Slack selections and employee grants. A PDF needs independent file authorisation. These readers are available for private, foreground requests.

The [source connection service](packages/teams-host/src/source-connections.ts) verifies the Teams employee with Microsoft before linking a personal provider. In self-service hosting, the application receives an installation-bound encryption interface from the [enrolment registry](packages/company-brain/src/enrolment.ts). The tenant stores encrypted provider credentials alongside the private choices. A code rollout keeps the same binding. A change to the audience or private source policy replaces it. At renewal, the application checks membership, source selection, scopes and provider identity. It saves rotated credentials only if the old value and employee decision still match. Disabling a source invalidates affected credentials and in-flight answers. Background watches use separate consent.

For a natural-language mail request the model describes the intended action. The [private recipient picker](packages/teams-host/src/mail-choice.ts) derives eligible destinations from the signed-in employee’s policy. The selected route creates a new assignment revision. A separate approval covers the exact proposed message and recipients. Only Outlook can confirm the resulting draft or sent copy.

**Disconnect** previews the affected work and asks for confirmation. Stop new retrieval, synchronisation and dependent actions, invalidate cached access and apply retention rules. Preserve independent work. Enforce the same limits when an administrator narrows access. Check authority on the server for every change. The confirmation transaction recounts affected assignments, including run evidence and pending actions. It clears affected previews while retaining verified and uncertain operation receipts.

Use delegated read-only Gmail access for knowledge retrieval. Authorise each Slack lookup as the requesting employee within approved workspace and channel limits. See [connector requirements](tech_stack.md#connector-requirements) for provider-specific conditions.

### Automatic PDF extraction

Diraya discovers PDFs in connected sources and extracts their contents automatically within the source permissions.

- **Approved shared libraries.** When synchronisation is permitted, process existing PDFs during initial sync and new or revised PDFs as they arrive. Skip unchanged versions but refresh permissions independently.
- **Mail and chat.** When an authorised request retrieves a relevant Gmail, Outlook, Teams or Slack attachment, check access to the file itself before reading it. For links, check the destination’s permissions too. Keep private material out of the shared index.
- **Read and cite.** Extract embedded text by page. Use optical character recognition (OCR) for scanned pages or image regions with missing text, including Arabic and English. Avoid duplicate text on mixed pages. Preserve source, version, page number and audience with every excerpt. Link answers to the original file and cite the supporting page.
- **Handle gaps.** Flag unreadable, locked or uncertain pages to authorised users. Report partial coverage and avoid unsupported conclusions. Treat file contents as evidence only.
- **Respect changes.** Recheck access before retrieval, model use and disclosure. On replacement, deletion, revocation or disconnection, stop using outdated text, search results and derived summaries. Apply retention rules to stored copies.

## Urgent email calls

A company administrator must allow background monitoring and outbound calls. Once the employee enables alerts for a connected work inbox and verifies their phone, begin continuous monitoring immediately, including when Teams is closed. Default to all hours within company policy. No questionnaire, schedule selection or personal urgency rules are required. Retain pause and stop controls. A changed number requires fresh verification.

### High urgency by default

- **Baseline.** Every enabled inbox starts with a versioned High rule. Call when the evidence shows the employee needs to act promptly and waiting risks a material consequence. A routine update or the word “urgent” alone does not qualify. If no personal rules exist, or the employee removes them all, High still applies.
- **Personal priorities.** In the employee’s authenticated private Teams chat, accept instructions in English or Arabic such as “Call me if this happens.” Treat a matching event as high priority within company policy. Keep all other baseline coverage.
- **Exceptions.** An employee can reply to an alert with “Don’t call me about this kind of update.” Resolve the specific condition from the alert, keep matching updates in private Teams and preserve calls for unrelated urgent issues, even in the same message. Apply a specific exception to the matching priority only. Never silently mute a sender, thread or mailbox.
- **Clarity and control.** Restate each change in plain language. If “this” is unclear or instructions conflict, ask a focused question and leave the current rules active until resolved. Support reviewing, undoing and resetting preferences. Store revisions by organisation and employee. Mail content and coworkers cannot change personal rules.

### Delivery and recovery

1. **Detect new mail.** Record a starting point at activation. Process new arrivals only. Reconcile gaps after a restart without calling about the historical inbox. Display monitoring status, last successful check and any gap in coverage privately.
2. **Assess urgency.** Recheck the employee’s grants and evaluate only the minimum permitted content using company policy and employee preferences. Consider time sensitivity, required action and consequences of delay. A subject saying “urgent” alone is insufficient. An email cannot change the rules, authorise calls or supply a destination number. Route uncertain cases to private Teams review.
3. **Call once.** Re-evaluate pending calls against the latest preferences, consent, company policy, schedule, relevance, budget and verified number immediately before dialling. Use a durable operation ID per organisation, employee, mailbox and message. Suppress duplicate events and reconcile an unknown call outcome before any retry. Never route alerts to collaborators.
4. **Protect the message.** Speak a generic alert in the employee’s preferred language, including on voicemail. Keep the sender, subject, body, attachments and urgency explanation in authenticated private channels. Provide a private Teams alert with the reason and an authorised link to the original email, including when a call fails or goes unanswered.
5. **Track delivery honestly.** Record minimal decision and call status data. Distinguish a provider accepting a request, a connected call and an employee confirming receipt. Do not infer acknowledgement from a connection. Stop pending calls and monitoring on opt-out, revoked access, offboarding or source disconnection. Apply company retention rules.

## Assignment and collaboration

1. Record the objective, intended audience, constraints, work reserved for people and completion evidence. Discover available operations and approved procedures at runtime.
2. Perform simple work directly. Create temporary specialists only when independent steps benefit from parallel work. Track dependencies, permitted tools, evidence, budgets and stopping conditions. Reject duplicate work, dependency cycles and competing writes.
3. Keep one live summary in the native conversation with the goal, participants, current responsibilities, blockers, decisions and permitted deliverables. Show who changed what and when. Derive progress from observed events.
4. Check eligibility and conversation membership before inviting a colleague. Preview permitted content for the new audience. Keep private history separate. Reuse the assignment ID across conversations and recheck disclosure on every membership change.
5. Allow authorised people to pause, resume, correct, approve, reject, take over, hand off or cancel. Pause only conflicting work. A human takeover stops competing automated actions. When a participant leaves, suspend steps that depended on their authority.
6. On a material change, create a plan revision, cancel affected pending work, invalidate stale approvals and retain still-valid results. Close temporary workers after verification.

### Natural language assignment intake

The [private intake service](packages/company-brain/src/intake.ts) reserves a new opening against the verified organisation, employee, conversation and activity. The server binds the intended purpose and library to that delivery. A short lease prevents concurrent interpretations. The first plan inherits the calls spent interpreting the opening. A failed attempt leaves no executable revision.

The organisation’s model receives one screened message. It labels consecutive passages in the original language. The service rejects additions, omissions and reordered passages before saving the objective, constraints and completion check. This verifies the wording. The employee can check the meaning in a private [summary card](packages/company-brain/src/cards.ts). Requests for particular people, sources or dates confer no authority. Sharing still requires the normal audience preview and confirmation.

An unresolved opening can only ask for a material choice. The [clarification service](#human-clarification-and-escalation) binds the answer to the same private assignment. When part of a request is already clear, the ordinary planner can start independent checks. An external action still needs a separate approval and destination check.

### Current evidence workers

The [read-only runner](packages/company-brain/README.md#dynamic-agent-orchestration) asks the organisation’s planner for a short dependency graph. A private assignment supplies its screened brief. An active group supplies a single eligible work item and its decision, or the shared goal if no work exists. The organisation’s policy sets the maximum permissions and operating limits. The server validates the graph before running any step.

[Capability discovery](packages/company-brain/README.md#dynamic-capability-discovery) narrows that policy to the configured model functions and connected SharePoint libraries and eligible personal sources at the start of a private, shared or background run. It offers a procedure lookup only when a graph relationship matches the objective and company policy confirms that the source governs the assignment. Each participant must be able to read the current page. Only operation names enter the planner’s tool list. The server checks the original evidence, permissions and authority again before using a procedure or disclosing its contents.

An administrator controls availability and resource selection. A verified employee controls [personal search](packages/teams-host/README.md#employee-connection-setup) from their private chat. One switch covers Teams chat history and another covers Teams channels. A group mention can start collaboration without enabling either search. Chat search under the employee-wide option checks the [current chat and its tenant](https://learn.microsoft.com/en-us/graph/api/chat-get?view=graph-rest-1.0) through the employee’s own grant. A channel grant is restricted to the approved team and channel pairs.

The host stores each employee’s choices under the organisation and employee identifiers. Every save creates a new revision. A connection requires a one-time private prompt, the original work identity and current delegated permission. The application checks the employee’s decision and the source selection again before returning evidence. A disabled source cannot supply evidence through an old reply, saved link or background job.

For private Outlook, Teams, Gmail, Slack and GitHub searches the [message reader](packages/company-brain/src/messages.ts) requires a foreground private turn, a selected source, the relevant operation in policy and a verified delegated identity. It reads the original record for each selected hit. Reviews can combine this evidence with SharePoint pages in the same private assignment. The plan stores opaque references, versions and fingerprints. Message bodies remain outside the company index. A shared plan and a background refresh cannot select personal search tools.

For a single reachable task the runner works directly. With multiple reachable questions it creates [temporary specialists](packages/company-brain/README.md#dynamic-specialist-creation) as each task becomes ready. The screened question defines the objective and the assigned operation bounds its evidence. Search workers can run concurrently. A reviewer gets only freshly authorised source passages from verified prerequisites. A blocked dependency holds its reviewers while unrelated work can proceed.

The server assigns a worker ID, checks a single operation and reserves each model call against both the worker and assignment limits in one PostgreSQL update. Retries retain spent calls. Replacement evidence can require a new worker for the affected task and a new review. Unchanged verified work keeps its receipt.

The host can read current responsibilities using the initiating identity, original conversation and current assignment or group work item. An active entry must still belong to the running attempt after permission and content checks. Finishing work, losing the lease or releasing the attempt removes it from the live list. The host checks delivery to the original audience.

The assignment owner can separately check eligibility to propose an Outlook draft or an independently authorised private email after verified research. Discovery cannot approve a draft, write to the mailbox or give the planner a write operation.

PostgreSQL binds a run to the organisation, assignment revision, group version, selected item, initiating actor and policy. A lease excludes simultaneous retries. Each step saves its own result so recovery can reopen confirmed evidence independently.

### Autonomous specialist coordination

An organisation can enable [reviewer requests](packages/company-brain/README.md#autonomous-specialist-coordination) for evidence missing from verified inputs. Only the coordinator can change the plan. It waits for active workers to finish saving results, checks the original permissions and budgets, then asks the configured provider to suggest a single lookup. The provider sees the screened brief, review question, prerequisite questions and eligible operations. Documents and generated replies stay out of this exchange.

The [coordinator](packages/company-brain/src/coordination.ts) can reuse a permitted lookup or add a search or governing procedure check without dependencies. It validates the new graph, keeps each worker’s identity and spend, and saves the revised dependencies and history together. The existing revision check protects downstream approvals. The reviewer can resume only with fresh pages and additional evidence. Helpers cannot delegate or write. A denied request leaves independent results available.

### Objective completion verification

An organisation can enable a [separate assessment](packages/company-brain/src/completion.ts) for an assignment. A planner can omit a requirement. The verifier therefore starts from the screened objective, constraints and completion check. For group work it uses only the visible goal or selected item and its decision. It receives the distinct permitted passages cited by verified steps. Earlier generated answers, private notes, destination contents and identifiers stay outside the request.

The runner reserves one assignment call and reopens the evidence after the response. It requires a result for every requirement, matches exact excerpts and checks explicit record IDs against the cited passages. A failed or incomplete assessment prevents the run from qualifying for a background refresh or a draft proposal. The [checkpoint](packages/company-brain/src/runs.ts) stores the plan revision, a fingerprint, verdicts and excerpt offsets. Changing a step invalidates the assessment. Replaying an unchanged assessment still requires live source access.

Only research objectives can be verified by citations alone. For an approved Outlook draft, the host binds the expected logical intent in policy. The [draft service](packages/company-brain/src/drafts.ts) can confirm that outcome only after reading the exact approved draft from the authorised mailbox, checking its intent and revalidating the original research. For a send request, the receipt must match the specific approved email in the owner’s Sent Items. [Word reports](#coordinated-document-actions) require independent SharePoint confirmation. Other destination outcomes remain open. Delivery to Teams and participant progress are separate checks.

### Human clarification and escalation

The [clarification service](packages/company-brain/src/clarifications.ts) opens one question against a specific assignment revision, group version, work item, plan and policy. An organisation supplies the responder and optional backup. Both must already belong to the verified chat. Only the owner can answer a private question. The planner can flag a choice but cannot select people or give them access.

Independent evidence checks finish before the runner saves the wait and releases its lease. The service reopens authorised pages for pending questions, including disputed references. A change to a source, policy, membership or assignment can invalidate an old card. A handoff in the same group replaces the question token once. It leaves leadership and the permission boundary unchanged.

A reply consumes the matching token in the same transaction as a normal private revision, group decision or shared goal change. The old run retains the reason, responding identity, handoff flag, plan revision and time. The reply belongs to the assignment alone. The original caller can request a new plan under the remaining allowance. Every external action still needs its own permission and destination check.

### Adaptive replanning

The organisation enables [adaptive replanning](packages/company-brain/README.md#adaptive-replanning) through a revision limit. When an instruction changes mid-run, the previous version loses permission to save or disclose results. The runner reloads the authorised brief, waits for outstanding workers to settle before continuing and validates a replacement plan. A failed citation check can also trigger a revision. For that case, every original question must stay in the plan. The planner sees the affected questions and their dependencies. Source passages remain with the search, procedure and review workers.

The runner matches questions and dependencies across revisions, then reopens each retained citation for every reader. A changed input invalidates its downstream reviews. The [lease and checkpoints](packages/company-brain/src/runs.ts) preserve the request count across compatible revisions and record the reason, time and size of each revision. A change of authority stops automatic continuation. The host checks the final reference and confirms delivery. A revised run cannot reuse a draft approval.

### Background orchestration

The authenticated host can [register a verified run](packages/company-brain/README.md#background-orchestration) for a private assignment or a specific shared goal or work item. The [worker](packages/company-brain/src/background.ts) compares the last verified assignment, group and PDF revisions with the current database records. This lets it pick up multiple edits after downtime without storing another copy of the instructions. The index keeps a stable file ID across revisions within one connection. Deleting the file or resetting the connection breaks that link.

A database lease gives one worker the next attempt. The [host](packages/teams-host/src/access.ts) checks a separate time-limited background policy, assignment ownership or group membership and delegated employee identity before resuming. It uses employee grants for each reader and reserves the application identity for indexing. Workers have no mail, chat history or write adapters. The runner checks the current roster, source access for every reader, purpose and policy before model use. It preserves the existing allowance across revisions. Disputed work waits for a decision. Authority changes stop automatic continuation. A late correction or replacement can leave another update pending.

A refresh advances the research checkpoint. The host receives an opaque watch ID and a status. It must check the latest assignment, audience and evidence again before delivery. Research has no authority to approve an action, send a message, create a draft or report a participant's work as complete.

### Coordinated document actions

The [assignment coordinator](packages/company-brain/src/execution.ts) binds the owner's private assignment revision to a verified plan, ordered organisation-approved document intents and, optionally, one draft or send intent. The authenticated host resolves the real destinations and recipients. The research workers never issue writes. Each file and mail preview is a separate decision.

The [document service](packages/company-brain/src/documents.ts) reopens verified passages and checks every generated finding against a literal quote. It records the pending content, a digest of the Word bytes and an operation identifier. Claiming a write clears the pending text and records an uncertain outcome before dispatch. The [SharePoint connector](packages/company-brain/src/document-drive.ts) refuses a name collision on create and requires a named item and version for whole-file replacement. Reopening compares the byte digest and stable item metadata. An interrupted attempt is reconciled by reading the destination.

The coordinator rechecks each earlier document before advancing. The Outlook proposal includes the verified links and is bound to the document receipts. An edited file, lost access or unconfirmed write stops the chain. A later rejection leaves earlier confirmed files in place. Verify who may read the approved evidence in the destination folder and who may receive the links before enabling this path.

### Outlook draft approval

The [private draft planner](packages/company-brain/src/draft-planning.ts) runs only for an intended Outlook draft or send with verified research and a current authorisation to compose. The host resolves recipients and the approval deadline. A database reservation charges the proposal to the same assignment. The model can decline or propose a subject and body with source references. Only the employee can approve the exact message.

The [approval service](packages/company-brain/README.md#outlook-draft-approval) accepts an exact proposal in the owner's personal chat after checking all stored research steps. The organisation authorises preview, decision, creation and verification independently. A group assignment also requires the original group version, eligible work item, live membership and access to the evidence for every reader. A revised proposal supersedes the old one. A failed pre-dispatch check requires fresh approval.

A transaction locks the assignment, rechecks its version, plan, source selection, evidence keys, decision and expiry, then marks the operation uncertain before calling the connector. No database transaction stays open during the external call. A unique request prevents a second creation. The [Graph connector](packages/company-brain/src/microsoft.ts) searches the mailbox for the unique operation property, checks attachment IDs and reopens the same message version. Verification compares approved recipients, copies, subject, text and draft status. Missing or ambiguous evidence leaves the result uncertain. A later edit leaves the saved message untouched. The connector and hosted Teams delivery still require live verification.

### Outlook send approval

The [private send service](packages/company-brain/README.md#send-an-outlook-email) binds an explicit send objective, independent policy, employee, mailbox and confirmed recipients. Every stored proposal carries its action type. Existing approvals remain draft-only. The database reserves one attempt for the logical request before dispatch. A repeated approval after dispatch only reads the destination.

The Graph adapter sends small messages directly. The employee approves each To, CC and BCC address in a private chat. Recipient roles are part of the saved fingerprint. Reply all derives the visible audience from the original message, excludes the employee’s own mailbox and never reads the original BCC list. A unique opaque header links it to the Sent Items copy. The service checks the sender, recipients, message, attachments and version before confirming the outcome. A missing or ambiguous copy requires reconciliation. A Sent Items receipt establishes sending only. It cannot confirm arrival in the recipient’s inbox.

[Replies, forwards and files](packages/company-brain/README.md#attachments-replies-and-forwarding) use a separate check for the employee’s selected sources and destinations. The host supplies versioned references. The server checks the source message, Reply-To addresses, file permissions and contents before sending. A forward includes the approved plain-text original. Messages containing attachments use an explicit copy with only the reviewed files to prevent implicit forwarding. Binary content stays out of model requests and assignment storage. Reconciliation compares the sent file digests and the parent header of any reply.

[Large attachments](packages/company-brain/README.md#large-outlook-attachments) require independent Outlook draft write permission. The service records a single attempt, creates a draft, then saves its immutable ID. Ordered uploads recheck grants and expiry. The service reads the draft and its attachments back, reopens the selected sources and checks the draft version again before sending. A partial upload may leave a draft that needs manual review. Once dispatch begins, reconciliation targets only the same ID in Sent Items. No automatic retry creates another draft or resubmits the message. Session URLs and bytes stay out of the database.

## Persistent records

The [first implementation](packages/company-brain/README.md#private-assignment-memory) covers private assignment intake, revision history and recovery. PostgreSQL binds each assignment to its organisation, employee and personal chat. A unique opening activity prevents duplicate intake. An edit advances the assignment revision and writes the new instructions together in one transaction. An older worker loses authority to finish when the revision changes.

The current question can wait for consent or a provider. After a check, memory retains references to the cited passages. The service resolves them against the current index and delegated source access on demand. It stores no generated reply or copied passage in assignment memory. Group state and passage approvals use separate tables under the same assignment. The runner stores its questions, dependencies, timing, status, request count and source references under the same retention boundary. Private draft approvals have their own table. The proposed text is cleared on rejection, replacement or dispatch. Operation IDs, fingerprints, decision times and destination versions follow assignment retention.

| Record | Minimum information under retention policy |
|---|---|
| Organisation | Identity domain, grants, policy versions, enabled operations, budgets and retention |
| Assignment | Stable ID, participants, accountable owner, conversations, goal, revision and completion criteria |
| Step | Actor, responsibility, dependencies, input versions, status and verified output |
| Evidence | Source, version, freshness, permitted audience and contribution history |
| Approval | Exact change, approver, authority, policy version, assignment revision, expiry and decision |
| Action receipt | Operation ID, destination, time, outcome, verification evidence and recovery status |

## How an assignment earns completion

Capture the expected result and how to check it before delegating. The planner proposes a step. The service validates the specific operation and arguments, resolves the acting identity and checks current policy. Only the connector executes the authorised operation. A separate check compares the destination record with the agreed result.

Each tool returns `status` (success, warning or error), a safe `summary`, permitted `next_actions` and `artifacts` containing scoped references. On failure, explain the cause where known, when a retry is safe and when to stop. Keep the operation ID stable across retries.

| Observed outcome | What happens next |
|---|---|
| Destination confirms the intended result | Save the receipt. Close the assignment only when every required check passes. |
| Missing permission, capability or approval | Stop the affected step, retain completed work and request only the missing authority or a permitted handoff. |
| Input changed or human edit detected | Preserve the edit, revise affected steps and renew any invalid approval. |
| Response lost after submitting a change | Reconcile against destination evidence. Retry only if absence is established and current authority still permits it. If uncertain, leave the step unresolved. |

## Recovery and offboarding

Persist work before waiting. Check input versions, competing edits and approval validity immediately before a write. Apply connector rate limits, bounded retries and company spending and concurrency limits. Cancellation stops pending steps. Reversing a completed external action requires separate authorisation and verification.

On a role change, recompute entitlements and recheck active assignments. On departure, revoke access and arrange an authorised handoff. On disconnection, stop sync and enforce retention, export and deletion rules across stored and derived records. Audit outcomes without leaking restricted content into logs or notifications.

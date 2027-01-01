# Diraya Teams host

Verifies Teams activities, connects employees to [Company Brain](../company-brain/README.md), and delivers cited chat answers, progress updates and private approvals.

> **Trial status.** Two employees tested shared SharePoint answers in Teams. Test 2 also opened the right PDF page from a new chat reply. The [two-employee check on the chat build, personal source connections and five-second target](../../TEAM.md#employee-source-access-and-response-time) remain open.

For [self-service installation](../../deploy/azure/onboarding.md#automatic-teams-installation), publish or approve the reviewed package first. Use the manifest's `TEAMS_APP_ID` for `teamsManifestId` and its `BOT_APP_ID` for the Microsoft application identity. IT can then request and verify personal installations from setup. The same page covers [provider credentials and the optional free account](../../deploy/azure/onboarding.md#ai-connections).

## Try it

Use Node.js 24, pnpm 10 and Poppler. Install the Company Brain first, because this package links to its source.

```sh
cd packages/company-brain && pnpm install --frozen-lockfile
cd ../teams-host && pnpm install --frozen-lockfile
pnpm demo    # simulated employees asking questions over local HTTP
pnpm check
pnpm test
```

In the demo, Sara can open the supplier agreement and Omar cannot. Both ask about it. Only Sara gets an answer, and Omar's reply gives no hint that the file exists.

## Employee sign-in

An eligible employee can say hello in English or Arabic without starting a document search. For actual work, Diraya uses the employee’s own access in personal or eligible group chats. Employees can search approved Teams channel messages privately. The bot itself runs in personal and group chats.

1. The host verifies the Bot Connector, directory, employee, conversation and text. It checks the current employee session, then [Microsoft’s token service](src/bot-oauth.ts) for a reusable read grant. Graph must identify the same member as the verified Teams activity.
2. Without a usable grant, the host saves the first question for up to ten minutes and sends a [Microsoft OAuth card](src/replies.ts). Teams tries single sign-on using the employee’s existing session. In a group, the card targets only that employee.
3. A silent assertion must pass [signature, audience, tenant, employee, scope and expiry checks](src/entra.ts). The read-only pilot exchanges it with Microsoft’s Bot Token Service. The [private source flow](#private-source-setup) asks for separate access to message history, meetings and email. Keep these scopes off the shared read connection.
4. If Microsoft requires interaction, Teams can show **Sign in with Microsoft**. A verification code or token notification triggers a fresh lookup at Microsoft. The host checks the returned identity and eligibility again before resuming the original question. A button cannot supply a Graph credential. The read-only connection alone cannot grant extra actions.

[PostgreSQL](src/signins.ts) allows one open prompt per employee and chat. While sign-in is pending the employee may need to resend a second question. A duplicate callback cannot start the saved question again. A lost card receipt keeps the original prompt valid. If the token exchange response is lost, Diraya checks Microsoft’s token store for the same sender. It verifies the returned identity with Graph. A missing grant leaves the question available for the Microsoft button. Temporary verification failures also leave it pending. A mismatched identity closes the prompt. Question text is cleared on completion or terminal failure. Expired rows cannot be resumed and are removed at the next sign-in request. A process crash after consuming a prompt but before answering may require a new question.

On the shared read-only host, [internal checks](src/deployment.ts) verify the employee selection, current organisation revision and sender session. For group questions, the assignment version and selected readers are checked throughout the turn. Diraya checks directory membership at sign-in, on receipt, before delegated file reads, before model calls and before delivery. The live Teams roster must match the saved audience. A numbered question counts only currently visible findings and rechecks the selected page after the roster lookup. Personal retrieval checks live membership before issuing a delegated read. A read-only host can compare named-chat consent metadata internally. Workers and organisations with external actions or background access keep live directory checks throughout. The [offline comparison](test/signin.test.ts) counts directory, roster and file requests separately.

For shared file checks, the application remembers the Teams sender ID from a successful read-only sign-in for the lifetime of this organisation's host. If a teammate goes idle and the local grant expires, the application requests that reader's grant from Microsoft again. It verifies the Graph user and current eligibility before using the file. Losing permission, a wrong identity or missing access blocks disclosure. After a host restart each participant may need to interact with Diraya again. This does not authorise background access or message search.

The baseline Teams file and group grant stays in process memory. [Personal sources](#employee-connection-setup) have separate encrypted renewal credentials. Microsoft may retain delegated grants in its [Bot Framework Token Store](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/authentication/bot-sso-overview). Exclude sign-in links, codes, tokens and message bodies from logs. The application grant for metadata and sync never substitutes for employee access. Offline watches have their own consent.

## Run it with the Company Brain

These settings describe a single organisation. For a shared host, [register each directory](../../deploy/azure/tenants.md) and scope the settings per organisation. Use `/admin/sign-in?tenant=<directory-guid>` to start admin sign-in. The callback remains `/admin/sign-in`. [Routing](src/routing.ts) selects one host and preserves the normal authentication checks.

[createHost](src/production.ts) is the module that the [application and worker](../company-brain/README.md#start-the-application-and-worker) load through [host.mjs](../company-brain/host.mjs). Teams messages arrive at `POST /api/teams`.

1. Run the Company Brain's `pnpm db:migrate`, then `pnpm db:migrate` in this package with the same migration credential. Give the runtime role select, insert, update and delete on `teams_sign_ins`, `teams_deliveries` and `teams_boards`. Grant select, insert and update on `teams_personal_choices`. Reapply the [runtime grants](../../deploy/azure/runtime-grants.sql) after upgrading.
2. Supply the Company Brain's settings and the ones below through the hosting environment. Never put them in the repository.

| Setting | Value |
|---|---|
| `DIRAYA_TENANT_ID` | Entra directory ID. It must match the organisation profile. |
| `DIRAYA_BOT_TENANT_ID` | Optional home directory for Bot Connector delivery. Defaults to the customer directory. |
| `DIRAYA_APP_ID`, `DIRAYA_APP_SECRET` | The app registration used by the bot, and its client secret |
| `DIRAYA_TEAMS_OAUTH_CONNECTION` | Existing Azure Bot OAuth connection name, default `Diraya`. Use letters, digits, hyphens or underscores, up to 64 characters. |
| `DIRAYA_EMPLOYEES` | Comma-separated Entra object IDs of the employees who may use Diraya |
| `DIRAYA_RETENTION_DAYS` | Days to keep an assignment, or `none` |
| `DIRAYA_MODEL_PROVIDER`, `DIRAYA_MODEL`, `DIRAYA_MODEL_API_KEY` | `gemini` or `openai`, the approved model and its key |

3. In Entra, set the Application ID URI to `api://botid-<app ID>` with the scope `access_as_user`, pre-authorise the Teams clients, and set `requestedAccessTokenVersion` to 2. Grant admin consent for delegated `Files.Read.All`. The sync worker also needs an **application** permission. Microsoft lists [`Files.Read.All`](https://learn.microsoft.com/graph/api/driveitem-delta) as the least privileged one for following library changes. It covers every library in the organisation, so an administrator must decide on it.
4. Point the Azure Bot at `/api/teams` and follow [Microsoft’s Teams SSO setup](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/authentication/bot-sso-register-aad). Register `https://token.botframework.com/.auth/web/redirect` as a Web redirect. Create a named Entra v2 OAuth connection on the bot using the approved registration, a specifically authorised credential and the correct tenant. Use the exact Application ID URI as its token exchange URL. Confirm that the manifest's `webApplicationInfo` matches it and `validDomains` includes `token.botframework.com`.
5. For this read-only pilot use delegated `User.Read Files.Read.All`. Include `Chat.ReadBasic` only for approved group membership checks. Confirm the administrator has consented to the required delegated permissions, test the connection and test both the silent and interactive paths with a real employee. A successful admin sign-in or app installation alone cannot establish this.

The application and the worker each share one restricted pool with Company Brain. [Azure setup and smoke tests](../../deploy/azure/README.md) cover both images.

## Source administration

Set `DIRAYA_ADMIN_ORIGIN` to the exact public HTTPS origin without a trailing slash and `DIRAYA_SOURCE_ADMINS` to a comma-separated list of permitted Entra object IDs. Supply both to the application or omit both to disable browser administration. Register `<origin>/admin/sign-in` as a Web redirect. Open it in a browser to start the administrator flow.

The [server](src/admin.ts) uses a single-use state, nonce and PKCE, checks the signed ID token and administrator list, and keeps Graph access tokens in process memory. The browser receives an opaque, secure HTTP-only cookie. Sessions end when the token expires, after at most one hour, at the next sign-in for that admin or on restart. Use one replica. Each page load and submission checks the delegated subject. A profile change requires a fresh deployment.

At `/admin/sources`, the administrator can select only registered SharePoint libraries that both their account and the service can access. The worker polls committed changes.

### Private source setup

1. In a self-service organisation, open **Organisation settings → Work settings → Private search**. Choose only the sources employees may connect. These settings start off. Group collaboration and private message search have separate controls.
2. Save the settings. In **Manage sources**, choose **Configure** for each approved source, select its resources and save. Removing a resource or disconnecting a source blocks future use of its evidence. The page shows the organisation's choices. It cannot confirm an employee's consent.
3. Send a message in the **private** Teams chat. A new employee gets an introduction and can continue with the original question. To review sources, ask in ordinary language or select **Connect sources** or **ربط المصادر** on the welcome message. The button opens the current choices. Every source starts off. The choices card expires after 30 minutes. Open it again for a fresh card. Select the sources you want, press **Save choices** and use the provider buttons. Complete sign-in using the same Microsoft work account. A saved preference alone grants no access. Use **Connect sources** again to reconnect or **Turn all off**. Company document search still works with every personal source off.
4. Ask a question whose answer appears in one approved message. Verify the citation opens the original post, reply or email. Check that an employee without access cannot retrieve that evidence. Disable the source and repeat. No message bodies enter the shared company index.

| Source and platform tool | Administrator choice | Employee access |
|---|---|---|
| Teams chats · `teams` | Check **Allow employees to search their own Teams chats** and select the corresponding resource in Manage sources. For a smaller scope, leave that box off and add named chat links. | `Chat.Read` under the employee's own identity |
| Teams meetings · `teamsMeetings` | Allow each employee’s Teams meetings and available attendance reports, then select that resource in Manage sources. | Delegated [`Calendars.ReadBasic`](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview?view=graph-rest-1.0), [`OnlineMeetings.Read`](https://learn.microsoft.com/en-us/graph/api/onlinemeeting-get?view=graph-rest-1.0) and [`OnlineMeetingArtifact.Read.All`](https://learn.microsoft.com/en-us/graph/api/meetingattendancereport-list) |
| Teams channels · `teamsChannels` | Add the Teams channel link and a display name. The link must identify both the team and the channel. Select each allowed channel separately. | Delegated `ChannelMessage.Read.All`, filtered to approved channels |
| Outlook · `outlook` | Allow each employee's own mailbox and select it in Manage sources. | `Mail.Read` for search |
| Gmail · `gmail` | Allow each employee's own mailbox and enter the approved Google Workspace domain. | A verified Google account in that domain with `gmail.readonly` |
| Slack · `slack` | Copy public channel addresses from `app.slack.com/client` in a single approved workspace. | A user grant for `search:read.public` in that workspace |
| GitHub · `github` | Add up to five repository links, then select each one in Manage sources. | The employee’s own GitHub account through a GitHub App with read-only permissions |

Meeting chat messages require **both** the employee’s own Teams chats and Teams meetings. Enable both for the organisation and opt in to both as the employee. A named chat selection stays limited to the listed chats. The model distinguishes a date discussed in chat from the scheduled time of the meeting itself.

When the question identifies a meeting, group or person, the [chat reader](../company-brain/src/messages.ts) resolves the employee's own words against [delegated chat metadata](https://learn.microsoft.com/en-us/graph/api/chat-list?view=graph-rest-1.0). A single matching title or a unique peer display name in the same tenant is required. Diraya can check ten pages of 50 direct chat records. An incomplete directory result or multiple matches stop the lookup. When the administrator limits chats by ID, only those IDs can be checked. Diraya ranks up to three pages of 50 recent [messages](https://learn.microsoft.com/en-us/graph/api/chat-list-messages?view=graph-rest-1.0) in that conversation and reopens the original posts before using the evidence. Topic-only queries across personal chats still need Microsoft Search. If Microsoft denies a search, the employee can clarify which conversation they mean. Diraya never expands a refused search into a scan of all chats.

The [calendar reader](../company-brain/src/meetings.ts) looks up to 30 days back or ahead in the employee’s default calendar and reads up to three pages of 1,000 events. A report too large for a complete list can supply times and counts. Diraya withholds partial lists of names. A recent search selects up to three events. The next or latest lookup selects one unambiguous event. The citation opens the scheduled calendar item. Calendar invitations establish scheduled times only. Actual start, end and recorded participant names require [organiser reports](https://learn.microsoft.com/en-us/graph/cloud-communications-online-meeting-artifacts) after the meeting. A restarted call can have up to three separate, non-overlapping sessions in one calendar occurrence. Diraya reports each session separately. Missing names, overlapping sessions or incomplete reports cannot establish a complete roster. [Graph excludes channel meetings](https://learn.microsoft.com/en-us/graph/api/meetingattendancereport-get?view=graph-rest-1.0) from that report endpoint. No meeting recordings or transcripts are read.

For one unambiguous schedule question, Diraya can format the start and end in UTC from one complete event. The model checks the result against the question and evidence before delivery. A negative [organiser flag](https://learn.microsoft.com/en-us/graph/api/resources/event?view=graph-rest-1.0) stops an attendance read early. A positive flag still requires delegated report access. See the [live test and remaining gaps](../../TEAM.md#live-calendar-test--31-december-2026).

For Outlook and Gmail, the interpreter can distinguish the employee’s inbox, sent mail and general mail search in either language. The [mail filter](../company-brain/src/mail-search.ts) ranks up to 30 candidates using the question and mailbox metadata. It opens at most six messages. A citation needs a verified original in the requested folder. A changed version or lost access blocks the answer. Gmail access is read-only.

The platform profile controls which options appear. Gmail, Slack and GitHub also require configured provider clients. If a client becomes unavailable, the administrator can retain or remove its saved choices. New choices for that provider are blocked until the connection returns.

[Microsoft Search](https://learn.microsoft.com/en-us/graph/search-concept-chat-messages) supplies candidate identifiers. Diraya checks up to four pages of 25 results when early hits fall outside approved resources. It balances up to six original posts across matching conversations and channels before verifying them with the employee’s token. A [channel message or reply](https://learn.microsoft.com/en-us/graph/api/chatmessage-get?view=graph-rest-1.0) must match the approved team, channel and parent thread. Missing identifiers can limit results. Diraya rechecks the original text and version before returning an answer.

## Teams assignments

For self-service organisations, use [Work settings](../../deploy/azure/onboarding.md#work-settings) in the website. The platform derives the versioned policy from the approved directory and destinations. Each employee grants or withdraws offline research access privately in Teams. The environment configuration below applies to operator-managed installations.

Use the same versioned `DIRAYA_TEAMS_POLICY` JSON object for the application and worker. Without it, the host retains private SharePoint research. The [validator](src/permissions.ts) rejects unknown fields. Configure actual tenant IDs and destinations outside Git. Change `revision` with every policy change and restart both roles. Pending write requests depend on that revision and the original destination.

| Field | Operator decision |
|---|---|
| `revision` | Required nonempty policy identifier |
| `autoGroups` | Set to `true` to let eligible employees use existing Teams groups where Diraya is present. New organisation setup selects this by default. Existing configurations keep their saved scope. |
| `groups` | Optional named destinations, each with a short `key`, exact chat `id`, unique `label` and optional `backup` employee object ID for takeover and escalation |
| `people` | Optional employee `id` and unique `label` pairs for cards. Otherwise preview cards use current Graph display names when available, with the verified ID as a fallback |
| `personalChats`, `chats` | Use `personalChats: true` for the employee's own chats or supply named `chats` with `id` and `label`. The two modes are mutually exclusive. The reserved resource `employee-chats` cannot be entered as a chat ID. |
| `teamsMeetings` | Set to `true` to offer the employee's meetings and available attendance reports. This uses the per-employee resource `me` independently of either mailbox. |
| `channels` | Teams channels with a unique `label` and `id` in `<team-guid>:<channel-id>` form |
| `outlook` | Set to `true` to allow the employee's own Outlook mailbox |
| `gmail`, `gmailDomain` | Set `gmail` to `true` with the exact lower-case Google Workspace domain. Both mailbox providers use the per-employee resource `me`. |
| `slack` | Approved public channels with a unique `label` and `id` in `<workspace-id>:<channel-id>` form. Use one workspace. |
| `github` | Up to five repositories with a unique `label` and `id` in lower-case `<owner>/<name>` form |
| `shareMail` | Optional explicit permission to offer Outlook excerpt sharing. Requires Outlook search and an approved group. Leave off until the organisation permits this disclosure |
| `actions` | Private routes with a unique `key`, approved employee IDs in `actors`, an approval window in `minutes` from assignment creation and `documents`, `mail` or both |
| `background` | Approved employee IDs in `actors` and a UTC ISO timestamp in `until`. Omit unless assignment polling and offline access are configured |

The organisation profile sets the operation and cost limits. Enable `read`, `generate` and `limits.allowIntake` for assignments. Enable the specific `limits.tools` allowed for research. The available tools include `search`, `review`, `procedure` when a governed procedure source exists, `teams`, `teamsChannels`, `teamsMeetings`, `outlook`, `gmail`, `slack` and `github`. The planner still checks each capability against the current evidence. Positive `maxReplans` enables clarification and replanning. The profile controls specialist coordination with `allowSpecialistHelp`. Configure the provider, budgets and concurrency before testing.

### Employee and group access

The sign-in broker requests delegated `Files.Read.All`. For [group membership](https://learn.microsoft.com/en-us/graph/api/chat-list-members?view=graph-rest-1.0) it requests `Chat.ReadBasic`. A separate Microsoft connection checks `User.Read` and requests only the private sources the employee selects. Authorised mail actions offer a separate choice for `Mail.ReadWrite` for drafts or `Mail.Send` for sending. Word routes add `Files.ReadWrite.All`. Review these scopes with the tenant administrator. Verify [Teams SSO](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/authentication/bot-sso-overview) with both employees before the group run.

1. Select the authorised library in `/admin/sources`. Use [private source setup](#private-source-setup) only when message search is required.
2. Start an assignment in a personal chat. Use `/resume` in that same chat to reopen the most recent available assignment. With group collaboration enabled, mention Diraya in the destination group and ask “Where are we?” or “وين وصلنا؟” Within ten minutes, ask in your own words to share your assignment from your private chat. If more than one recent group is available, pick the intended group using the buttons. The shortcuts `/work` and `/share` still work. The preview shows the objective, destination and current people. Named groups also support `/share <group-key>`. Confirm privately. No prior private conversation is copied to the group.
3. Mention Diraya and ask “Any updates?” or “وريني آخر المستجدات”. Each request gets a new chat reply with the current progress. To change a task, say “update work” or “تحديث العمل” and choose the change in the form. After a restart, each reader may need to mention Diraya once so the service can verify their own file access.
4. Use `/run` for the overall goal or sole item, or `/run <number>` for a specific task. The service enforces dependencies. The lead can use `/pause`, `/resume`, `/handoff <employee-object-id>` and `/cancel`. Only the configured backup can use `/takeover`. Group commands use the latest shared assignment in that chat. Check the current assignment before changing it.
5. After using `/work` in one eligible group, send `/contribute <question>` privately to preview a cited passage. Use `/contribute <group-key> <question>` for an explicit choice. When specifically enabled, `/mail <group-key> <search phrase> | <exact excerpt>` requires one matching email and a separate private confirmation. Ask “show shared sources” or “اعرض المصادر المشتركة” in the group for the approved passages. Ask “What does the first source say about the deadline?” or “حسب المصدر الأول، متى الموعد؟” to focus on one visible finding. You can also use `/ask <finding-number> <question>` or `/withdraw <finding-number>` to withdraw your own. Current access is checked again when reading a finding. Changing consent blocks future disclosure. Previously delivered copies and client history cannot be recalled by this check.

For direct PDF links the reply includes the page number in the label and adds a [page hint](https://helpx.adobe.com/ca/acrobat/kb/link-html-pdf-page-acrobat.html) to the URL. Verify which page opens in the organisation’s Teams and SharePoint clients. The label remains available if a viewer ignores the hint.

### Actions and recovery

For new Outlook mail, ask in a private chat in English or Arabic. Connect Outlook with the optional draft or send permission. When the agent recognises a request to save a draft or send a message, the [recipient picker](src/mail-choice.ts) shows only the organisation’s matching mail-only routes for that employee. Choose one within five minutes or the shorter route window. The choice opens a preview. Check the addresses and content before approving. A changed grant, route, conversation or expired choice blocks the request. A plain mail search never grants permission to send.

The `/do <route-key> <assignment>` shortcut also works in a personal chat, including for combined document and mail routes. Each document specifies an approved `drive`, `folder` ID, new `.docx` file `name` and `title`. A mail route specifies `action` (`outlook_draft` or `outlook_send`), `to` and optional `cc` and `bcc` arrays. This host exposes new messages and new documents. No free-form destination, thread or attachment selection is accepted. The employee reviews each step. The coordinator verifies the created document, Outlook draft or Sent Items copy before reporting it. Never replay an uncertain write to test recovery.

For watched research, configure `workers.assignmentsMs` at or above 1000 and a positive replan allowance. Supply `DIRAYA_BACKGROUND_GRANTS` only to the worker through its secret store. Its JSON keys must exactly match the policy's background employee IDs. Each value is that employee's separately consented offline refresh credential for this application. The worker requests `User.Read`, `Files.Read.All` and, for group work, `Chat.ReadBasic`. The employee ID returned by Graph must match. Every group reader needs a valid separate grant. Renew the secret under the organisation's credential policy. Rotated grants are retained in memory during the process lifetime. Missing, mismatched or revoked access cannot fall back to the indexing identity.

Choose **Watch changes** on a verified research result. This stores a checkpoint for the current employee, assignment and plan. Polling handles changed instructions and cited PDF revisions, recovers expired leases and rechecks prior evidence. It cannot approve actions or refresh private message evidence. Reopen the result in Teams with `/resume` privately or `/run` in the group. Use **Stop watching** for one watch or `/stop` for all your watches in the current conversation.

A Teams HTTP acknowledgement confirms receipt. The host tracks work through graceful shutdown. A hard crash before assignment intake commits can still require resubmission. After a saved checkpoint, use the existing assignment and verify any pending destination. An ambiguous failure or changed authority can stop the watch and require a fresh foreground run and opt-in.

## What the simulated demo does with a message

The demo uses the earlier `teamsHost(...)` handler, which runs without sign-in.


1. **Verify the caller.** [auth.ts](src/auth.ts) follows Microsoft's [Bot Connector rules](https://learn.microsoft.com/azure/bot-service/rest-api/bot-framework-rest-connector-authentication): signature, issuer, audience, expiry, Teams endorsement and service URL. There is no switch to turn this off.
2. **Identify the employee.** [activity.ts](src/activity.ts) requires the configured organisation and uses the Entra object ID. Names and email addresses are never used as identity.
3. **Save, then acknowledge.** [host.ts](src/host.ts) stores the question as a private assignment before returning 200. If saving fails it returns 500 so that the message can be redelivered.
4. **Answer once.** A row in [teams_replies](schema.sql) stops a redelivered message from being answered again.
5. **Recheck and reply.** Eligibility and the assignment revision are checked again after the model finishes. Delivery is recorded only when Teams returns a message ID.

### Automatic retry

`teamsHost(...)` also returns `retry()`, which finishes questions left behind by a crash or an outage. Run it with `runRetries(retry, signal)` in a long-lived process. It makes one pass at startup and then one every 30 seconds.

- A question gets up to three attempts, about one and five minutes apart after a failure and six minutes after a crash. Each attempt can use the organisation's model budget again. After the first failure the employee is told about the delay. After the last one they are asked to try again later.
- Every attempt uses current access. Questions from a disabled employee, about a withdrawn source, or more than a day old are not answered.
- The host records `sending` before it contacts Teams. If a crash or lost response hides the outcome, the reply is marked `unconfirmed` and never sent again. The employee may therefore miss a reply, but does not get it twice. Watch the `unconfirmed` and `gave_up` events.

Each message starts a separate assignment. Follow-up questions do not carry earlier context.

## Use the handler on its own

Apply [schema.sql](schema.sql) after both Company Brain scripts. `teamsHost(...)` returns `handle`, a web-standard `(Request) => Promise<Response>` function, and `retry`. The handler can be a Next.js route or run through `serve(...)`. The deployment supplies

- `keys: connectorKeys()` and `send: connector({ appId, tenant, secret })`, with the secret read from a managed store
- `eligible`, a live check that this employee may use Diraya
- `brain`, built with `questionPolicy(...)`. Run the sync worker separately with its own policy.
- `allowText`, the organisation's content rules. `withoutCredentials` catches obvious keys and passwords only.
- `retentionDays` from the organisation's policy
- `background`, which keeps work running after the response, such as `after` in Next.js

## App package

[manifest.json](manifest/manifest.json) offers Diraya in personal chats and group chats and enables silent sign-in. Set `TEAMS_APP_ID`, `BOT_APP_ID`, `DIRAYA_WEBSITE_URL`, `DIRAYA_PRIVACY_URL` and `DIRAYA_TERMS_URL`, then run `pnpm run package` to write `dist/diraya.zip`.

## Private source test coverage

On 31 December 2026, the [admin](test/admin.test.ts), [onboarding](test/enrol.test.ts) and [employee OAuth](test/source-connections.test.ts) suites passed 32 offline checks. They include migration of saved choices, independent meeting consent and refusal when any required scope is missing. The production and source management suites passed 27 checks with eight source entries. One [Chrome test](../web/setup.spec.ts) passed for independent meeting selection in English and in Arabic at 320 pixels. Live Microsoft meeting consent, retrieval and withdrawal still need verification.

The [admin](test/admin.test.ts) and [onboarding](test/enrol.test.ts) tests passed 22 checks using controlled identity and directory responses. They cover default-off access, named and personal chat modes, approval boundaries across tenants, Google Workspace validation, public Slack channels from one workspace and retaining or removing unavailable integrations. The [Company Brain channel test](../company-brain/test/operations.test.ts) exercises approved post and reply citations, mismatched IDs, source changes and access withdrawal through simulated Graph responses. A revoked grant during generation returns `insufficient_evidence`.

The [production](../company-brain/test/production.test.ts) and [source management](../company-brain/test/sources.test.ts) suites passed 27 checks after the expected source count changed from six to seven. The production web build passed. Four [focused Chromium tests](../web/setup.spec.ts) passed, including the personal chats switch, preservation of unavailable settings and removal on a 320-pixel Arabic screen.

The [Teams integration checks](test/signin.test.ts) follow each of six source types from a private question to a new cited reply. They check that a post withdrawn during final verification stays hidden. The provider calls in these tests are simulated.

A live trial verified retrieval from one named Teams chat. Full live acceptance for the new sources remains open. Test two employees with different access, private opt-in and withdrawal, receipt of a real citation, and the absence of private evidence in shared responses.

## Remaining acceptance checks

- Retest chat delivery with both employees active after restart. Verify the link, the page it opens, the absence of private excerpts in group replies and the time taken for every answer. Repeat after one employee has been idle for 12 minutes.
- Production usage reporting and live verification of consent renewal remain open.

### Employee connection setup

Use one self-service application replica for the pilot. A first private message introduces Deraya and offers **Connect sources**. A question continues through sign-in. Only a verified, saved connection triggers a private confirmation. A sign-in link expires after five minutes and must be reopened if the app restarts during sign-in.

After the upgrade, employees with old in-memory grants must connect once. The foreground service uses the existing protected setup key to encrypt each renewal credential in the tenant database. The binding includes the directory, audience and source policy version, employee, app, provider and selected sources. Keep that key stable across deployments. Short-lived Microsoft and Google access tokens stay in memory. A [Microsoft refresh](https://learn.microsoft.com/en-us/entra/identity-platform/refresh-tokens) rechecks the account and requested scopes. Google requires [offline access](https://developers.google.com/identity/protocols/oauth2/web-server) and a verified Workspace identity. Slack uses the employee’s [rotating credential](https://docs.slack.dev/authentication/using-token-rotation/) or an encrypted user token for apps without expiry. The personal connection never grants background research.

Restarts, unchanged choices and unrelated settings edits preserve access. Adding Gmail keeps the same Microsoft choices connected. Changing Microsoft choices requires fresh Microsoft consent. Changes to the organisation’s audience or private access policy invalidate the old binding. A provider can require sign-in again. **Turn all off** clears the stored credentials, including during renewal. Provider-side revocation is separate.

1. Reapply [the Teams schema](schema.sql) in each existing tenant database before starting the updated application and worker. The migration adds the encrypted connections column, allows the GitHub choice and preserves saved choices. Older rows start with no renewal credentials. Leave the closed pgvector template empty. [New tenant provisioning](../company-brain/src/provision.ts) installs the schema after cloning it. Apply the [runtime grants](../../deploy/azure/runtime-grants.sql) and the [tenant constraint](../../deploy/azure/bind-tenant.sql) for each populated directory. Verify the restricted role can select, insert and update `teams_personal_choices`. The table holds preferences, single-use prompt state and encrypted credentials. Keep the column and backups private. Never log its contents.
2. Register the HTTPS web callback at `DIRAYA_ADMIN_ORIGIN` plus `/setup/sources/microsoft` for the existing work application. Use [Microsoft’s authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow). Each connection first verifies the original employee and tenant. The Teams bot keeps its baseline file and group membership scopes. Select the delegated search permissions needed for the enabled tools in the table above. **Connect Microsoft** requests the selected read scopes and `offline_access` for renewal. The Microsoft ownership check before Gmail, Slack or GitHub asks only for identity and `User.Read`. A separate button can request any permitted mail action scopes. Every proposed draft or send still needs private approval.
3. For Gmail, supply `DIRAYA_GMAIL_CLIENT_ID` and `DIRAYA_GMAIL_CLIENT_SECRET` through the application secret store. Register `/setup/sources/google` on the same origin. Leave both values unset until Workspace and AI processing approvals are in place. The [read-only Gmail scope](https://developers.google.com/workspace/gmail/api/auth/scopes) and [verified Workspace domain](https://developers.google.com/identity/openid-connect/openid-connect) are required. Google website sign-in credentials do not enable Gmail.
4. For Slack, supply `DIRAYA_SLACK_CLIENT_ID` and `DIRAYA_SLACK_CLIENT_SECRET` through the application secret store when the workspace and app are approved for [Real-time Search](https://docs.slack.dev/reference/methods/assistant.search.context/). Register `/setup/sources/slack` on the same origin. The [user grant](https://docs.slack.dev/authentication/installing-with-oauth/) must match the configured workspace and the user returned by Slack. This release excludes private Slack channels, direct messages and file downloads.
5. For GitHub, [register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app). Give it only the repository permissions **Contents**, **Issues**, **Pull requests** and **Metadata**, each set to **Read-only**. Keep user token expiration on and turn webhooks off. Register `/setup/sources/github` on the same origin as the callback. Install the app on the approved repositories. Supply `DIRAYA_GITHUB_CLIENT_ID` and `DIRAYA_GITHUB_CLIENT_SECRET` through the application secret store. An OAuth app cannot be used because its scopes allow writing. Diraya refuses a connection if an installation the employee can see has any write permission. Each [user token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) lasts up to eight hours and is renewed with a [single-use refresh token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens). Any GitHub account the employee controls can be linked. GitHub decides what it can open.
6. Keep authorization codes and ticket parameters out of proxy and access logs. Sign-in links expire in five minutes. Test the private choice card in both languages. Skip it and verify the employee can still ask about approved company files. Save a single choice, verify its source link, then use **Turn all off** while another lookup is running. The late result must stay private. Check that adding a source from a different provider preserves the existing connection. Restart the application and verify the next answer without another sign-in. Provider-side consent can also be revoked in the provider’s own access settings.

See the [employee sign-in checks](test/source-connections.test.ts). The isolated tests use signed test identities. Live provider approval, access withdrawal and message retrieval remain release checks.

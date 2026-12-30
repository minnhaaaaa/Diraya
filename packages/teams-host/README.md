# Diraya Teams host

Verifies Teams activities, connects employees to [Company Brain](../company-brain/README.md), and delivers cited answers, shared boards and private approvals.

> **Integration status.** [Controlled checks](../../TEAM.md#production-orchestration-in-teams) exercise production code with simulated Microsoft and model replies. Live Microsoft 365 acceptance is pending.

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

An eligible employee can say hello in English or Arabic without starting a document search. For actual work, Diraya uses the employee’s own access in personal or eligible group chats. Teams channels remain unsupported.

1. The host verifies the Bot Connector, directory, employee, conversation and text. It checks the current employee session, then [Microsoft’s token service](src/bot-oauth.ts) for a reusable read grant. Graph must identify the same member as the verified Teams activity.
2. Without a usable grant, the host saves the first question for up to ten minutes and sends a [Microsoft OAuth card](src/replies.ts). Teams tries single sign-on using the employee’s existing session. In a group, the card targets only that employee.
3. A silent assertion must pass [signature, audience, tenant, employee, scope and expiry checks](src/entra.ts). The read-only pilot exchanges it with Microsoft’s Bot Token Service. Extra delegated scopes for mail, history or writes still use [on-behalf-of exchange](https://learn.microsoft.com/entra/identity-platform/v2-oauth2-on-behalf-of-flow) for the specific employee. Keep these scopes off the shared read connection.
4. If Microsoft requires interaction, Teams can show **Sign in with Microsoft**. A verification code or token notification triggers a fresh lookup at Microsoft. The host checks the returned identity and eligibility again before resuming the original question. A button cannot supply a Graph credential. The read-only connection alone cannot grant extra actions.

[PostgreSQL](src/signins.ts) allows one open prompt per employee and chat. While sign-in is pending the employee may need to resend a second question. A duplicate callback cannot start the saved question again. A lost card receipt keeps the original prompt valid. If the token exchange response is lost, Diraya checks Microsoft’s token store for the same sender. It verifies the returned identity with Graph. A missing grant leaves the question available for the Microsoft button. Temporary verification failures also leave it pending. A mismatched identity closes the prompt. Question text is cleared on completion or terminal failure. Expired rows cannot be resumed and are removed at the next sign-in request. A process crash after consuming a prompt but before answering may require a new question.

On the shared read-only host, [internal checks](src/deployment.ts) verify the employee selection, current organisation revision and sender session. For group questions, the assignment version and selected readers are checked throughout the turn. Diraya checks directory membership at sign-in, on receipt, before delegated file reads, before model calls and before delivery. The live Teams roster must match the saved audience. A numbered question counts only currently visible findings and rechecks the selected page after the roster lookup. Workers and organisations with message search, external actions or background access keep live directory checks throughout. The [offline comparison](test/signin.test.ts) counts directory, roster and file requests separately.

For shared file checks, the application remembers the Teams sender ID from a successful read-only sign-in for the lifetime of this organisation's host. If a teammate goes idle and the local grant expires, the application requests that reader's grant from Microsoft again. It verifies the Graph user and current eligibility before using the file. Losing permission, a wrong identity or missing access blocks disclosure. After a host restart each participant may need to interact with Diraya again. This does not authorise background access or message search.

Diraya holds employee tokens in process memory. Microsoft may retain delegated grants in its [Bot Framework Token Store](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/authentication/bot-sso-overview). Exclude sign-in links, codes, tokens and message bodies from logs. The application grant for metadata and sync never substitutes for employee access. Offline watches have their own consent.

## Run it with the Company Brain

These settings describe a single organisation. For a shared host, [register each directory](../../deploy/azure/tenants.md) and scope the settings per organisation. Use `/admin/sign-in?tenant=<directory-guid>` to start admin sign-in. The callback remains `/admin/sign-in`. [Routing](src/routing.ts) selects one host and preserves the normal authentication checks.

[createHost](src/production.ts) is the module that the [application and worker](../company-brain/README.md#start-the-application-and-worker) load through [host.mjs](../company-brain/host.mjs). Teams messages arrive at `POST /api/teams`.

1. Run the Company Brain's `pnpm db:migrate`, then `pnpm db:migrate` in this package with the same migration credential. Give the runtime role select, insert, update and delete on `teams_sign_ins`, `teams_deliveries` and `teams_boards`. Reapply the [runtime grants](../../deploy/azure/runtime-grants.sql) after upgrading.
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

At `/admin/sources`, only registered SharePoint libraries visible to the signed-in administrator and the service are selectable. The worker polls committed changes. When the policy enables Outlook or Teams, admins can independently select the personal mailbox option and individual registered chats. These options do not establish employee consent. Live consent and withdrawal checks in the Microsoft 365 trial are pending.

## Teams assignments

For self-service organisations, use [Work settings](../../deploy/azure/onboarding.md#work-settings) in the website. The platform derives the versioned policy from the approved directory and destinations. Each employee grants or withdraws offline research access privately in Teams. The environment configuration below applies to operator-managed installations.

Use the same versioned `DIRAYA_TEAMS_POLICY` JSON object for the application and worker. Without it, the host retains private SharePoint research. The [validator](src/permissions.ts) rejects unknown fields. Configure actual tenant IDs and destinations outside Git. Change `revision` with every policy change and restart both roles. Pending write requests depend on that revision and the original destination.

| Field | Operator decision |
|---|---|
| `revision` | Required nonempty policy identifier |
| `autoGroups` | Set to `true` to let eligible employees use existing Teams groups where Diraya is present. New organisation setup selects this by default. Existing configurations keep their saved scope. |
| `groups` | Optional named destinations, each with a short `key`, exact chat `id`, unique `label` and optional `backup` employee object ID for takeover and escalation |
| `people` | Optional employee `id` and unique `label` pairs for cards. Otherwise preview cards use current Graph display names when available, with the verified ID as a fallback |
| `outlook`, `chats` | Enable the employee's own Outlook mailbox with `true` and register allowed Teams history by `id` and `label`. Group sharing and chat search are separate choices |
| `shareMail` | Optional explicit permission to offer Outlook excerpt sharing. Requires Outlook search and an approved group. Leave off until the organisation permits this disclosure |
| `actions` | Private routes with a unique `key`, approved employee IDs in `actors`, an approval window in `minutes` from assignment creation and `documents`, `mail` or both |
| `background` | Approved employee IDs in `actors` and a UTC ISO timestamp in `until`. Omit unless assignment polling and offline access are configured |

The organisation profile sets the operation and cost limits. Enable `read`, `generate` and `limits.allowIntake` for assignments. Enable the specific `limits.tools` allowed for research. The available tools include `search`, `review`, `procedure` when a governed procedure source exists, `teams` and `outlook`. The planner still checks each capability against the current evidence. Positive `maxReplans` enables clarification and replanning. The profile controls specialist coordination with `allowSpecialistHelp`. Configure the provider, budgets and concurrency before testing.

### Employee and group access

The sign-in broker requests delegated `Files.Read.All`. For [group membership](https://learn.microsoft.com/en-us/graph/api/chat-list-members?view=graph-rest-1.0) it requests `Chat.ReadBasic`, or `Chat.Read` when [chat search](https://learn.microsoft.com/en-us/graph/search-concept-chat-messages) is configured. Outlook uses `Mail.Read` or `Mail.ReadWrite` for permitted draft creators. Only approved senders request `Mail.Send`. Mail routes add `User.Read` for mailbox verification and Word routes add `Files.ReadWrite.All`. Review these scopes with the tenant administrator. Verify [Teams SSO](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/authentication/bot-sso-overview) with both employees before the group run.

1. Sign in at `/admin/sources` and select the authorised library, Outlook and individual history chats independently. The Outlook selection `me` always means the signed-in employee. Message search retrieves and reopens records through Graph. Private records never enter the shared company index.
2. Start an assignment in a personal chat. Use `/resume` in that same chat to reopen the most recent available assignment. With group collaboration enabled, mention Diraya in the destination group with `/work`, then send `/share` in private within ten minutes. If more than one group is available, use the key shown for the intended group. The preview shows the objective, destination and current people. Named groups also support `/share <group-key>`. Confirm privately. No prior private conversation is copied to the group.
3. Mention Diraya in the approved group with `/work` to open or refresh the most recently updated board. A verified bot receipt identifies the card for subsequent edits. The forms support work items, blockers, corrections, decisions and progress. Ask a question in the group for a shared answer. Each reader needs live access to shared evidence. Sign each participant in first.
4. Use `/run` for the overall goal or sole item, or `/run <number>` for a specific board item. The service enforces dependencies. The lead can use `/pause`, `/resume`, `/handoff <employee-object-id>` and `/cancel`. Only the configured backup can use `/takeover`. Group commands use the latest shared assignment in that chat. Confirm the board before changing it.
5. After using `/work` in one eligible group, send `/contribute <question>` privately to preview a cited passage. Use `/contribute <group-key> <question>` for an explicit choice. When specifically enabled, `/mail <group-key> <search phrase> | <exact excerpt>` requires one matching email and a separate private confirmation. Refresh the group board with `/work`. Use `/ask <finding-number> <question>` to ask about a finding, or `/withdraw <finding-number>` to withdraw your own. Current access is checked again when reading a finding. Changing consent blocks future disclosure. Previously delivered copies and client history cannot be recalled by this check.

For direct PDF links the card includes the page number in the label and adds a [page hint](https://helpx.adobe.com/ca/acrobat/kb/link-html-pdf-page-acrobat.html) to the URL. Verify which page opens in the organisation’s Teams and SharePoint clients. The label remains available if a viewer ignores the hint.

### Actions and recovery

Use `/do <route-key> <assignment>` in a personal chat. Each document specifies an approved `drive`, `folder` ID, new `.docx` file `name` and `title`. A mail route specifies `action` (`outlook_draft` or `outlook_send`), `to` and optional `cc` and `bcc` arrays. This host exposes new messages and new documents. No free-form destination, thread or attachment selection is accepted. The employee reviews each step. The coordinator verifies the created document, Outlook draft or Sent Items copy before reporting it. Never replay an uncertain write to test recovery.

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

## Remaining acceptance checks

- Test 1 installed the trial app, but the first live document question failed during employee authentication. Validate the new SSO flow in both clients after deploying it. Verify a cited answer, a required Microsoft interaction, a permission denial and a shared assignment.
- Production usage reporting and renewal of offline employee consent remain open.

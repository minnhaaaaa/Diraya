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

Diraya reads SharePoint as the employee who asked, never with its own access.

1. The first question is saved for up to ten minutes and the host sends Teams a [sign-in card](src/replies.ts). Teams normally answers it by itself, so the employee sees no prompt.
2. [entra.ts](src/entra.ts) checks the token's signature, organisation, app, expiry and scope. It must belong to the person who sent the message.
3. The host exchanges it for that employee's configured delegated scopes through Microsoft's [on-behalf-of flow](https://learn.microsoft.com/entra/identity-platform/v2-oauth2-on-behalf-of-flow), erases the saved copy of the question and answers it.

- **Tokens stay in memory.** They are never written to the database or logs. After a restart, or within ten minutes of expiry, the next question signs in silently again.
- **One card, one person, one use.** Several open Teams clients can answer the same card. Only the first answer counts, and another employee's answer is refused.
- **Failures search nothing.** The employee is asked to try again or contact IT.
- **The service grant** checks approved library metadata for administrators and syncs selected libraries for the worker. It cannot answer an employee in place of their delegated grant.

If the process stops between signing in and starting the answer, that question is lost and the employee must ask again. If Microsoft needs the employee to approve something or complete an extra security check, the silent sign-in fails. A full interactive sign-in page is not built, so an administrator must grant consent in advance.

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
| `DIRAYA_EMPLOYEES` | Comma-separated Entra object IDs of the employees who may use Diraya |
| `DIRAYA_RETENTION_DAYS` | Days to keep an assignment, or `none` |
| `DIRAYA_MODEL_PROVIDER`, `DIRAYA_MODEL`, `DIRAYA_MODEL_API_KEY` | `gemini` or `openai`, the approved model and its key |

3. In Entra, set the Application ID URI to `api://botid-<app ID>` with the scope `access_as_user`, pre-authorise the Teams clients, and set `requestedAccessTokenVersion` to 2. Grant admin consent for delegated `Files.Read.All`. The sync worker also needs an **application** permission. Microsoft lists [`Files.Read.All`](https://learn.microsoft.com/graph/api/driveitem-delta) as the least privileged one for following library changes. It covers every library in the organisation, so an administrator must decide on it.
4. Create an Azure Bot with the same app ID and point its messaging endpoint at `/api/teams`. No OAuth connection is needed.

The application and the worker each share one restricted pool with Company Brain. [Azure setup and smoke tests](../../deploy/azure/README.md) cover both images.

## Source administration

Set `DIRAYA_ADMIN_ORIGIN` to the exact public HTTPS origin without a trailing slash and `DIRAYA_SOURCE_ADMINS` to a comma-separated list of permitted Entra object IDs. Supply both to the application or omit both to disable browser administration. Register `<origin>/admin/sign-in` as a Web redirect. Open it in a browser to start the administrator flow.

The [server](src/admin.ts) uses a single-use state, nonce and PKCE, checks the signed ID token and administrator list, and keeps Graph access tokens in process memory. The browser receives an opaque, secure HTTP-only cookie. Sessions end when the token expires, after at most one hour, at the next sign-in for that admin or on restart. Use one replica. Each page load and submission checks the delegated subject. A profile change requires a fresh deployment.

At `/admin/sources`, only registered SharePoint libraries visible to the signed-in administrator and the service are selectable. The worker polls committed changes. When the policy enables Outlook or Teams, admins can independently select the personal mailbox option and individual registered chats. These options do not establish employee consent. Live consent and withdrawal checks in the Microsoft 365 trial are pending.

## Teams assignments

Use the same versioned `DIRAYA_TEAMS_POLICY` JSON object for the application and worker. Without it, the host retains private SharePoint research. The [validator](src/permissions.ts) rejects unknown fields. Configure actual tenant IDs and destinations outside Git. Change `revision` with every policy change and restart both roles. Pending write requests depend on that revision and the original destination.

| Field | Operator decision |
|---|---|
| `revision` | Required nonempty policy identifier |
| `groups` | Approved existing group chats, each with a short `key`, exact chat `id`, unique `label` and optional `backup` employee object ID for takeover and escalation |
| `people` | Optional employee `id` and unique `label` pairs for cards. Missing labels display the verified ID |
| `outlook`, `chats` | Enable the employee's own Outlook mailbox with `true` and register allowed Teams history by `id` and `label`. Group sharing and chat search are separate choices |
| `shareMail` | Optional explicit permission to offer Outlook excerpt sharing. Requires Outlook search and an approved group. Leave off until the organisation permits this disclosure |
| `actions` | Private routes with a unique `key`, approved employee IDs in `actors`, an approval window in `minutes` from assignment creation and `documents`, `mail` or both |
| `background` | Approved employee IDs in `actors` and a UTC ISO timestamp in `until`. Omit unless assignment polling and offline access are configured |

The organisation profile sets the operation and cost limits. Enable `read`, `generate` and `limits.allowIntake` for assignments. Enable the specific `limits.tools` allowed for research. The available tools include `search`, `review`, `procedure` when a governed procedure source exists, `teams` and `outlook`. The planner still checks each capability against the current evidence. Positive `maxReplans` enables clarification and replanning. The profile controls specialist coordination with `allowSpecialistHelp`. Configure the provider, budgets and concurrency before testing.

### Employee and group access

The sign-in broker requests delegated `Files.Read.All`. For [group membership](https://learn.microsoft.com/en-us/graph/api/chat-list-members?view=graph-rest-1.0) it requests `Chat.ReadBasic`, or `Chat.Read` when [chat search](https://learn.microsoft.com/en-us/graph/search-concept-chat-messages) is configured. Outlook uses `Mail.Read` or `Mail.ReadWrite` for permitted draft creators. Only approved senders request `Mail.Send`. Mail routes add `User.Read` for mailbox verification and Word routes add `Files.ReadWrite.All`. Review these scopes with the tenant administrator. Verify [Teams SSO](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/authentication/bot-sso-overview) with both employees before the group run.

1. Sign in at `/admin/sources` and select the authorised library, Outlook and individual history chats independently. The Outlook selection `me` always means the signed-in employee. Message search retrieves and reopens records through Graph. Private records never enter the shared company index.
2. Start an assignment in a personal chat. Use `/resume` in that same chat to reopen the most recent available assignment. Use `/share <group-key>` to preview its objective, destination and people. Confirm privately. No prior private conversation is copied to the group.
3. Mention Diraya in the approved group with `/work` to open or refresh the most recently updated board. A verified bot receipt identifies the card for subsequent edits. The forms support work items, blockers, corrections, decisions and progress. Ask a question in the group for a shared answer. Each reader needs live access to shared evidence. Sign each participant in first.
4. Use `/run` for the overall goal or sole item, or `/run <number>` for a specific board item. The service enforces dependencies. The lead can use `/pause`, `/resume`, `/handoff <employee-object-id>` and `/cancel`. Only the configured backup can use `/takeover`. Group commands use the latest shared assignment in that chat. Confirm the board before changing it.
5. In a personal chat, `/contribute <group-key> <question>` previews a cited passage. When specifically enabled, `/mail <group-key> <search phrase> | <exact excerpt>` requires one matching email and a separate private confirmation. Refresh the group board with `/work`. Use `/ask <finding-number> <question>` to ask about a finding, or `/withdraw <finding-number>` to withdraw your own. Current access is checked again when reading a finding. Changing consent blocks future disclosure. Previously delivered copies and client history cannot be recalled by this check.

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

## Not built yet

- **A live check.** Silent sign-in, card display and delivery still need a real tenant and Teams client.
- **Interactive employee sign-in** for consent and extra security checks in Teams. The browser sign-in above is for source administrators only.
- Live Azure rollout, production usage reporting and automatic enrolment or renewal of offline employee consent.

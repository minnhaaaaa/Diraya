# Diraya Company Brain

The [source controls](#source-management) let an administrator configure connections for one organisation. Each Company Brain worker synchronises PDFs from one approved SharePoint library. A reader can [search linked libraries and resolve conflicts](#linked-sources-and-conflicts) across current, permitted passages. There is no upload route, sample dataset or employee-facing web app.

## Run the checks

Use Node.js 24, pnpm 10 and Poppler (`pdftotext` and `pdftoppm`). Install Tesseract with the `ara` and `eng` language packs on workers that process scans. From the repository root run

```sh
cd packages/company-brain
pnpm install --frozen-lockfile
pnpm check
pnpm test
```

The tests use an isolated PostgreSQL engine with pgvector, in-memory test PDFs, deterministic test embeddings and controlled Graph/model responses. They do not need cloud credentials. The test doubles are outside the runtime package entry point.

### Optional provider test

Use a dedicated test project with an approved budget. Review the project's billing tier before running a live command. A full run uses up to 20 requests and can incur charges. Append `--access` for the two access questions (up to eight requests) or `--arabic` for the three Arabic questions (up to 14 requests). The limits include all generation and verification attempts. The ordinary `pnpm test` command stays offline.

- **Gemini** — Set `DIRAYA_TEST_GEMINI_KEY` and `DIRAYA_TEST_GEMINI_MODEL` in a private environment or in a Git-ignored, owner-only `.env.test.local` in this package. Environment values take precedence. Use a permitted structured-output model, such as [Gemini 3.1 Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite) (`gemini-3.1-flash-lite`). Run `pnpm test:gemini`. For the Arabic checkpoint run `pnpm test:gemini --arabic`. The test spaces request starts at least 6.2 seconds apart. It measures time to response headers separately from this delay and uses the server’s normal timeouts. Exhausted generation and verification attempts fail the individual case. A quota or credentials error stops the run. Check the project's [rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) separately.
- **OpenAI** — Set `DIRAYA_TEST_OPENAI_KEY` and `DIRAYA_TEST_OPENAI_MODEL` in a private environment and run `pnpm test:provider`. Use an [approved API project](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform) with a compatible Responses model. A ChatGPT login cannot authenticate the service. An eligible subscriber can [link promotional credits to an API organisation](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions).
- **Cloudflare** — Confirm the account is still on [Workers Free](../../deploy/azure/onboarding.md#ai-connections). In this package's Git-ignored, owner-only `.env.cloudflare.local`, set `DIRAYA_CLOUDFLARE_ACCOUNT_ID`, `DIRAYA_WORKERS_AI_TOKEN` and `DIRAYA_WORKERS_FREE_CONFIRMED=true`. Run `pnpm test:cloudflare`. The local flag records your confirmation. It cannot check billing or prevent charges if the account is upgraded. Calls are limited to BGE-M3 and Llama 3.3 on that account.

All three commands use [the same public implementation facts](test/provider-cases.ts) in two in-memory PDFs, isolated PostgreSQL with pgvector and the selected live API. They never read a customer drive or local PDF. Four questions cover English and Arabic answers from both English and Arabic text. Two questions lack evidence and require explicit abstention. Inspect the retrieved rank, answer wording, exact source, page and version. The tagged Arabic text tests extraction only. Scanned pages, live access checks, realistic questions and Teams rendering still require [joint acceptance](../../TEAM.md#checkpoints).

For Workers Free, `pnpm test:cloudflare --ranking-assignment` and `pnpm test:cloudflare --access-assignment` run the bilingual questions through intake, planning, execution, evidence checks, objective verification and local card rendering. Use `--specialists` to test two concurrent searches and `--missing-assignment` to check two unsupported requests. Each command has an independent 20-request ceiling, reduced to 12 for the missing-evidence run. These tests use a search-only profile. [Recorded results](../../TEAM.md#workers-ai-assignment-retest) separate model evidence from Microsoft delivery.

## Production configuration

Use the [production setup](src/production.ts) on the server. The organisation supplies its approved operating limits and the authenticated host supplies current access decisions. Keep connection strings, tokens and provider keys out of profiles, client bundles and logs.

### Prepare PostgreSQL and PDF processing

1. Stop older workers and review the [upgrade notes](#connect-the-host). Give the migration job `DIRAYA_MIGRATION_DATABASE_URL` for the target database. Run `pnpm db:migrate` from this package. It takes a transaction lock, applies [schema.sql](schema.sql) and [assignments.sql](assignments.sql) in order and checks the result before committing. If the host restricts extension management, have the database administrator enable `vector` in the target database first. The job reuses an installed extension. It requests installation only when `vector` is absent. Keep this credential out of the application and workers.
2. Give the service `DIRAYA_DATABASE_URL` for the same database and schema with a runtime role. Provide schema usage, execution of the SQL functions and the [required table permissions](src/production-db.ts). The runtime checks read and insert privileges across the service tables and update and delete privileges where used. It never creates tables or installs extensions.
3. Use a `postgresql://` or `postgres://` URL with user, password, host and database. Percent-encode credentials. TLS certificate and host verification are always on. Omit URL parameters or use only `?sslmode=verify-full`. Set `DIRAYA_DATABASE_CA` to the trusted PEM certificate bundle if a private CA is needed. `DIRAYA_DATABASE_POOL_SIZE` is the maximum number of connections per runtime pool and defaults to 10. Size all replicas together.
4. Supply one approved profile as JSON in `DIRAYA_ORGANISATION`. Run `pnpm production:check` in the execution image with the runtime identity. It checks the profile, database, pgvector, table grants, Poppler and the Arabic and English Tesseract language packs. It performs no migration or external API call. Repeat for each organisation. The check cannot establish actual Microsoft consent, provider availability or OCR accuracy.

### Start the application and worker

Use one approved organisation profile per process. Build the two [container targets](../../Dockerfile) from the repository root. Both use Node.js 24 and include Poppler and English and Arabic Tesseract. The worker has no web listener.

```sh
docker build --target application -t diraya-application .
docker build --target worker -t diraya-worker .
```

1. Apply both packages’ [migrations and grants](../../deploy/azure/README.md#prepare-postgresql-and-verify-the-images) under the migration role. With only runtime settings, run `node src/production-cli.ts check-host` in the worker image to verify both entry points. With separate delegated worker grants use `check-host application` and `check-host worker` in their respective environments.
2. Provide `DIRAYA_ORGANISATION` and `DIRAYA_DATABASE_URL` at runtime to each process. Size `DIRAYA_DATABASE_POOL_SIZE` for both processes together. Neither process accepts the migration environment variable. The runtime login must lack database and current-schema creation rights, administrative role flags and membership in the roles owning the source and assignment tables.
3. Both images include [host.mjs](host.mjs) and the [Teams integration](../teams-host/README.md#run-it-with-the-company-brain). Supply its settings through the runtime environment. No tenant or fallback is included. Missing bindings or a tenant mismatch stop startup.
4. Start the application with its default command. Route verified personal and configured group Teams activities to `POST /api/teams`. The default port is 3000, configurable through `PORT`. Probe `GET /api/ready` for HTTP 204 after startup. A 503 indicates the application is unavailable. This probe checks database connectivity and makes no external provider requests.
5. Start one separate worker for the same tenant with at least one configured interval. Keep it running without public ingress. Check the host's event reports and allow time for active work to drain on SIGTERM or SIGINT. An unexpected supervisor or reporting failure stops the process with a nonzero exit status.

To enable the [source administration page](#source-management), configure the [administrator login](../teams-host/README.md#source-administration) and SharePoint grants.

For a source checkout run `pnpm install --frozen-lockfile` in Company Brain, Teams host and web, in that order. Supply the same process settings. In [packages/web](../web) run `pnpm build` and `pnpm start:application`. Run `pnpm start:worker` from [packages/company-brain](.) in a separate process. Plain `pnpm start` in the web package serves the public preview. The two API routes return 503 in preview mode.

#### Host integration

The module exports an asynchronous `createHost(role, db)` matching [CreateHost](src/runtime.ts). Return the [ProductionHost](src/production.ts) under `host`, together with the role-specific methods below. Resolve the tenant from trusted host configuration independently of the profile. Both processes require current access decisions, content screening for private instructions and source material, scoped library grants, and the organisation's approved model callbacks. Keep policy checks live so withdrawal takes effect without a restart.

- For `application`, `receive(request)` authenticates the entire Teams activity and returns its bound `{ session, event }` or `null`. The optional `interact` callback handles shared commands and watches. It can return a status, a resolved private resume event, or null to continue private processing. Only personal activities may enter `personal`. Derive identity and activity IDs from the verified envelope. Never accept client-supplied roles or grants. For an activity the host handles itself, such as a Teams sign-in, return `{ status }`. Add `resume` with the verified `{ session, event }` to acknowledge Teams and finish the turn asynchronously. Shutdown waits for that answer.
- `undelivered(session, status)` is optional. It tells the employee when a question ends without a reply card.
- `deliverOnce(session, result)` owns final source and audience checks, durable deduplication by tenant, actor, conversation and activity, and confirmation at Teams. On a retry, reconcile the prior receipt before posting. Return `{ activity, messageId }` for a confirmed effect or `null` if uncertain. The [application](src/application-server.ts) rechecks the personal destination and current assignment before calling it. The HTTP response contains no employee data. A matching receipt yields 200, ignored or in-progress work yields 202, denial yields 401 or 403, and unavailable work or unconfirmed delivery yields 503.
- For `worker`, `report(event)` receives the [worker event](src/production.ts). Keep diagnostics internal. Register `close()` if the host has resources to release. The application waits for pending requests and the worker drains its supervisors before releasing the database pool.

The [first hosted walkthrough](../../TEAM.md#production-configuration) still requires real Microsoft identities, consent, a selected library and destination receipts.

### Configure one organisation

To host multiple organisations, repeat this profile per directory and follow [the shared hosting guide](../../deploy/azure/tenants.md). The [registry](src/tenants.ts) supplies separate settings and a bounded pool for every installation. Keep the migration login outside the application and worker.

The host can also pass a trusted object matching [`ProductionProfile`](src/production.ts) from its configuration store. Resolve the tenant independently before loading it. Unknown fields, duplicate drives, unregistered links and invalid limits fail at startup.

| Profile field | Value supplied by the organisation or operator |
|---|---|
| `tenant` | The verified organisation ID. The host must resolve the same ID. |
| `libraries`, `primary`, `linked` | An array of `{ drive, host }` entries with Graph drive IDs and lowercase SharePoint hostnames, the primary drive ID and optional related drive IDs. Registration permits an admin to select a granted library. It gives no employee access. |
| `operations` | Explicit subset of `read`, `generate`, `sync`, `index`, `extract` and `compare`. The first PDF question needs read and generation. Indexing needs sync and index. Enable extraction for the knowledge graph and comparison for linked evidence only with approval. |
| `limits` | Required `revision`, `tools`, `maxSteps`, `parallelism` and `maxModelCalls`. Choose tools from the [supported capabilities](src/planning.ts). Optional fields are `maxCallsPerSpecialist`, `maxReplans`, `allowIntake` and `allowSpecialistHelp`. Omitted switches and replanning are off. New questions need intake and an applicable search tool. |
| `workers` | Optional `librariesMs` and `assignmentsMs` polling intervals from 1,000 to 2,147,483,647 milliseconds. Omitting an interval disables that loop. Assignment refresh requires a positive `maxReplans` in the profile and live policy, a background permission callback and an explicit watch. |

The service uses only tools allowed by both the profile and the live assignment and applies the lower limit for each budget. The live host provides responders, objective checks, write intents and destinations separately. Keep the deployment profile consistent across the host and workers. Advance the profile revision and rebuild those instances when settings change. Use the live permission callbacks for immediate revocation.

## Microsoft 365 server integration

Open one checked PostgreSQL pool per process. Construct a [configured service](src/production.ts) for each verified organisation at startup and reuse it across requests. The service checks the model callbacks and embedding space against registered sources. A changed embedding space requires reindexing. Keep the lower-level [Microsoft 365 adapter](src/microsoft365.ts) behind the same server boundary.

```ts
import {
  openProductionDatabase, productionMicrosoft365, readProductionProfile,
} from "./packages/company-brain/src/index.ts";

const storage = await openProductionDatabase();
const service = await productionMicrosoft365(storage.db, readProductionProfile(), {
  tenant,
  brain: {
    models: organisationModels,
    authorize: checkOperation,
    allowText: checkContent,
    orchestration: currentAssignmentLimits,
    microsoftMessages: { delegated: currentMessageGrant },
  },
  sharePoint: {
    grant: currentLibraryGrant,
    lookup: approvedSearchPhrase,
  },
  teams: {
    verify: verifyTeamsActivity,
    opening: purposeAndExpiry,
    memory: assignmentPolicy,
    collaboration: sharingAndRosterPolicy,
    authorizeBackground: checkBackgroundAccess,
    execution: destinationServices,
  },
  admin: adminSessionAndSourceServices,
});
```

The names on the right are host dependencies. The [configuration checks](test/production.test.ts) and [integration tests](test/microsoft365.test.ts) exercise these interfaces. Close the pool if setup fails. On normal shutdown, drain all work before calling `await storage.close()`. For the first tenant check, provide the following.

- **Identity.** Resolve the tenant before choosing a service. Verify the signed Teams activity, employee, eligibility, personal or group conversation, activity ID, language and optional time zone. Supply `current()` to recheck that exact session. Bind the event and its text or card submission to the same verified activity. Derive purpose and absolute retention expiry in `opening`. Verify admin sessions separately. The card renderer accepts IANA zones and maps `Arabian Standard Time` to `Asia/Dubai`. It labels times in UTC if the supplied zone is unknown.
- **Policy and models.** Supply the organisation’s [provider](#connect-the-host), intake interpreter, planner, embeddings, answer and objective verifiers. For a research question the current policy must permit intake and search and enable [research objective verification](#objective-completion-verification). Enforce content, cost and operation limits server-side. Configure [message grants](#private-microsoft-365-search), [collaboration](#multiplayer-collaboration) and [destinations](#assignment-execution) only for approved operations.
- **Library grants.** Map each registered drive ID to its SharePoint hostname. The broker must verify the tenant, drive, token subject and permitted scope each time. Return `{ tenant, drive, actor, token }` or `null`. A null actor requests an independently approved service grant for full-library indexing. An employee ID requires that employee’s delegated grant. For explicitly related libraries pass `linked` drive IDs. The service intersects these with the current admin selection. The first selected drive in `[primary, ...linked]` handles the foreground search. A sole registered, selected drive can also serve on its own. Register shared record namespaces explicitly. Selection alone never links libraries.
- **Administration.** The [source panel](#source-management) uses `service.sourceRequest` to bind actions to the original verified administrator. Other trusted server callers can use `service.sources(adminSession, command)`. The SharePoint choices are limited to registered drives in the current consent grant. A successful save persists source scope. Employee access still depends on a current delegated check.

### Handling a Teams activity

```ts
const reply = await service.personal(session, { type: "message", text });
if ("card" in reply) {
  await deliverToVerifiedPrivateActivity(reply.target, reply.reference, reply.card);
}
```

Use `{ type: "resume", opening }` for a reply to an existing opening activity and `{ type: "submit", data }` for an Adaptive Card action. Keep the original activity ID stable on delivery retries. The service looks up each clarification or approval under the current owner, conversation and assignment revision. A send and a draft require different approvals. `ignored`, `in_progress` and `unavailable` carry no card.

A five-minute database lease covers private lookup, execution and action decisions for the same assignment. On `in_progress`, leave the existing card alone. Retry against the saved opening after a host failure. The operation claims and destination checks remain independent. For a repeated clarification, only the same activity, request and answer in the original employee’s current chat can recover the resulting revision.

The host owns delivery. Recheck identity, assignment revision, permissions and the exact destination immediately before posting. Send only the card to that personal conversation. Deduplicate delivery by activity and verify the returned Teams message ID. If posting is delayed, reopen the assignment for a fresh result. Keep errors, message bodies, links and credentials out of logs.

For sharing, call `await service.collaboration(session)` on each activity. Use its `session.preview` privately and `submit(data)` for the confirmation. Rebuild the shared view from a verified group session and recheck the actual roster before each delivery. Never post the private card into the group.

### Finding a PDF while the library is syncing

An optional `lookup(scope, request, objective)` can select a permitted literal phrase from the employee’s objective or return `null`. Omit it to disable this extra work. With read, search, sync and index authority, Diraya runs one [delegated Graph search](https://learn.microsoft.com/en-us/graph/api/driveitem-search?view=graph-rest-1.0) on the primary library for a new private opening or explicit resume. It checks at most six candidates and prioritises at most one PDF. It excludes remote items, checks the exact version as employee and service, and uses the ordinary extraction, screening, embedding, retrieval and citation checks. Search snippets never enter the answer.

A concurrent scan or reconnect can invalidate this work. The lookup never advances the [delta cursor](https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0). A throttled search can still leave current, authorised indexed evidence available. Search indexing can lag. This path adds download, extraction and embedding time to the request. Run it in an isolated execution environment with the same resource and budget controls as indexing.

### Running the workers

In the dedicated worker process, start only the loops enabled in the profile. Use an abort signal tied to process shutdown. A second start on the same service is rejected. A supervisor failure stops its sibling and drains both before returning the error.

```ts
try {
  await service.runWorkers(shutdownSignal, reportWorkerEvent);
} finally {
  await storage.close();
}
```

This example assumes a dedicated pool for this worker. When sharing a pool, close it after all services have drained. The [event](src/production.ts) carries a tenant plus a library ID and outcome or an assignment status. Keep operational events server-side. Run one library supervisor per organisation outside request handlers. The supervisor polls current selection, runs one indexing loop per registered, selected drive and retires the old loops on a scope change. Stop it with the process shutdown signal. Record the tenant, drive and outcome.

The library worker follows Graph’s `Retry-After`, backs off when throttled without a delay and stops a scan on a repeated next-page link. A service metadata denial keeps the file pending for retry. Three failed attempts raise an attention flag when the last retry interval expires. The host should alert the admin to check the grant. A delegated denial always withholds the file. The worker awaits the reporting callback and stops the supervisor on rejection. Shutdown signals also cancel outstanding SharePoint requests.

[Background research](#background-orchestration) requires a separate grant. For a verified private result with a plan revision, pass `{ reference: reply.reference, planRevision: reply.planRevision }` to `(await service.watches(session)).watch(...)`. Save the returned watch ID on the server. Use the verified shared report and optional work item for a group. Set `workers.assignmentsMs` to enable the independent assignment loop. It reconstructs the original access context and checks changed evidence. It cannot send mail or publish an update. Use `stop(watchId)` on the session’s watch service to withdraw the watch.

See the [two-account live walkthrough](../../TEAM.md#microsoft-365-server-integration). Real Teams delivery, provider usage and tenant access still require that walkthrough.

## Connect the host

Apply [schema.sql](schema.sql) and then [assignments.sql](assignments.sql) to the same PostgreSQL database before starting the host or workers. Reapply **both** files on existing installations. The record index covers existing text and requires no new embeddings. Allow time for PostgreSQL to build the index before restarting writes. Reuse an existing pgvector installation or have an authorised identity install it. The worker and application need only the appropriate data access. Keep database connections, service grants and model credentials on the server.

This upgrade adds private turn leases, document destination drives and per-run library dependencies. Stop older workers before upgrading. Existing proof keys are matched to PDF revisions still in the index. A removed revision cannot be reconstructed. Removing a library also invalidates legacy pending document previews with no recoverable destination. Review them before changing the selection.

The example below shows the interface for the Teams and identity workstream. The arguments must come from trusted application services. Never accept identity, audience, grants, provider configuration or callback implementations from an HTTP body.

```ts
import { companyBrain, postgres, sharePoint, gemini, runWorker } from "./packages/company-brain/src/index.ts";

const brain = companyBrain({
  db: postgres(pool),
  library: sharePoint({ tenant, drive }, sharePointHostname, {
    service: getApprovedLibraryToken,
    delegated: getCurrentReaderToken,
  }),
  models: gemini(getOrganisationApiKey, approvedGeminiModel),
  authorize: checkCurrentPolicy,
  allowText: checkContentPolicy,
});

// In the separate worker process for a library saved through source management
await runWorker(brain, abortSignal, configuredPollIntervalMs, recordWorkerEvent);

// In the authenticated Teams handler
const result = await brain.ask({ actor, audience, assignment, assignmentRevision, purpose }, question);
```

- Bind each worker to one library, tenant, credential broker and provider. For an organisation using OpenAI, import `openAI` and use `openAI(getOrganisationApiKey, approvedResponsesModel)`. Obtain credentials from the organisation’s server-side broker on each call. Never use the test key in a hosted deployment.
- [Claude](src/claude.ts) provides `claudeAnswers(getOrganisationApiKey, approvedClaudeModel)` for generation, verification, graph extraction and conflict comparison. Anthropic [does not provide a native embedding model](https://platform.claude.com/docs/en/build-with-claude/embeddings). The host must supply an explicitly approved embedding configuration with its own model space, dimensions and embed method. This adapter never chooses another provider.
- [Grok](src/responses.ts) provides `grokAnswers` using xAI's Responses API. For Claude or Grok the [self-service host](../../deploy/azure/onboarding.md#ai-connections) pairs the answer model with `geminiEmbeddings` or `openAIEmbeddings` using the separate search key approved by IT.
- [Workers AI](src/cloudflare.ts) provides Llama 3.3 and 1,024-dimensional BGE-M3 embeddings. A confirmed daily quota rejection pauses calls on that account in the current process and reschedules affected PDF indexing without using up its retry attempts. Source reconciliation continues. The reset is midnight UTC.
- Scope the background grant to a library approved in full. Do not use this implementation for a folder-only grant. Use a delegated token for each reader, including the acting employee. Missing access never falls back to the service grant.
- Implement [Policy](src/types.ts) to verify organisation, assignment membership, the complete current audience, allowed operations, enabled connection, approved model usage and spending limits. The content policy must reject restricted material and secrets before storage or transmission. Both checks are required. Treat returned text as untrusted and render citations from the supplied metadata.
- For the low-level `brain.ask` method, pass the assignment service's current version as `assignmentRevision`. Check that version and the intended recipients against current server records. Advance the version when the assignment or membership changes. The package fixes the reader list at the start of each question and rejects in-place changes to the request. Use the [private assignment API](#private-assignment-memory) below to have the package check the stored revision. The host always verifies live membership and the audience immediately before delivery. Never forward a private reply to a new group.
- Stop the affected workers and revoke host access on removal. Rebuilding an older passage format or changing embedding space requires an approved removal, reconnection and full resynchronisation before serving answers. Review affected assignments first. Reindexing uses the organisation’s embedding budget. Never switch providers silently.
- The worker reconciles [Graph delta pages](https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0) on a timer. Each page commits changes and its cursor together. A new revision withdraws old chunks before fresh extraction. Interrupted indexing can be reclaimed after five minutes. Monitor worker errors and investigate pending revisions with three attempts. Use a sandboxed worker with resource limits for untrusted documents.

## Source management

The production application serves the [English and Arabic panel](../web/app/admin/sources/Sources.tsx) at `/admin/sources`. The [Next.js page](../web/app/admin/sources/page.tsx) reads the current selection on each visit. The public preview, missing sessions and denied accounts receive a 404. Keep private responses out of shared caches. Preserve the original host and origin through your trusted proxy.

#### Connect the administrator session

The bundled host implements this contract for SharePoint. For another host, use the same checks.

1. In the application’s [host module](src/runtime.ts), implement `adminSession(headers)`. Resolve a valid browser session through the organisation’s sign-in system. Return `{ session, language }` with `"en"` or `"ar"`, or `null` if signed out. Never trust a header claiming a tenant, role or employee ID.
2. Supply `host.admin.verify(session)` returning `{ tenant, actor, current }` or `null`. The asynchronous `current()` checks the same live session. Use `host.admin.authorize({ tenant, actor })` to check the current administrative permission. Keep these callbacks bounded and independent of the source transaction. A failed check before commit rolls back the change.
3. Register `host.admin.connectors` and `host.admin.reconcile` as described below. The application rejects incomplete admin bindings when `adminSession` is supplied. Omit it for a deployment without the admin page. Worker processes need no browser session.
4. Use the same organisation profile for the application and worker. Enable `workers.librariesMs` with the approved sync and index operations for SharePoint. Select an approved library, save and refresh to inspect the scan and pending PDF counts. The worker polls committed selections even if a notification fails.

The server action requests a fresh session for every command. The [service](src/microsoft365.ts) compares the verified administrator and tenant with the original page before running the command. A stale save or a failed access check clears the choices and offers a reload. The panel receives only [source data](src/source-contract.ts). Authentication, connectors, database access and raw errors stay on the server.

#### Consent and saved selections

- `authorize` verifies the current admin role for each request. Supply the same `db` and approved model space and dimensions as the workers. Never take the organisation, actor, authority or provider from a client command.
- Each [connector](src/sources.ts) implements `inspect(admin)` using a time-limited lookup of the live grant. Return only selectable IDs and safe display labels for fully approved units. For SharePoint use whole drive IDs. Never expose tokens or file lists. A missing connector is unavailable. Optional `begin(admin)` returns a same-origin path to the host consent route. Bind the OAuth round trip to the session and source, then reload the page. Granting consent alone does not start ingestion.
- `save` rechecks the requested IDs against the grant and matches the last observed revision. The database records the actor, time, source and new selection. Existing library connections appear on first load. After the first managed SharePoint change, direct `brain.connect()` and `brain.disconnect()` calls are rejected for that organisation.
- A narrower scope or disconnect first returns an impact review. The same administrator must confirm it within ten minutes. Changed scope, affected counts or permissions require a fresh review. A full disconnect remains possible if the provider is unavailable. The transaction removes affected SharePoint indexes and cursors, clears evidence references and cancels dependent questions. Original files and private assignment briefs survive. An old question stays withdrawn after reconnection.
- The SharePoint count includes current run citations, their supporting and preferred pages, shared findings, pending document destinations and selected mail attachments. Each affected assignment counts once. Outlook removal includes pending and approved actions for the removed mailbox scope. Confirmation clears affected pending preview bodies and supersedes unsent approvals. Attempts with an uncertain outcome and verified receipts remain available for reconciliation under the normal access checks.
- `reconcile({ tenant, source, revision })` notifies the host **after** commit. At startup, on notification and after missed notifications, load `selectedResources(db, tenant, source)` and reconcile workers with the latest selection. Abort removed workers and start one `runWorker` per approved library. An interrupted notification leaves the saved selection intact. Monitor and retry reconciliation in the host.
- The selection limits what a connector can use. Always verify live grants, eligibility, individual reader access and the delivery audience independently. Enforce revocation in the host immediately, even if a worker is offline. Apply the organisation’s retention rules to audit records, expired reviews and backups.
- SharePoint displays progress, extraction gaps, failed scans and the oldest successful scan across selected libraries in UTC. A scan timestamp describes discovery. Some PDFs may still be pending. [Entra directory links](#directory-links) require a separately approved scope. [Private Microsoft 365 search](#private-microsoft-365-search) and [draft approval](#outlook-draft-approval) require independent grants. [Gmail and Slack searches](#gmail-and-slack-search) use separate delegated grants. Never use this configuration to copy personal mail or chat into the shared index.

## Private assignment memory

Create a [memory service](src/assignments.ts) for each authenticated personal Teams chat. Resolve the organisation, employee, conversation, activity IDs, approved library and retention deadline on the server. The policy callback checks current access to that chat and operation. A lookup by opening message first checks chat access, then checks the resolved assignment. The text callback screens each private field at write and read time.

```ts
import { assignmentMemory } from "./packages/company-brain/src/index.ts";

const memory = assignmentMemory({
  db: postgres(pool),
  chat: { tenant, actor, conversation },
  authorize: checkPrivateAssignmentAccess,
  allowText: checkPrivateText,
});

// Persist the objective and first question together before waiting for a source or provider.
const task = await memory.start(
  openingActivityId,
  { objective, constraints, completionCheck, purpose },
  expiresAt,
  { drive, question },
);

// Run only when this revision has permission to use the selected provider.
const answer = await brain.askAssignment(memory, task);

// On a later turn, rebuild memory from the verified chat and reopen the referenced work.
const current = await memory.fromActivity(openingActivityId);
if (current.checkedAt) {
  const citations = await brain.assignmentCitations(memory, current);
}
```

- `start` deduplicates the opening message within its organisation, employee and chat. The initial question is optional. Use `resume(id)` or `fromActivity(openingActivityId)` after restart. Several assignments can share a chat. Never guess which one to resume.
- `change(current, activityId, change)` writes a new revision. Use `{ kind: "wait", reason }`, `{ kind: "continue" }`, `{ kind: "revise", brief }` or `{ kind: "ask", drive, question }`. A pause preserves the pending question or its checked references. A revised brief or a new question replaces the working context. Reload after a conflicting edit. Use the returned revision for subsequent work.
- A question with no `checkedAt`, no `waitingFor` and `sourceWithdrawn === false` is pending. A temporary failure leaves it available for explicit recovery. A withdrawn question requires a new authorised instruction. An abandoned worker claim can be reclaimed after five minutes. Confirm current authority and budget before trying again. A provider may already have processed an interrupted call.
- Only the saved question and freshly authorised passages enter the answer flow. Keep the objective, constraints and private history separate from the shared index. The host supplies a self-contained follow-up question. The package does not automatically send chat history to a model.
- `checkedAt` records a finished answer attempt, including abstention. A conflict leaves the question pending. A finished attempt never proves delivery or assignment completion. The database keeps opaque passage keys, the governing references and the IDs of the libraries they depend on. Reopening them rechecks delegated access, revision and content policy without model calls. A missing or revoked source yields no citation. A fresh answer requires a new authorised question. Keep `begin` and `references` internal to the server.
- Set `expiresAt` from the organisation's retention policy. Pass `null` only when the policy allows retention without a fixed deadline. Expiry blocks reads. An authorised `remove(current)` deletes the assignment and its revisions, including after expiry. Scheduled deletion, backups and offboarding remain deployment responsibilities.

## Natural language assignment intake

Use [intake](src/intake.ts) for a new request in the employee’s verified personal chat. Route replies, card submissions and group messages through their existing handlers. The host resolves the activity ID, permitted purpose, retention deadline, identity and provider. Keep the [structured start](#private-assignment-memory) for a brief the host already has.

Apply [assignments.sql](assignments.sql) before starting the updated server. Set `allowIntake: true` in the organisation’s [orchestration policy](#dynamic-agent-orchestration) and advance its revision. The configured model needs `interpret` for intake and `plan` for execution. OpenAI, Gemini and Claude support both. The private policy must allow `start`, `read`, `orchestrate` and `answer`. The Company Brain checks `read` and `generate` against the reserved assignment ID, revision 1 and the employee alone. During intake the owner row exists before the first instruction does.

```ts
// Build memory and brain on the server for this authorised personal chat.
const opening = await brain.intake(memory, {
  activity: openingActivityId,
  message: employeeText,
  purpose: authorisedPurpose,
  expiresAt,
});

if (opening.status === "ready" && !opening.replayed) {
  const task = opening.assignment;
  const summary = cards.privateBrief(task);
  const report = await brain.orchestrate(memory, task);
  const response = report.humanInput
    ? cards.clarification(report.humanInput)
    : cards.evidence(report);
  // Recheck the current revision, permissions and private destination before delivery.
}
```

- **What enters the model.** One screened message of up to 2,000 UTF-16 code units. The server checks both original and readable forms. Only the readable text goes to the interpreter. It receives no other chat turns, source passages, actor IDs or host purpose.
- **What is saved.** The interpreter labels a question, investigation, deliverable, external action or unresolved request. The server matches every part in order against the employee’s words, allowing whitespace between parts. It rejects missing words, paraphrases and unknown fields. The private brief separates the objective, context, sources, audience, deadlines, other constraints, work reserved for the employee and explicit completion checks. Without a separate check, the objective itself defines success and enters verification once. Review the optional `cards.privateBrief(task)` only in the original chat. A full revision replaces the labels.
- **What can happen next.** A requested source or audience grants no permissions. A deadline stays in the employee’s words. Intake never schedules work, invites people, writes to a destination or updates company knowledge. An unresolved request can only produce a [clarification](#human-clarification-and-escalation) with a configured responder and replan allowance. Otherwise research stays blocked. If objective verification is enabled, an external action still requires destination evidence.
- **Redelivery and recovery.** `ignored` means conversational text with no runnable assignment. `in_progress` means another worker holds the opening. A ready replay returns the current private revision with `replayed: true`. Reconcile the existing run and Teams delivery before resuming unfinished work. Never send a second reply solely because Teams redelivered an event. Reusing the activity with different text, purpose or library fails.
- **Storage and cost.** A five-minute lease and a fingerprint bind the opening to its chat. Failed and interrupted attempts consume the same `maxModelCalls` allowance as the first private plan. The host can retry the same message after a failure or an expired lease. Failed and ignored messages leave only an owner row with delivery metadata and no executable instruction. Include those rows in retention cleanup.

See the [intake tests](test/intake.test.ts) and [live walkthrough](../../TEAM.md#natural-language-assignment-intake).

## Multiplayer collaboration

Apply the [database scripts](#connect-the-host) in order. Build one [session](src/collaboration.ts) for each authenticated Teams activity. The host resolves the tenant, Entra user, conversation, activity ID and chat type. Use the Graph chat ID for a group conversation. Only existing, same-tenant group chats with at least two verified members are supported. The host handles app installation, consent, chat selection and delivery.

The [roster adapter](src/teams.ts) uses the acting employee’s delegated token to [get the chat](https://learn.microsoft.com/en-us/graph/api/chat-get?view=graph-rest-1.0) and [list all members](https://learn.microsoft.com/en-us/graph/api/chat-list-members?view=graph-rest-1.0). Both operations support delegated work or school `Chat.ReadBasic`. It matches [Entra user and tenant IDs](https://learn.microsoft.com/en-us/graph/api/resources/aaduserconversationmember?view=graph-rest-1.0) and reads no messages. Unknown identities, missing pages and roster differences block sharing.

```ts
import { collaborationCards, submitCollaboration, teamsRoster } from "./packages/company-brain/src/index.ts";

const session = brain.collaborate({
  chat: { tenant, actor, conversation, kind }, // "personal" or "group"
  members: teamsRoster(getDelegatedGraphToken),
  authorize: checkCollaborationAccess,
  allowText: checkSharedText,
});
const cards = collaborationCards(locale, verifiedLabels);

// Owner's original personal chat only. Include every member, including the owner.
const invitation = await session.preview(task, groupChatId, approvedMemberIds);
const privateCard = cards.invitation(invitation);
```

`authorize(access)` must check current assignment rights, action, target and full audience against the organisation’s policy. Being the lead confers no additional grant. `allowText(access, text)` screens the objective, quotations, source labels and URLs for that audience. The reader’s existing source and provider policies still apply. Supply distinct approved display names in a `ReadonlyMap<string, string>` for each card. Use `"en"` or `"ar"`.

1. **Confirm privately.** Show the invitation only to the owner. On a [card submission](https://learn.microsoft.com/en-us/microsoftteams/platform/task-modules-and-cards/cards/cards-actions), reconstruct the session and call `submitCollaboration(session, activityId, activity.value)`. It handles confirmation, publication and refresh. Treat the payload as untrusted. Confirmation consumes the current invitation and returns `{ id, revision, version }`. The assignment ID stays the same. Invitations and unpublished passage previews expire after ten minutes.
2. **Show current work.** In the verified group session, call `const view = await session.summary(id)`, then `cards.summary(view)`. Refresh returns a fresh view. Before sending, verify the destination, version, current permissions and recipients again. Record the actual Teams delivery separately. A private revision change or a new audience requires a new preview. Confirming a changed revision, group or audience clears previous findings, work and activity from the shared view. Previously delivered copies cannot be recalled by the reader.
3. **Ask privately or together.** Pass the current reference to `session.ask(ref, question)`. Personal chats use only the employee’s source access. Group chats require access for every current reader. Recheck before delivering the answer to the originating conversation. Never forward a private answer into the group.
4. **Share a passage.** In the contributor’s personal chat, `const proposal = await session.previewFinding(ref, question, claimIndex)` runs a fresh question and previews the cited passage at the chosen zero-based claim index. Send `cards.contribution(proposal)` privately. Only the same actor in that chat can publish it. Publication returns the next reference. Refresh the group summary. The service reopens the source and verifies the approved citation on every read. It stores references and a digest, leaving the question, generated reply and copied excerpt out of the group record.
5. **Follow up or withdraw.** Use `session.ask(ref, question, finding.id)` for a question restricted to one visible passage. This skips embedding and broader search. The contributor can call `session.change(ref, activityId, { kind: "withdraw", finding: finding.id })`. Removing a source invalidates dependent findings. No contribution teaches the Company Brain.
6. **Coordinate.** Use `change` with `{ kind: "handoff", to: memberId }`, or a permitted `pause`, `resume`, `takeover` or `cancel` action. Handoff changes the lead without transferring private grants or ownership. Cancellation closes only the shared work. Use the returned version for the next change. A retry of the most recent identical activity can recover its result. For a stale edit, reload the current summary before acting again.

The [multiplayer tests](test/collaboration.test.ts) cover the service and card payloads with controlled dependencies. Contributions can use authorised SharePoint PDF passages or a permitted mailbox excerpt. See the [joint Teams walkthrough](../../TEAM.md#multiplayer-collaboration) for delivery, identity and mailbox checks still required.

### Individual mailbox contributions

The employee who owns the mailbox initiates this flow in their **personal** chat. Use a host with a verified, revocable delegation for that employee. Configure `authorizeMailbox(access, operation)` on the [collaboration session](src/collaboration.ts). Require an active assignment, the exact participant list, and a positive decision for each `search`, `reopen` and `disclose`. For disclosure, check the actual `operation.excerpt` against organisational rules for **every** recipient. Never infer permission to share from a read grant.

```ts
const choices = await personal.searchMailbox(ref, source, phrase);
// Show choices only in the contributor's personal chat. The employee selects
// a returned choice and an exact excerpt from its visible text.
const review = await personal.previewMailbox(ref, { source, query: phrase, choice, quote });
const privateCard = cards.contribution(review);
```

Use `"outlook"` or `"gmail"`. Only the same participant in the same personal chat can confirm the preview with `submitCollaboration`. A group view displays the approved words and contributor. Private search results, sender fields, subject and original links stay out of the group response. The server stores a message reference, offsets and a fingerprint. It reopens the source under the contributor's identity before sharing, answering a targeted follow-up or showing the finding. Loss of access, a changed source or a changed audience stops reuse. Withdrawal removes the finding. An already delivered message requires a separate host update.

A follow-up through `group.ask(ref, question, review.id)` uses only the published excerpt. Personal messages never enter the shared search index. See [mailbox checks](test/connected.test.ts).

### Shared progress and corrections

Apply [assignments.sql](assignments.sql) after [schema.sql](schema.sql), including on existing deployments. The upgrade preserves current groups and their replay records. Use the verified **group** conversation for these edits. A personal session cannot submit one. Authorise each action and screen text at write and read time. The policy receives the item ID in `target` for item edits, the prerequisite for an addition and the requested `report` for a status update. A handoff still targets a member.

| Group change passed to `session.change(ref, activityId, change)` | Effect |
|---|---|
| `{ kind: "add", text, dependsOn?, finding? }` | Add work. Optionally link one existing prerequisite and one published finding from the same visible assignment. |
| `{ kind: "update", item, state, text? }` | Report `working`, `blocked` or `done`. A blocker requires an explanation. An outstanding prerequisite prevents reporting progress on the dependent item. |
| `{ kind: "correct", item, text }` | Replace the title and reopen that item and its downstream work. Independent items retain their reports. |
| `{ kind: "dispute", item, text }` | Flag conflicting instructions. Only an authorised decision can release the hold. |
| `{ kind: "decide", item, text }` | Record a decision and reopen the item for work. The organisation selects who may decide. |
| `{ kind: "redirect", text }` | Replace the group goal and reopen all work except outstanding disputes. Private assignment memory stays unchanged. |

Updates stay in assignment storage. Never add private messages, copied source text or unapproved details to a title, note, goal or decision. Bind source-dependent work to the published finding. Access loss hides the item and descendants from the summary, controls, counts and history. Withdrawing the finding or disconnecting its source removes that branch. A changed audience, destination or private revision clears the previous group projection on confirmation. Updates never enter the Company Brain index. An explicit [orchestration request](#dynamic-agent-orchestration) can use the selected visible title and decision.

Each commit advances the group version, stops answers based on the previous version and expires unconfirmed passage previews. During a pause, corrections, decisions and goal changes leave the pause in place. Only the current state and the five latest visible changes appear in the [card](src/cards.ts). The counts reflect participant reports. They do not establish that an external operation succeeded.

```ts
// In the authenticated Teams group activity handler, using the existing session.
const cards = collaborationCards(locale, verifiedLabels, organisationTimeZone);
const result = await submitCollaboration(session, activityId, activity.value);
if ("work" in result) {
  const updatedCard = cards.summary(result);
  // Recheck recipients and version, replace the existing message and verify delivery.
}
```

The [card actions](https://learn.microsoft.com/en-us/microsoftteams/platform/task-modules-and-cards/cards/cards-actions) return a fresh group view on refresh and after each successful work edit. For a chat command, use `session.change` followed by `session.summary(ref.id)`. The authenticated host supplies the message binding and checks delivery. If the view cannot be refreshed after a write, recover from the current summary or retry the identical activity. Never replay a stale correction against a newer version automatically. See the [progress tests](test/progress.test.ts) and [live checkpoint](../../TEAM.md#shared-progress-and-corrections).

## Dynamic agent orchestration

The [planner](src/planning.ts) can propose SharePoint, Outlook, Teams, Gmail, Slack and [GitHub](#github-search) searches, procedure lookups and reviews of earlier results. The [runner](src/orchestration.ts) is read-only. The [assignment coordinator](#assignment-execution) handles approved external effects after research. An unavailable operation blocks dependent work while independent research can continue.

Apply [schema.sql](schema.sql) then [assignments.sql](assignments.sql) on the same database, including upgrades. Supply the organisation’s approved model with `plan` and a server-side `orchestration(scope, request)` callback. Omit either to leave orchestration disabled. The Gemini, OpenAI and Claude adapters support planning. Claude still requires a separately approved embedder.

The callback returns `null` to deny access or an `OrchestrationLimits` object with a policy `revision`, enabled `tools` drawn from `search`, `outlook`, `teams`, `gmail`, `slack`, `github`, `procedure` and `review`, and positive integer `maxSteps`, `parallelism` and `maxModelCalls`. An empty list disables all research tools. Advance the revision when limits change. Enforce organisation-wide concurrency, provider spend and token limits at the host. The runner counts model requests across a plan and its [automatic revisions](#adaptive-replanning), including interpretation, evidence planning, document and mail composition, embedding, generation, verification, comparisons and retries. An interrupted call consumes its reservation.

```ts
const brain = companyBrain({ ...approvedConfiguration, orchestration: currentLimits });
const cards = collaborationCards(locale, verifiedLabels, organisationTimeZone);

// In the authenticated personal chat, start a brief without a saved question.
const task = await memory.start(openingActivityId, brief, expiresAt);
const report = await brain.orchestrate(memory, task);
const personalAttachment = cards.evidence(report);
```

The private planner receives the screened objective, constraints, any explicit completion check and the private interpretation labels when available. Use [askAssignment](#private-assignment-memory) for a saved single question. The private policy must authorise `read`, `answer` and `orchestrate`.

```ts
// In a separate authenticated group activity, build the session for that group.
const group = brain.collaborate(verifiedGroupOptions);
const sharedReport = await group.orchestrate(currentRef, item.id);
const sharedAttachment = cards.evidence(sharedReport);
```

The group policy must authorise `read`, `ask` and `orchestrate`. Select a visible, unblocked item in state `open` or `working`. Only its title and any decision enter the planner’s brief. Omit the item ID to plan from the shared goal only when the group has no work items. Both planners also receive the tool list and step limit. Private history, other items and source passages stay out of the planning request.

1. The server validates the proposed questions and rejects duplicate steps, cycles, forward references and oversized plans. Independent searches use the existing permission-filtered retrieval. Reviews use only freshly authorised citations from their declared inputs. A generated answer never becomes another worker’s source.
2. Call the same method with the same authorised actor, scope, reference and policy to resume interrupted work. A five-minute database lease excludes competing attempts. Each model reservation renews it. The database stores the plan, timing, status, request count and evidence references. Ordinary replay and background checks reopen the original pages without regenerating prose. In a private interactive research reply, a search result whose source text is in a different language from the question can generate and verify a fresh answer from the same cited pages. This uses the remaining assignment allowance, normally two calls plus any authorised retries. The server stores no generated answer. If the allowance is insufficient, a labelled original excerpt requires a fresh access check. A changed assignment or group version stops stale work. With automatic replanning disabled, reload the current state and request a new plan explicitly.
3. Inspect `report.mode` (`direct` or `delegated`), `status` (`verified`, `partial` or `blocked`), `calls` and `steps`. The step status covers the proposed questions only. See [objective completion verification](#objective-completion-verification) to check the original request. The English or Arabic attachment leaves participant reports and completion unchanged. Recheck the original chat, version, recipients and permissions before delivery. Verify the resulting message in Teams separately.

See the [runner tests](test/orchestration.test.ts) and [live checkpoint](../../TEAM.md#dynamic-agent-orchestration).

### Dynamic capability discovery

The [discovery service](src/capabilities.ts) checks the assignment, current audience, organisation policy, connected libraries and model functions before the planner runs. Private and group runs and background refreshes do this automatically. The authenticated server can also inspect availability without spending model requests.

```ts
const availability = await brain.discover(memory, task);
const shared = await group.discover(currentRef, item.id);
```

Each observation contains `status` (`success` or `warning`), `summary`, `next_actions` and `artifacts` with `sources`, `tools`, `procedures` and `actions`. Keep the observation on the server. It grants no permissions. The planner receives only the eligible tool names alongside the screened planning inputs. Page text, citation links, identities and grants stay out of the planning request.

- **Search** requires a connected SharePoint library, the approved planner, generation, verification and query embedding. A search can still find no readable evidence.
- **Procedure lookup** requires `procedure` in policy, the [knowledge graph](#knowledge-graph) and [live authority checks](#linked-sources-and-conflicts). Enable `knowledgeGraph: true` and run the approved extraction and verification worker first. Discovery matches a record code in the objective to either end of a procedure relationship, including codes with Arabic digits. Without a code it looks for a complete entity label in the objective. It checks up to 60 candidate passages and selects up to six that every reader can access and that `conflictResolution.authority` marks `authoritative`. The observation returns citations. The worker reads only the selected passages and rechecks authority for the actual question. A document cannot authorise an action.
- **Private message search** requires the [Microsoft 365 reader](#private-microsoft-365-search) or [Gmail or Slack reader](#gmail-and-slack-search) and a current delegated grant for that source. It can operate before a SharePoint index exists.
- **Review** requires a document search, private message search or procedure lookup and room for at least two steps. Reviews depend on earlier verified evidence.

With no eligible research tools, a new run returns `blocked` with `limit: "capabilities"` before calling the model. An invalid identity, audience or denied policy can reject the request. If a procedure becomes unavailable, dependent reviews wait while independently authorised searches can finish. Replaying a run checks its evidence again. Discovery uses the existing tables and makes no model calls. Graph indexing and execution have their own model costs.

After verified research, the assignment owner can check the [Outlook draft](#outlook-draft-approval) option privately.

```ts
const source = { ...report.reference, planRevision: report.planRevision };
const options = await drafts.discover(source, approvalDeadline);
```

For a shared work item also pass its `item` ID in `source`. The check requires an enabled Outlook resource, a connector with `create` and `readByOperation`, current evidence, a future deadline and a delegated grant for the `discover` phase with null content. It cannot create a draft. Rechecking mail evidence can require Outlook reads. A returned `outlook_draft` action can lead to a private preview. The [private action planner](#plan-a-draft-from-verified-research) can prepare the proposal. Preview, approval and execution still require separate checks.

See the [discovery tests](test/capabilities.test.ts), [draft tests](test/drafts.test.ts) and [two-person walkthrough](../../TEAM.md#dynamic-capability-discovery).

### Private Microsoft 365 search

The [message reader](src/messages.ts) runs on demand in the original employee’s private assignment. Select Outlook and Teams independently in [source management](#source-management). Add `outlook` or `teams` to that assignment’s allowed tools and advance its policy revision. Offer only sources the employee requested and the organisation permits. For Teams select individual chat IDs. For Outlook select the resource covering the employee’s own mailbox. A shared mailbox, Teams channel, group run or background watch cannot use this path.

```ts
const brain = companyBrain({
  ...approvedConfiguration,
  orchestration: currentLimits,
  microsoftMessages: {
    delegated: async (tenant, source, request) =>
      broker.currentMessageAccess(tenant, source, request),
  },
});

const available = await brain.discover(memory, task);
const report = await brain.orchestrate(memory, task);
```

The broker is a host dependency. It must verify the delegated token, tenant, employee, assignment, permitted purpose and current consent on each call. Return `null` to deny, or `{ tenant, actor, revision, resources, token }`. Return only admin-selected resource IDs this employee can use. Advance `revision` whenever authority changes. The server compares the grant and selection again on each read. Keep the token out of application logs.

- **Outlook** uses delegated `Mail.Read` for [mailbox search](https://learn.microsoft.com/en-us/graph/search-query-parameter) and [current message text](https://learn.microsoft.com/en-us/graph/api/message-get?view=graph-rest-1.0). Search returns up to six identifiers. Drafts are excluded.
- **Teams** uses delegated `Chat.Read` for [message search](https://learn.microsoft.com/en-us/graph/search-concept-chat-messages) and [individual chat reads](https://learn.microsoft.com/en-us/graph/api/chatmessage-get?view=graph-rest-1.0). The server filters up to 25 search hits against allowed chat IDs before fetching at most six messages. It discards snippets. When a message link is absent it builds a [Teams link](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/build-and-test/deep-link-teams) from the checked chat and message IDs.

A message step has a self-contained `question`, no dependencies and a short literal `query` of up to 160 characters. The server rejects arbitrary fields and search operators. A review can combine current messages with SharePoint passages. A stored reference binds the message ID, source revision, grant and content fingerprint. The runner checks the original again before model use, disclosure and draft approval. The private assignment stores questions, search phrases and references. It keeps message text out of the shared index and the saved plan.

These bounded searches cannot prove that a mailbox is empty or that every match was found. The reader uses the first 2,400 UTF-16 code units of screened message text and metadata. Attachments, linked files and shared mailbox access remain outside this reader. See the [operations checks](test/operations.test.ts) and [live walkthrough](../../TEAM.md#microsoft-365-operations-and-destination-checks).

### Gmail and Slack search

Enable each source separately in [source management](#source-management). Include `gmail` or `slack` in the assignment's permitted tools. Provide only configured [readers](src/connected.ts) to `companyBrain`. Searches are bounded, initiated in a private assignment and excluded from background refresh and company indexing.

```ts
const brain = companyBrain({
  ...approvedConfiguration,
  orchestration: currentLimits,
  gmail: { delegated: broker.currentGoogleGrant, authorizeFile: policy.allowGoogleFile },
  slack: { delegated: broker.currentSlackGrant, authorizeFile: policy.allowSlackFile },
});
```

Each `delegated(tenant, request)` must independently authenticate the employee, validate the consent and provider identity, and return `null` or a fresh `{ tenant, actor, subject, resources, revision, token }`. The subject is the linked Google subject or Slack user ID. Resources must be a subset of the admin selection. Advance the grant revision on a change of scope. Keep tokens out of cards, logs and PostgreSQL.

- **Gmail** uses [message list](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list) and [message read](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get) for the linked user's own mailbox. The reader checks up to six results, skips drafts, trash and spam, and uses UTF-8 plain text or an HTML text fallback. Resources represent eligible employee mailbox scopes.
- **Slack** uses [Real-time Search](https://docs.slack.dev/reference/methods/assistant.search.context/) with an employee user token. Also return `workspace` and approved `workspace:channel` IDs in `resources`. Private channels require explicit `privateChannels: true` after both grants. Results must match the workspace and selected channel. Direct messages are excluded. A later search must find the same timestamp and content to reuse a message.
- **PDFs** require an independent `authorizeFile(tenant, request, file)` decision. Without it the reader skips files. The reader checks [Gmail attachments](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages.attachments/get) or [Slack file metadata and sharing](https://docs.slack.dev/reference/methods/files.info/), extracts approved PDFs with the existing PDF worker and includes page numbers and a content digest in the citation. A changed or unreadable source cannot verify an earlier answer.

Search returns at most six passages. It can miss a result, including text later in a long message or a file. Never infer completeness from an empty result. Review the [provider and consent requirements](../../tech_stack.md) before activation and run the [connected reader checks](test/connected.test.ts).

### GitHub search

Include `github` in the permitted tools and supply `github: { delegated: broker.currentGithubGrant }` to `companyBrain`. The subject is the employee's numeric GitHub user ID. Each resource is one approved repository in lower-case `owner/name` form.

The [reader](src/github.ts) sends only `GET` requests. It looks for the topic in [code](https://docs.github.com/en/rest/search/search#search-code), commits, issues and pull requests. For a question about recent changes it starts with the latest 50 commits and recently updated issues. It opens up to six originals with a fresh grant and cites them at `github.com`. File citations link to the exact lines. Commit author names and usernames are included. Email addresses are not.

An approved repository the employee cannot open supplies nothing. A rate limit, rejected token or mismatched record stops the search. Before an answer appears the original is read again. An edited file or issue invalidates earlier evidence. Likely key files such as `.env` and `.pem` are never opened, and the organisation's content policy screens everything else.

GitHub code search covers the default branch and files under 384 KB. It allows each employee ten requests a minute. Issue comments, code differences, PDFs, other branches and other binary files are outside this reader. A renamed repository must be approved again under its new name. The [offline checks](test/github.test.ts) use invented repositories. No live GitHub account has been tested.

### Dynamic specialist creation

The [runner](src/orchestration.ts) uses the validated plan to decide when to create [temporary specialists](src/specialists.ts). One reachable question stays direct. A disabled operation and reviews waiting on it do not count towards forming a team. When multiple questions can run, each ready task gets one specialist for its own objective. `parallelism` limits concurrent work. A verified step that can be reopened needs no new worker.

Each specialist gets one operation. Search uses the current audience’s authorised libraries. A procedure check gets only the matched governing passages. A reviewer gets only the verified pages from its declared dependencies. Empty review or procedure evidence blocks the task. A reviewer may request help if enabled. Only the coordinator can amend the plan. Workers cannot change permissions, approve drafts or send messages. They use the organisation’s configured provider through the existing reader. Creating a specialist adds no model request.

Set the optional positive integer `maxCallsPerSpecialist` in the organisation’s `orchestration` policy and advance its `revision` when changing limits. Without a separate cap, each specialist can use at most the assignment allowance remaining when it starts. The total `maxModelCalls` always applies, including the planner. Each model reservation charges the applicable counters in one PostgreSQL update. A failed call still consumes that reservation. Retries and reordering an unchanged interrupted task preserve the ID and spent calls. A replacement task gets a fresh ID within the same remaining plan budget.

The host can inspect activity while orchestration is running. Use the initiating employee’s authenticated context and the current assignment reference. For a shared task, use the same group session and work item as the run.

```ts
// Personal chat
const active = await brain.activeSpecialists(memory, task);
const update = cards.specialists(active);

// Group chat in its own authenticated request
const sharedActive = await group.activeSpecialists(currentRef, item.id);
const sharedUpdate = cards.specialists(sharedActive);
```

The server returns the current plan revision, step number, objective, operation, dependencies, start time, specialist ID and call counts for active work only. It checks the audience, policy, tool and lease. The English and Arabic cards display responsibility, question and dependencies. Keep IDs and usage on the server. `cards.specialists([])` returns `null`. Clear an obsolete activity display and use `cards.evidence(report)` for the outcome. Check the current version and delivery audience again before replacing a chat message. An empty list alone cannot establish completion.

The final report pairs `step.specialist` (ID, calls and cap) with the step’s question, tool, dependencies, times, status and permitted citations. A successful step requires fresh verifiable evidence. An interruption, missing permission, exhausted budget or unavailable input stops work. Completed and expired workers disappear from active results. The existing assignment checkpoint holds the receipt. No database migration is needed.

See the [orchestration tests](test/orchestration.test.ts) and [live walkthrough](../../TEAM.md#dynamic-specialist-creation).

### Autonomous specialist coordination

To enable this for an organisation, set `allowSpecialistHelp: true` in the existing orchestration policy, allow `review` and at least one lookup, set a positive `maxReplans` and advance `revision`. This is off by default. It applies to private and shared runs and separately authorised background refreshes. No schema upgrade is needed beyond the existing [assignment tables](assignments.sql).

A reviewer can request help once when a named record is missing from its inputs or the answer provider explicitly reports missing evidence. A refusal, malformed answer, unsupported claim or conflict cannot start a lookup. The Gemini, OpenAI and Claude adapters support `requestHelp`. Custom adapters can implement [the same method](src/coordination.ts) and call the optional third argument to `generate` only for a genuine evidence gap when returning no claims. When conflict checks are enabled, the provider also needs `compare`.

1. The coordinator waits for running jobs to settle. It checks audience, policy, sources, step capacity, remaining revisions and model allowances. Each proposal costs one assignment call. The reviewer keeps its original ID and remaining budget.
2. The provider receives the screened assignment brief, the review and prerequisite questions, and eligible lookup names. It can suggest one question for `search` or `procedure`, or decline. The service rejects extra fields, writes, nested reviews and duplicate dependencies.
3. A matching operation and normalised question can reuse an existing lookup. Concurrent requests can share one helper. The service validates the whole graph and records one revision per batch of accepted changes. Each helper works under the original audience and source permissions. The reviewer reopens the original sources and skips another model call if the helper returns only pages it has already seen.
4. Check `report.change === "help"` for the latest revision and `step.help` for `added`, `reused`, `declined` or `limit`. A lost proposal consumes its reserved call. The runner does not repeat it on replay. An interrupted helper can resume from its checkpoint. A verified review confirms the cited evidence only.

See the [coordination tests](test/orchestration.test.ts), [procedure authority checks](test/capabilities.test.ts) and [two-person walkthrough](../../TEAM.md#autonomous-specialist-coordination).

### Objective completion verification

A plan can succeed while omitting part of an assignment. `report.status` describes the planned evidence steps. Use `report.completion` for the separate assessment of the original request. Neither field changes a participant’s progress or confirms delivery in Teams.

Apply the updated [assignments.sql](assignments.sql) after [schema.sql](schema.sql). Enable the check through the organisation’s existing server-side `orchestration` callback and advance its policy `revision`. Choose the target from the authorised assignment before running the planner.

| `objectiveVerification` | What the host can verify |
|---|---|
| Omitted | Existing behaviour. No assessment or additional provider call. |
| `"research"` | Whether the cited passages cover the research objective, constraints and completion check. |
| `"destination"` | Assess research and keep the external outcome open for independent confirmation. |
| `{ outlookDraftIntent: expectedIntent }` | Use only when the requested outcome is saving that specific approved Outlook draft. Bind the same stable `intent` used for the [draft proposal](#outlook-draft-approval). |
| `{ outlookSendIntent: expectedIntent }` | Verify one [approved email](#send-an-outlook-email) against the employee’s Sent Items. The send intent must be independent of any saved draft. |

Once all planned steps have verified evidence, the [verifier](src/completion.ts) uses one additional call from `maxModelCalls`. The Gemini, Claude and OpenAI adapters implement `Models.verifyObjective`. A custom adapter must return one ordered check per requirement. The provider gets the requirements and deduplicated cited passages with partial extraction flags. An Outlook target adds only the operation type. Group reviews use the shared goal or the selected item and decision. The model never receives the private assignment behind that item, draft content or mailbox details from this check.

| `report.completion.status` | Interpretation |
|---|---|
| `verified` | Research coverage passed. Each requirement has evidence with one-based `step` and `citation` numbers and a verbatim excerpt. |
| `incomplete` | Inspect `checks` for missing requirements. Each `gap` quotes the original wording. |
| `destination_required` | The result still needs confirmation at its destination. |
| `blocked` | Some steps lack evidence, the budget ran out or the verifier could not return a valid result. |

A failed check leaves authorised research visible. Incomplete or blocked research cannot authorise a new draft or email or advance a background watch. The service reopens the cited pages and checks permissions before reusing a receipt. The model assesses meaning. Server checks enforce the response shape, verbatim excerpts and explicit record references, including Arabic digit variants. These checks cannot guarantee a model has recognised every implicit requirement.

For a bound draft, use the latest private `drafts.execute(operation)` or `drafts.reconcile(operation)` result. Only the matching intent with current evidence and independent Outlook read-back returns `result.completion?.status === "verified"`. The research report stays separate. Confirming a draft never means a message was sent.

See the [orchestration tests](test/orchestration.test.ts), [draft tests](test/drafts.test.ts) and [live walkthrough](../../TEAM.md#objective-completion-verification).

### Human clarification and escalation

Apply [assignments.sql](assignments.sql) and advance the server policy `revision`. To opt in, set a positive `maxReplans` and return `humanInput: { responder }` in the organisation's `orchestration` callback. Use the authenticated owner for personal chat. For a shared assignment, the organisation can supply `{ responder, escalateTo }` with two distinct IDs from the current roster. Resolve the same route for every authorised participant. Omit `humanInput` to disable the feature.

The planner can flag one material choice with a `clarify` step. The runner holds dependent work, finishes independent searches and checkpoints one question before releasing the lease. A source conflict, a verified gap in the original request, an explicit request for more evidence or an unsupported action can also need direction. A provider failure, rejected claim or outstanding destination check alone leaves the result blocked or awaiting confirmation. The planner is instructed to avoid credentials and approval requests. The host must still screen model questions and replies for sensitive data. A reply cannot grant approval.

1. Check `report.humanInput` separately from step and objective status. The report is for the initiating host. Associate its request ID with the current chat, reference and item on the server. Resolve display names for the permitted audience. The host handles delivery and confirms the message in the connected app.
2. Read the current question under the assigned participant's verified identity. In private chat use `brain.pendingInput(memory, ref)`. In a group use `group.pendingInput(ref, itemId)`. Omit the item only for a shared goal with no work items. Recheck the audience and reference before displaying `cards.clarification(question)`. The English and Arabic cards require Adaptive Cards 1.3.
3. Submit the activity's untrusted value through the matching session. An answer carries `{ action: "answer", request, answer }`. A handoff carries only `{ action: "escalate", request }`. Use the authenticated activity ID and the server's stored assignment reference. Reject stale or mismatched submissions. After an uncertain response, read the latest assignment and question before acting again.

```ts
// Personal chat
const result = await brain.submitInput(memory, ref, activityId, value);
if (result.status === "answered") {
  const updated = await brain.orchestrate(memory, result.reference);
  // Check the new report and original chat before delivery.
}
```

```ts
// Shared chat under the current responder's identity
const result = await group.submitInput(ref, activityId, value, itemId);
if (result.status === "escalated") {
  // Replace the old request mapping. Recheck access for the new assignee.
  const next = result.humanInput;
} else {
  // Only the initiating employee can resume this run in their authorised session.
  const nextReference = result.reference;
}
```

The assigned person can pass the question to the configured backup once. The previous token expires. There is no timer, external notification or automatic expansion of the audience. The [service](src/clarifications.ts) screens both the question and reply. The reply becomes a private constraint, an appended item decision or a revision of the shared goal. It cannot grant access, change reported progress to done, establish a fact or enter the Company Brain. Shared edits must fit the existing 2,000-character limit including the previous text and question. If no space remains, revise the item or goal directly.

Reopening a pending question checks current sources without new model calls. A new plan requires remaining budget and revision capacity. Recheck changed constraints and decisions. Unchanged work can reuse freshly authorised pages. A background refresh that needs a decision stops its watch. Register a new watch only after the resumed research verifies.

See the [runner tests](test/orchestration.test.ts) and [two-person release check](../../TEAM.md#human-clarification-and-escalation).

### Adaptive replanning

Enable this for an organisation by returning a positive integer `maxReplans` from the existing policy callback and advancing its `revision`. Omit the field or use zero to keep the single-version behaviour. Apply [assignments.sql](assignments.sql) first. The upgrade preserves existing runs. Each replacement plan counts toward `maxReplans`. Every model request, including a failed proposal, counts against the same `maxModelCalls` allowance across compatible revisions and restarts.

- **Instructions change during work.** The runner waits for active workers to settle, discards stale results and checks the latest authorised assignment. A replacement planner receives the current brief and the reason for the change. It receives no superseded questions, replies or private chat history. An unrelated group update can keep the current graph without another planning request.
- **A cited page changes.** When a citation fails its live check, the planner receives the screened questions, tools, dependencies and affected flags. It can add searches and change review dependencies. The service rejects a revision that drops a question or changes its tool. It never passes source text, document identifiers or earlier answers to the planner. Unrelated interruptions wait for an explicit retry.
- **Work remains valid.** The [runner](src/orchestration.ts) matches the exact question, operation and verified dependencies even if the order changed. It reopens the source for every current reader. A changed constraint, completion check, group decision or prerequisite prevents reuse of affected work. The [database lease](src/runs.ts) binds the run to its actor, audience, purpose, assignment, source configuration and policy. Pauses, handoffs, a new audience or permission loss stop automatic continuation.
- **The assignment is idle.** The host can invoke orchestration with a current reference or explicitly register verified research for [background refresh](#background-orchestration). Stale starting references are rejected.

Check `report.reference` against the latest assignment and group version before delivering a card. It may have advanced during the call. `planRevision` starts at one. `change` identifies the latest revision, `steps[i].reused` marks retained evidence and `limit` explains a stop for budget or replanning capacity. A blocked correction can have no steps. The result card does not change reported progress or authorise an external action.

See the [measured checks and two-person walkthrough](../../TEAM.md#adaptive-replanning).

### Background orchestration

Use the [assignment worker](src/background.ts) to refresh previously verified research while a chat is idle. It is off until the host explicitly registers that assignment. Apply [schema.sql](schema.sql) and [assignments.sql](assignments.sql) in order. Schedule the upgrade for a time when PostgreSQL can populate and index an opaque file ID for each existing PDF. No new embeddings are needed for this migration.

1. Enable [adaptive replanning](#adaptive-replanning) for the organisation. Supply a separate live background grant for the employee, conversation, assignment and selected work item. Check the grant, expiry and spending authority in `authorize(target, action)` for `watch`, `resume` and `stop`. A library indexing grant cannot authorise employee work.
2. Have `resolve(target)` reconstruct the matching [private memory](#private-assignment-memory) or [group options](#multiplayer-collaboration) from verified identities, the live roster and delegated access. Return `null` if the original identity or conversation cannot be verified. Keep these callbacks and their credentials on the server.
3. Register the exact result of the foreground run. The service checks the saved actor, plan revision and citations. A duplicate registration returns the same watch ID. Keep that ID with the host's authorised assignment reference.

```ts
import { runBackgroundWorker } from "./packages/company-brain/src/index.ts";

const queue = brain.background({
  authorize: checkCurrentBackgroundGrant,
  resolve: resolveAuthorisedContext,
});

// In the authenticated host, after the employee's private run
const watchId = await queue.watch({ kind: "personal", actor, conversation }, report);

// For a shared run, use its verified group destination and selected item
const sharedId = await queue.watch({ kind: "group", actor, conversation: destination, item: item.id }, sharedReport);
```

Run the loop separately from the PDF indexer and HTTP handlers. Rebuild the same scoped service in the worker process. Aborting the loop lets the current run finish. To stop a specific registration, call `await queue.stop(watchId)` from the authorised host. Deleting the assignment also removes the watch.

```ts
await runBackgroundWorker(queue, abortSignal, configuredPollIntervalMs, handleWorkerEvent);
```

- Each poll compares saved versions with current instructions, group activity and cited PDFs, including the origins of linked citations. A changed PDF waits for indexing. Unrelated files and idle polls do not call the model. Multiple edits can collapse into one run against the latest brief. A dispute waits for a decision.
- The worker claims one eligible row at a time. A six-minute lease covers the runner's five-minute lease and renews before model requests. Recovery keeps the existing request count and replanning allowance. An unrelated group change can reuse a verified plan. Changing the assignment purpose breaks continuity even if the previous purpose is restored before the next poll.
- The [loop](src/worker.ts) reports `refreshed`, `pending` or `stopped` with the opaque watch ID. A polling error gives `worker_error`. A scheduler can instead call `queue.next()` once and also receive `idle`. A late correction can leave a newer version pending. Changed authority, a removed citation, exhausted limits or an unsuccessful run can stop a watch. Recheck the cause and run again in the foreground before registering again.
- Treat these events as status only. A refreshed checkpoint contains evidence references. Reopen it with the current private or shared orchestration method, check access and verify any Teams delivery separately. The worker cannot send a message, create a draft, approve an action or mark work done.

See the [offline evidence and live test](../../TEAM.md#background-orchestration).

## Assignment execution

Use the [coordinator](src/execution.ts) in the owner's verified personal conversation. Apply [schema.sql](schema.sql) then [assignments.sql](assignments.sql) on the same database. Configure [intake](#natural-language-assignment-intake), [objective verification](#objective-completion-verification) and, when available, a [clarification route](#human-clarification-and-escalation).

```ts
const run = brain.execution(memory, {
  resolve: host.currentAssignmentActions,
  documents: {
    connector: sharePointDocuments(approvedSharePointHost, broker.currentDriveGrant),
    authorize: policy.allowDocument,
  },
  draft: approvedDraftOptions,
  send: approvedSendOptions,
});
const result = await run.start(opening);
if ("reference" in result) {
  const card = cards.execution(result);
  // Recheck the original personal conversation and current access before delivery.
}
```

The host reconstructs the service for each authenticated activity. Keep the assignment reference on the server. Route the current card's decision to `run.decide(ref, activity.value)`, an answer or escalation to `run.answer(ref, activity.id, activity.value)` and recovery to `run.resume(ref)`. A non-assignment or a concurrent intake returns `ignored` or `in_progress`. Results that need clarification or approval carry the next private card. The host handles delivery separately.

| Intended result | Organisation policy | Authenticated host selections |
|---|---|---|
| Research | `objectiveVerification: "research"` | No destination |
| One or more Word files | `objectiveVerification: "destination"` and ordered `documentIntents` | Matching `documents` in order |
| Optional files followed by one Outlook draft or send | The matching [Outlook intent](#objective-completion-verification) and, for files, `documentIntents` | Optional `documents` then one `mail` |

**Bind the request.** The host supplies `resolve(chat, assignment)` from authenticated selections. Return `null` on denial. Keep identifiers, destinations, recipients, activities and absolute deadlines stable across retries. A model, retrieved document or card submission cannot set them. Each document needs `{ intent, title, drive, folder, name, expiresAt }`, a selected SharePoint drive and a distinct `.docx` destination. To replace a whole document, explicitly bind `replace: { id, version }` to the current item ID and eTag. A mail step requires `{ action, intent, request }` with `outlook_draft` or `outlook_send` and the matching [Outlook request](#send-an-outlook-email). The number of document intents is bounded by `maxSteps`.

**Approve each effect.** [Document preparation](src/documents.ts) reserves two calls per file from the run's model allowance for cited findings and verification. The [Word writer](src/word.ts) builds a deterministic document of up to eight cited findings. A preview shows the exact text, file path, replacement warning if applicable and expiry. Verify source disclosure rights for everyone with access to the destination, including inherited folder access, using `authorize(chat, phase, source, request, content)`. Check compose, preview, write and read-back separately. Check every intended mail recipient against linked material through the Outlook policies. Sharing a link never grants file access.

**Verify the destination.** The [Graph adapter](src/document-drive.ts) expects the approved SharePoint hostname and `delegated(target, phase)` returning `{ tenant, actor, drive, token }` or `null`. It checks the target before and after creating an [upload session](https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession?view=graph-rest-1.0), limits the generated file to 1 MiB, then [reads the file](https://learn.microsoft.com/en-us/graph/api/driveitem-get-content?view=graph-rest-1.0) and compares bytes, item, location and version. Session and download URLs stay transient. Test simultaneous editor changes with the tenant before enabling replacements.

**Resume safely.** PostgreSQL claims each document intent once before dispatch. A lost response leaves it open for a read-back. Earlier outputs must verify again before a later action. A mail preview includes verified document links and requires its own decision. A standalone Outlook handler cannot approve a coordinated message. Only `verified` confirms the selected outcome. For sends this covers Sent Items. A `changed`, `uncertain`, `blocked` or `rejected` result stops progression. Preserve completed steps and investigate unknown outcomes before starting a new intent. See [execution tests](test/execution.test.ts) and the [two-person checkpoint](../../TEAM.md#coordinated-assignments-and-connected-evidence).

## Outlook draft approval

The [draft service](src/drafts.ts) accepts one plain-text Outlook draft proposal for an authorised assignment owner. It uses a verified private or shared research plan. The employee reviews the exact mailbox, recipients, subject, body and expiry in the original personal Teams chat. A group chat never receives the approval card. This service only saves drafts. [Sending](#send-an-outlook-email) requires a separate request and approval.

### Plan a draft from verified research

For a private draft request, configure `objectiveVerification: { outlookDraftIntent: stableIntent }` in current policy, enable the selected Outlook resource and apply the updated [assignment schema](assignments.sql). Use the same intent for one logical draft across corrections and retries. The organisation’s model needs `plan`, `verifyObjective` and `planDraft`. The OpenAI, Gemini and Claude adapters implement these methods. Resolve recipients from the authenticated interaction and company policy. Never take a destination from a retrieved message or a model response.

```ts
const drafts = brain.drafts(memory, {
  outlook: outlookDraftConnector(resolveDelegatedMailbox),
  authorize: currentDraftGrant,
});

const planned = await drafts.plan(task, {
  activity: verifiedActivityId,
  to: confirmedRecipients,
  expiresAt: approvalDeadline,
});

if (planned.state === "pending") {
  const privateCard = cards.draft(planned.preview);
  // Bind the preview to the original private Teams conversation and operation.
}

// In the verified handler for a later approval or rejection in that chat.
const outcome = await drafts.decide(activity.value);
if (outcome.state !== "rejected") {
  const resultCard = cards.draftResult(outcome);
  // Recheck the current audience and verify delivery separately.
}
```

`plan` runs or reopens the evidence plan. A `blocked` result carries its report, including any pending question. An exhausted allowance returns `budget`. An unavailable grant, invalid proposal or competing attempt can return `unavailable`. Only `pending` has a preview. The [action planner](src/draft-planning.ts) receives the private brief and freshly authorised excerpts. It can decline or propose a subject and plain text with exact evidence references. The server checks quotation matches and rejects extra fields. The employee must review the facts, wording and recipients before approving.

The composition request reserves one call from the same run. Redelivering a pending request with matching activity, deadline and recipients reopens it. A new activity after a correction needs a new approval. An attempted write keeps its operation ID even if its outcome is unknown. `decide` rejects or saves exactly the approved draft and independently checks Outlook. A repeated approval after dispatch only reconciles the original operation. Use `reconcile(operation)` to check it again after an outage.

The host implements `resolveDelegatedMailbox(target, phase)`. Return a fresh `{ tenant, actor, mailbox, token }` for the verified owner’s own mailbox or `null`. Bind the mailbox to the delegated account at the token broker. The [Graph connector](src/microsoft.ts) uses [draft creation](https://learn.microsoft.com/en-us/graph/api/user-post-messages?view=graph-rest-1.0) with delegated `Mail.ReadWrite`. It stores a [single-value property](https://learn.microsoft.com/en-us/graph/api/singlevaluelegacyextendedproperty-post-singlevalueextendedproperties?view=graph-rest-1.0) on the draft. Verification [looks up the operation](https://learn.microsoft.com/en-us/graph/api/singlevaluelegacyextendedproperty-get?view=graph-rest-1.0), checks [attachment IDs](https://learn.microsoft.com/en-us/graph/api/message-list-attachments?view=graph-rest-1.0) including inline files and reads the same version back. Only a current verified result can offer an Outlook link. This connector only creates and verifies drafts.

### Review a host-supplied proposal

Apply [schema.sql](schema.sql) and [assignments.sql](assignments.sql) in order on the same database. Enable the correct Outlook resource in [source management](#source-management). The authenticated host supplies the proposed text, recipients, deadline and stable logical request ID. The evidence planner remains read-only. A proposal can originate in the authorised interaction, but a model response or a PDF cannot approve it.

```ts
// Server-side, after authenticated private intake and verified research.
const drafts = brain.drafts(memory, {
  authorize: checkDraftAuthority,
  outlook: delegatedOutlookConnector,
  group: verifiedGroupOptions, // omit for private research
});
const preview = await drafts.propose({
  intent: originalRequestId,
  activity: proposalActivityId,
  source: { ...report.reference, planRevision: report.planRevision, item: selectedGroupItemId },
  content: { to: recipientAddresses, subject, body },
  expiresAt: approvalDeadline,
});
const attachment = cards.draft(preview);
```

Use the same `intent` for every revision and retry of one requested draft. Keep the same `activity` and deadline on a replay. Give each corrected proposal a new activity ID. Omit `item` for private research or a group goal. The server reopens every stored proof and checks every current reader. An incomplete plan, invalid item, disabled connector or failed grant blocks approval. Use `drafts.preview(operation)` to restore a pending review after restart.

```ts
// Rebuild the service for the authenticated personal activity and check
// its original message binding before accepting an approval or rejection.
const decision = await drafts.submit(activity.value);
if (decision.state === "approved") {
  const result = await drafts.execute(decision.operation);
  const receiptCard = cards.draftResult(result);
  // Recheck the destination and verify delivery in the employee's personal chat.
}
```

The organisation's `authorize(chat, phase, source, content, expiresAt)` callback returns `null` to deny, or `{ revision, resource, mailbox }` from current policy. Check the original actor's live delegated grant, allowed recipients, data disclosure, approval scope and deadline. Authorise `discover`, `compose`, `preview`, `approve`, `reject`, `create` and `verify` independently. Discovery, composition and verification receive no content. Verification can reconcile a prior attempt after approval expiry. The first path supports one authorised owner approving their own draft. Deny it if the organisation requires another approver.

### Connector and recovery

The server includes a [Microsoft Graph adapter](src/microsoft.ts) for [OutlookDraftConnector](src/drafts.ts). The teammate owns the live identity and consent integration. Both methods operate under the verified tenant, actor and mailbox. The connector must recheck the delegated grant at the destination, associate the operation ID with the saved draft, and avoid automatic create retries.

- `create(target, content)` saves only the exact plain-text proposal. It preserves confirmed To, CC and BCC lists. It cannot attach files or send. A returned success does not establish completion.
- `readByOperation(target)` independently retrieves that operation, including after a lost response. Return `null` when the result cannot be established uniquely. The service compares the identity, mailbox, operation, message ID, version, draft flag, recipients, text, copies and attachment flag. It normalises CRLF to LF. Changes require human review. It never overwrites a manual edit.
- `drafts.reconcile(operation)` reads only. A dispatch reserves the operation before contacting the connector. A crash between those events can leave an uncertain operation even if no draft exists. Keep it unresolved until the destination can confirm the effect. Never use a new intent to bypass an uncertain outcome.

A verified result covers only the approved draft. A stale result records a historical effect separately from the current assignment. An uncertain or changed result leaves the assignment open. The [database](assignments.sql) stores private proposal text only while pending or approved. Rejection, supersession or dispatch clears it. Expired rows still need scheduled retention cleanup. Keep the content out of diagnostics, shared work, model inputs and company knowledge. See the [offline tests](test/drafts.test.ts) and [live handoff](../../TEAM.md#outlook-draft-approval).

## Send an Outlook email

Use this path for an explicit request to send a new email, reply, reply to all or forward from the employee’s own Outlook account. The proposal uses verified private assignment evidence. The employee approves the exact message in their original personal Teams chat. Saving a draft remains a separate operation. See [attachments, replies and forwarding](#attachments-replies-and-forwarding) for the additional authorisation checks. The send service uses plain text and cannot accept an external draft ID or send from a background worker.

1. Apply the updated [assignment schema](assignments.sql) before enabling the service. It marks existing approvals as `outlook_draft`. Enable the employee’s Outlook resource, confirm delegated access for the sender and advance the organisation’s policy revision.
2. Bind `objectiveVerification: { outlookSendIntent: stableIntent }` to the verified request. Keep the same ID across retries and corrections of that request. The host must verify the employee requested sending and confirm the recipients independently. A model, source, tool response or draft approval cannot grant send authority.
3. Provide a separate `authorizeSend(chat, phase, source, content, expiresAt)` policy. Return `null` to deny or `{ revision, resource, mailbox }` for the current employee’s verified primary SMTP address. Check the organisation, assignment, permitted recipients, disclosure rules, employee authority and expiry. Deny this path when the organisation requires additional approvers. Check `discover`, `compose`, `preview`, `approve`, `reject`, `send` and `verify` independently. Discovery, composition and verification receive null content. Read-back can continue after approval expires.
4. The host’s `resolveSendMailbox(target, phase)` must validate a fresh delegated token bound to the same tenant, employee and mailbox on every call. Return `{ tenant, actor, mailbox, token }` or `null`. Check delegated [Mail.Send for submission](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0) and [Mail.Read for verification](https://learn.microsoft.com/en-us/graph/api/message-get?view=graph-rest-1.0). Do not retry POST requests in the host, HTTP transport or proxy.

```ts
const outbox = brain.outbox(memory, {
  outlook: outlookSendConnector(resolveSendMailbox),
  authorizeSend: currentSendGrant,
});

const planned = await outbox.plan(task, {
  activity: verifiedActivityId,
  to: confirmedRecipients,
  expiresAt: approvalDeadline,
});
if (planned.state === "pending") {
  const approvalCard = cards.draft(planned.preview);
  // Deliver privately and bind the card to this actor, conversation and operation.
}

// In the later authenticated handler, verify that binding before calling decide.
const outcome = await outbox.decide(activity.value);
if (outcome.state !== "rejected") {
  const receiptCard = cards.draftResult(outcome);
  // Check the audience again and verify delivery of the card separately.
}
```

The planner can propose only the subject and text with supporting quotes. The send preview lists the sender, every recipient, subject, body and expiry. The main button reads **Send email**, **Send reply**, **Reply all** or **Forward email**. The employee can also choose **Reject**. The only accepted card data is the action (`approveSend` or `rejectSend`) and the operation ID. For corrected content, use a new activity and require a fresh preview. Restore a pending card with `outbox.preview(operation)`.

The [connector](src/microsoft.ts) submits the approved message once through the corresponding Microsoft Graph operation. The outgoing [custom header](https://learn.microsoft.com/en-us/graph/api/resources/message?view=graph-rest-1.0) `x-diraya-reference` contains a hash of the random operation ID. Recipients may see it. A [202 response](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0) leaves the outcome open. For direct submissions the connector checks up to 50 [Sent Items](https://learn.microsoft.com/en-us/graph/api/mailfolder-list-messages?view=graph-rest-1.0) header records starting five minutes before dispatch to allow for clock differences. A truncated page, missing header or ambiguous match leaves the result uncertain. A previously confirmed operation uses its stored message ID.

Use `outbox.reconcile(operation)` after a timeout or delayed mailbox update. It only reads. Verification checks the unique reference, sending account, sent time, non-draft status, recipients, subject, body, copies, reply addresses, attachments and version. `completion.target === "outlook_send"` confirms the matching Sent Items copy for the current assignment. Recipient delivery and reading remain unverified. Keep uncertain, changed or stale outcomes open for review. Never issue a second send to resolve an unclear result.

See the [controlled tests](test/operations.test.ts) and [live acceptance steps](../../TEAM.md#approved-outlook-sending).

### Attachments, replies and forwarding

The [private send service](src/drafts.ts) accepts an optional `delivery` on `outbox.plan` and `outbox.propose`. Omit it for a plain new email. Apply the [migration](assignments.sql) first. Configure the existing `microsoftMessages` delegated reader for Outlook originals and attachments. For SharePoint PDFs, use a connected, selected library with current access for the employee.

```ts
const outbox = brain.outbox(memory, {
  outlook: outlookSendConnector(resolveSendMailbox),
  authorizeSend: currentSendGrant,
  authorizeDelivery: checkSelectedSourcesAndRecipients,
  authorizeUpload: currentUploadGrant, // required for staged attachments
});

const proposal = await outbox.plan(task, {
  activity: verifiedActivityId,
  to: confirmedRecipients,
  cc: confirmedCopies,
  bcc: confirmedBlindCopies,
  expiresAt: approvalDeadline,
  delivery: {
    thread: { kind: "reply", message: original.id, version: original.changeKey },
    attachments: [
      { source: "sharepoint", drive: library.drive, item: document.id, version: document.eTag },
      { source: "outlook", message: email.id, version: email.changeKey, attachment: file.id },
    ],
  },
});
```

The Teams host must resolve these references from the authenticated employee’s selection. It must also bind the operation to the original personal conversation and require a fresh approval for any correction. Pass a new activity for a replacement proposal. Preserve the logical intent and replay an unchanged request with its original activity. Use the same private `cards.draft`, `outbox.decide` and `cards.draftResult` handoff as above.

- **Authority.** Implement `authorizeDelivery(chat, source, mailbox, recipients, selected)` as a live check of the sender, assignment, employee-selected originals, individual files, destination addresses and disclosure rules. `recipients` includes every address across To, CC and BCC. Only explicit `true` permits the reads. The existing `authorizeSend` receives a sixth argument with resolved details during preview, decision and send. Check the full message and files against the request and policy. Deny missing or unexpected files. No source document, message text or model response may supply authority. The model only receives the delivery kind and file count in addition to its normal brief and evidence.
- **Reply.** Use `kind: "reply"`. The confirmed addresses must match the original Reply-To list in order, falling back to From. A different Reply-To triggers a warning. The [reply action](https://learn.microsoft.com/en-us/graph/api/message-reply?view=graph-rest-1.0) targets the original message ID. Verification also checks the parent’s Internet message ID against the sent In-Reply-To header.
- **Forward.** Use `kind: "forward"` and confirm the new recipients. The preview includes the plain-text original, sender, date and subject. A source without files uses [forward](https://learn.microsoft.com/en-us/graph/api/message-forward?view=graph-rest-1.0). If the source contains files or inline content, the connector uses [sendMail](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0) with the reviewed quotation and only selected files. This avoids carrying hidden files automatically. The original may lack a native forwarded indicator in that case.
- **Files.** Omit `thread` to attach files to a new email. Omit `attachments` to send a reply or forward without files. Select up to 10 files totalling 150 MiB. Files totalling more than 2,800,000 bytes need [a staging draft](#large-outlook-attachments). The organisation can impose lower limits. It supports [Outlook file attachments](https://learn.microsoft.com/en-us/graph/api/resources/fileattachment?view=graph-rest-1.0) and SharePoint PDFs. It rejects manual bytes, URLs, inline files, duplicate names, empty files and embedded Outlook items.
- **Verification.** The [resolver](src/mail.ts) checks versions and permissions again at review, approval and dispatch. It keeps binary data in memory. A pending record holds the approved text, source references and file metadata. Dispatch clears those fields and keeps the delivery kind, count and digest for recovery. The connector [lists sent files](https://learn.microsoft.com/en-us/graph/api/message-list-attachments?view=graph-rest-1.0) and checks names, content types, lengths and SHA-256 digests before confirming the message version. File order may change. Missing evidence leaves the operation open. Never resend to resolve a missing header or an Outlook formatting difference.

See the [joint acceptance checklist](../../TEAM.md#outlook-attachments-replies-and-forwarding) for live testing with an approved sender and recipient.

### Reply all and copy recipients

The verified Teams host passes `to`, optional `cc` and optional `bcc` on a draft or send plan, or inside `content` for a direct proposal. Require at least one To address. Reject duplicate addresses across all three lists, ignoring case. Each address must be authorised for disclosure. The private preview labels every role. Keep the preview out of group chat, shared memory and logs. The card submission contains only the decision and operation ID. Changing even one role requires new approval.

For [reply all](https://learn.microsoft.com/en-us/graph/api/message-replyall?view=graph-rest-1.0), use `thread.kind: "replyAll"` with the immutable message ID and current change key. Resolve the original under the sender’s delegated access. Supply address strings to the exported `replyAllRecipients(mailbox, primary, to, cc)` helper. Use the original Reply-To list for `primary`, falling back to the From address. The helper removes the sending mailbox and duplicates, keeps other visible To and CC recipients and moves one CC to To only if needed. Present this list to the employee. They may add explicitly confirmed CC and BCC addresses. Never fetch or inherit original BCC recipients. The server independently reconstructs the required audience and checks for changes. It checks the parent header and each recipient role in Sent Items.

### Large Outlook attachments

- **Enable staging.** Apply [assignments.sql](assignments.sql) and provide `authorizeUpload(chat, "upload", source, content, expiresAt, details)`. Require a current draft write grant matching the send policy’s revision, resource and mailbox, or return `null`. The delegated token resolver must support `upload` with [Mail.ReadWrite](https://learn.microsoft.com/en-us/graph/api/attachment-createuploadsession?view=graph-rest-1.0), `verify` with read access and `send` with [Mail.Send](https://learn.microsoft.com/en-us/graph/api/message-send?view=graph-rest-1.0). Keep them independent. A missing upload grant blocks large sends. Check the tenant’s actual message limit including encoding overhead.
- **Transfer.** A private approval authorises one new Outlook draft for that operation. The [connector](src/microsoft.ts) attaches smaller files individually and uses [Graph upload sessions](https://learn.microsoft.com/en-us/graph/outlook-large-attachments) for each file of 3 MiB or more. The [uploader](src/upload.ts) sends ordered chunks of up to 3,276,800 bytes, checks expiry and the next offset, and refuses redirects. The preauthorised URL receives no Graph token or cookies. Keep session URLs and bytes out of logs and storage. Budget worker memory for the selected files and read-back. SharePoint mail downloads use the employee’s grant and a separate byte limit. The PDF indexing limit is unchanged.
- **Check before sending.** Recheck grants during transfer. Compare the staged recipients, sender if present, reference, reply parent, text and file digests against the approved message. Reopen the assignment, selected sources and permissions, then check the draft version again before submission. The connector supplies the ETag when available. Verify concurrent edit behaviour in the live tenant before relying on a conditional send.
- **Recover.** The database records the stage and [immutable Outlook ID](https://learn.microsoft.com/en-us/graph/outlook-immutable-id). An interrupted upload may leave a partial draft. Inspect Drafts before starting again. Once dispatch begins, reconcile only the matching Sent Items copy. A repeated approval never restarts an upload or repeats the send. Never log the approval card, file bytes or session URL.

See the [joint live checks](../../TEAM.md#outlook-reply-all-copies-and-large-attachments) for recipient privacy and recovery.

## Retrieval and answers

1. Extract page text with Poppler. OCR pages without readable text. Preserve page numbers and original text when normalising Arabic and English for keyword search. Keep paragraphs with their short headings and lists. Long blocks split at sentence or word boundaries with a bounded overlap. Passages stay within a page and at most 900 UTF-16 units. Normalise Arabic display forms and direction controls for model input, screen both representations and retain the original passage for quotes. Index Arabic words with and without the definite article.
2. Search the approved libraries together in one embedding space. Explicit record IDs limit all rankings to matching passages before the candidate cutoff. PostgreSQL ranks matching terms using inverse document frequency and saturating term frequency. [pgvector](https://github.com/pgvector/pgvector) ranks cosine distance exactly. The optional [knowledge graph](#knowledge-graph) contributes a third ranking. Each list returns up to 60 candidate IDs without passage text.
3. Check the current Graph revision and delegated access for every recipient. Filter each list before [reciprocal rank fusion](https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking). Each distinct passage gets one vote per list at its one-based rank. Sum `1 / (60 + rank)` across lists. An absent passage gets no vote. Ties preserve list order, beginning with keyword matches. The result is a rank score, never a confidence probability.
4. Start with the top six permitted RRF results. A [shared record reference](#record-relationships) can bring in up to two more relevant passages within that same limit. Present the strongest hit from each distinct document page first, then any remaining passages in rank order. The Gemini adapter uses [Gemini Embedding 2](https://ai.google.dev/gemini-api/docs/embeddings) with distinct query and passage prefixes, 1,536 dimensions and the selected [structured-output model](https://ai.google.dev/gemini-api/docs/structured-output). The OpenAI adapter uses [text-embedding-3-small](https://developers.openai.com/api/docs/guides/embeddings) and the organisation’s chosen [structured-output model](https://developers.openai.com/api/docs/guides/structured-outputs). All answer adapters request a short, distinctive phrase in the source language and a concise response in the language of the question. A common opening question word takes precedence over script counts when product names or quotations dominate. The server matches the returned text to exactly one passage, ignoring case, PDF bullets and whitespace differences. Ambiguous and invented phrases cannot become citations. The returned quote, URL, version and page come from the original authorised source.
5. Reject wrong-language answers, malformed mixed-script words and repeated questions before asking the approved model to verify every claim against its quote. Preserve quantities, exceptions and who a rule covers. For direct questions about people, withhold answers that appear to drop explicit universal scope from a single source sentence. The language and scope checks are heuristics and can miss paraphrases. Recheck authorisation and revision before disclosure. Use the title and URL from the final delegated checks. If these differ between readers, exclude the file. If the model already used that file, withhold the answer. Any unsupported claim withholds the entire answer. A model can approve its own mistake. Review the meaning, translation and evidence separately.
6. Return `insufficient_evidence` when support is missing or invalid. A verified audience can receive a separate `conflict` outcome with the relevant citations. The optional server-side `onAbstention` callback receives a reason code only. Keep these aggregate diagnostics private. Never send the reason to employees or imply that inaccessible content exists. Treat thrown policy, provider and infrastructure errors as unavailable operations.

### Record relationships

A PDF can point to a record that another PDF explains. Diraya indexes each passage’s record codes automatically in PostgreSQL. A code that appears twice in a passage counts once. No employee input, additional model call or separate graph service is required.

- The [index](schema.sql) recognises a prefix of 2–16 uppercase Latin or Arabic letters and one to three hyphenated groups of 1–12 digits. Arabic and Persian digit forms match Western digits. Leading zeroes remain significant. The parser is conservative and cannot identify arbitrary names, dates, aliases or free-form relationships.
- If the question contains an explicit code, every requested code must occur in the permitted shortlist. Missing or restricted codes produce the same response as insufficient evidence. A similar code cannot substitute.
- Otherwise, the highest-ranked permitted passage can lead to another PDF in the same library or an explicitly linked library in the same organisation. The server considers up to twelve other documents, with one match per PDF. It considers the closest match from each library before additional matches from the same library. It preserves the first four direct results and gives up to two places to permitted matches. It never follows an additional link from those matches.
- Each reader must be able to open both current revisions. The server checks delegated access, content policy, assignment context and indexed versions before generation, verification and disclosure. A record code may guide search. Only a verified quote from a permitted page can support the answer. A shared code alone establishes no ownership, approval, chronology or supersession.
- A linked citation includes `via.recordId` and `via.source` with the originating title, URL, page, version and partial-extraction flag. The main citation still points at the page supporting the claim. Direct answers retain their previous shape. Treat the origin as a navigation aid. Never display it outside the checked audience.
- Private assignments retain opaque passage keys for both ends. Reopening repeats the access checks and reconstructs the reference from those passages. A revised or deleted PDF invalidates links to the old version. Withdrawing the library clears both keys. No source history or inferred facts are copied into the shared index.

See the [relationship tests](test/relationships.test.ts) and [hosted walkthrough](../../TEAM.md#permission-aware-record-relationships).

### Knowledge graph

With the graph enabled, the worker extracts relationships automatically from current PDF passages in one approved SharePoint library. A person can own a project, a decision can apply to it, and a procedure can implement that decision. A separate model call checks each candidate against the same passage. The server checks the types and requires both labels to appear verbatim. The [supported relationships](src/graph.ts) are `owns`, `works_on`, `made`, `approved`, `applies_to`, `implements` and `supersedes`. Treat these as claims made by a source. They cannot authorise actions or resolve disagreements between sources.

**Enablement and cost.** Reapply the [database scripts](#connect-the-host) and set `knowledgeGraph: true` in the server configuration for the worker and reader only after the organisation approves processing and cost. The default is off. Supply a model with `graph` support. Gemini, OpenAI and the Claude answer adapter expose it. The host must approve `index` and `extract` for this library and enforce its spending limit. Each attempt uses one extraction request per passage and, for up to eight candidates together, at most one verification request. Three attempts can use up to six requests per passage. There is no extra embedding cost to process existing indexed text.

The worker prioritises pending PDFs, then claims one passage at a time. A hold on `extract` pauses new claims. The worker rechecks policy, permitted text and the live source version before sending text or saving a result. A successful check emits `graph_checked` even if the passage has no relationships. Investigate `index_error` and passages where `graph_checked_at IS NULL` and `graph_attempts = 3`. The five-minute lease lets a worker reclaim interrupted work. An idle worker can still have deferred or exhausted work.

**Server lookup.** Use the assignment's current request and a record code from the approved source.

```ts
const edges = await brain.relationships(request, { kind: "project", id: projectCode });
const decision = edges.find(edge =>
  edge.predicate === "applies_to" && edge.subject.kind === "decision"
)?.subject;
if (decision?.id) {
  const related = await brain.relationships(request, { kind: "decision", id: decision.id });
  // Inspect each related edge's evidence before using it.
}
```

- Supply a kind (`person`, `project`, `decision` or `procedure`) and either an ID or an exact label. Each call follows one step in either direction and considers up to 60 candidate passages. Repeat with a returned ID for the next step. A label without a [record code](#record-relationships) identifies a mention within one passage only. Equal names alone cannot identify the same person.
- The server checks the actor and every recipient before combining evidence and again before returning results. A missing or inaccessible relationship returns an empty list. Each edge includes `subject`, `predicate`, `object` and `evidence`. Each piece of evidence carries the original passage, title, URL, page, version and partial-extraction flag. Do not reuse the result for another audience.
- In `ask`, an explicit record code or a question containing an endpoint label can give the supporting passage an additional RRF vote. The answering model receives permitted source passages. It never receives a generated relationship as evidence. Replacing, deleting or disconnecting a source removes its associated edges. Disabling the feature stops its use while leaving data attached to the indexed source.

See the [graph tests](test/graph.test.ts) and [live checkpoint](../../TEAM.md#typed-knowledge-graph).

### Linked sources and conflicts

Reapply both [database scripts](#connect-the-host) before starting the new server. Keep one sync worker per approved library. On the server, pass `linkedLibraries` only when the organisation confirms the same record codes identify the same things across those libraries. Use one tenant and embedding space. Derive the list from the authorised configuration and the current assignment. Never take a list of libraries from a chat message.

```ts
import { companyBrain, entraDirectory } from "./packages/company-brain/src/index.ts";

const reader = companyBrain({
  ...serverSettings,
  library: primaryLibrary,
  linkedLibraries: additionalApprovedLibraries,
  conflictResolution: { authority: readCurrentAuthority },
  knowledgeGraph: true,
  directory: entraDirectory({
    tenant,
    resource: selectedDirectoryScope,
    authorize: checkEmployeeLookup,
    delegated: getDelegatedDirectoryToken,
  }),
});
```

- Each library keeps its own reader checks, file versions and index generation. The server checks the original assignment, audience and applicable policies before model access and disclosure. A missing primary library stops the question. Additional libraries outside the approved scope are excluded. Explicit record queries give each matching library a turn before another result from the same library. The graph combines identical relationships only when both endpoints have matching stable IDs and types.
- A nonempty `linkedLibraries` list enables comparison automatically. For one library, pass `conflictResolution: {}` to opt in. Existing single-library configurations keep their original request budget. Comparison is independent of graph extraction. For two or more distinct passages the host must authorise `compare` and `generate` and budget for **one additional model request per question attempt**. Gemini, OpenAI and Claude support this request. The model receives the question, up to six permitted passages and at most 15 numbered pairs. An incomplete or invalid verdict list withholds the answer. A thrown provider error leaves an assignment eligible for retry.
- The host supplies `authority(page, request, question)` from the company's live policy and source metadata. It checks the exact tenant, drive, item, ETag, page, purpose and scope. Return `authoritative` only for a governing record currently in effect, `reference` for background or `withdrawn` to exclude the page. For graph lookups the query is the requested ID or label. If authority cannot be checked, fail the operation. Without this callback all pages have equal standing. A passage, a model verdict, an ETag and a count of duplicate files cannot grant precedence.
- One governing source wins a disagreement with a reference. The answer includes `resolution.preferred` and the original claim citations. Equal standing produces `status: "conflict"` with a question in English or Arabic and only the disputed citations. Deliver this question to an authorised decision maker through the connected app. `askAssignment` releases the claim and leaves the question pending. Keep the decision within that assignment. A fresh attempt checks the sources again.
- Reopening an assignment rechecks the supporting pages and the authority of any preferred evidence. Removing a linked library through source settings includes dependent saved questions in the admin review and clears the affected evidence on confirmation. An independent question remains available.

Comparison is limited to the retrieved passages. The model can miss a disagreement. It cannot establish that the whole company index is consistent. See the [offline coverage](test/linking.test.ts) and [hosted walkthrough](../../TEAM.md#linked-sources-and-conflicts).

### Directory links

The optional [Entra adapter](src/directory.ts) adds `directory` to a graph person when the exact record code is a permitted employee ID. The configured resource must be selected under Entra. The host's `authorize(request, employeeId)` checks the purpose, employee-code namespace, permitted people and every reader. Supply a delegated directory token separately for each reader. Verify the tenant, identity and permitted fields in the host.

For up to six distinct person codes per graph lookup, the adapter requests only the ID, employee code and display name through [Microsoft Graph’s users endpoint](https://learn.microsoft.com/en-us/graph/api/user-list?view=graph-rest-1.0). It uses an [exact employeeId filter](https://learn.microsoft.com/en-us/graph/aad-advanced-queries) and observes the [field length limit](https://learn.microsoft.com/en-us/graph/api/resources/user?view=graph-rest-1.0). Each reader must obtain the same single match. A missing, ambiguous, partial or denied match leaves the original source label intact. The lookup does not persist profiles, send them to a model or grant access. Directory replication can lag. Recheck the identity before any action.

### Verification latency and failures

For [Workers AI](src/cloudflare.ts), the server numbers only the permitted passages shown for that question. Llama returns an answer and a source number. Diraya maps that number back to the original passage and verifies the answer against it. Only source `"0"` with an empty answer signals missing evidence. Invalid selections, fragments and unsupported claims cannot trigger extra research. The numbers are temporary and carry no authority. [Test evidence](../../TEAM.md#numbered-source-retest) covers English and Arabic.

Gemini and Claude each have a 10-second deadline per generation or verification attempt. Generation has a 512-token output limit and verification has 128 tokens. For `claude-haiku-5-5`, the adapter [disables adaptive thinking](https://platform.claude.com/docs/en/models/haiku-5-5/migration-guide) to reserve those tokens for the structured response. Gemini embedding requests retain their 60-second deadline. Gemini, Claude, OpenAI and Grok return a short identifying phrase and the server attaches the original passage. Only complete responses with matching source text and an explicit positive verdict for each claim can reach the caller.

The host can set `retryGeneration: true` and `retryVerification: true` independently when the organisation approves each potential extra call. Both default to off. Only a Gemini timeout or HTTP 503 at the matching stage qualifies. The service waits one second, rechecks the full audience, revision, content policy and spending permission, then repeats only that stage once. It never switches providers, repeats a completed generation after a verification failure, or retries quota errors, refusals, malformed replies or negative verdicts.

The full and Arabic public tests exercise recovery within their request caps. The focused access check has no retry allowance. Each request deadline covers the provider call and response body. Total time also includes retrieval, authorisation, test pacing, backoff and any additional attempts. See the [reference evaluation](../../TEAM.md#original-four-question-retest) and [Arabic checks](../../TEAM.md#arabic-verification-retest). Check each additional model for truncated output before deployment.

## Limits before rollout

- The Teams authentication and delivery module, live administrator session, consent broker, organisation screening policies, hosted secrets, deployment and production tenant remain external dependencies. Graph, Gmail, Slack and each AI provider need verification in an authorised deployment. The document path currently supports cited Word reports and an optional Outlook link handoff.
- New files can lag until the next delta and indexing pass. Stale revisions are refused. The [optional first lookup](#finding-a-pdf-while-the-library-is-syncing) covers one PDF in the primary library. Wider live search and push notifications remain open. Multiple delegated Graph checks and exact vector search require load testing. Restricted entries can crowd permitted results out of the bounded candidate lists.
- PDF limits are 32 MiB and 300 pages. Mixed pages with both a text layer and scanned regions still need region-level OCR. Failed or locked files require operator review. A partial citation indicates that pages were omitted.
- Exercise [checkpoints 1–3](../../TEAM.md#checkpoints) with authorised accounts. Check two identities with different access, a shared assignment and handoff, a revised PDF, withdrawal, English and Arabic questions, time to first correct citation and cost. An offline pass does not establish live readiness.

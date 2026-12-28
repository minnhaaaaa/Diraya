# Diraya Teams host

Receives Teams messages, verifies who sent them, passes the question to the [Company Brain](../company-brain/README.md) and sends back the cited answer.

> **First version.** Employee sign-in and the production entry point are built and pass tests with simulated identities, documents and model replies. Nothing here has run against a real Microsoft 365 tenant or Teams client.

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
3. The host exchanges it for that employee's `Files.Read.All` access through Microsoft's [on-behalf-of flow](https://learn.microsoft.com/entra/identity-platform/v2-oauth2-on-behalf-of-flow), erases the saved copy of the question and answers it.

- **Tokens stay in memory.** They are never written to the database or logs. After a restart, or within ten minutes of expiry, the next question signs in silently again.
- **One card, one person, one use.** Several open Teams clients can answer the same card. Only the first answer counts, and another employee's answer is refused.
- **Failures search nothing.** The employee is asked to try again or contact IT.
- **The service grant** checks approved library metadata for administrators and syncs selected libraries for the worker. It cannot answer an employee in place of their delegated grant.

If the process stops between signing in and starting the answer, that question is lost and the employee must ask again. If Microsoft needs the employee to approve something or complete an extra security check, the silent sign-in fails. A full interactive sign-in page is not built, so an administrator must grant consent in advance.

## Run it with the Company Brain

[createHost](src/production.ts) is the module that the [application and worker](../company-brain/README.md#start-the-application-and-worker) load through [host.mjs](../company-brain/host.mjs). Teams messages arrive at `POST /api/teams`.

1. Run the Company Brain's `pnpm db:migrate`, then `pnpm db:migrate` in this package with the same migration credential. Give the runtime role select, insert, update and delete on `teams_sign_ins` and `teams_deliveries`.
2. Supply the Company Brain's settings and the ones below through the hosting environment. Never put them in the repository.

| Setting | Value |
|---|---|
| `DIRAYA_TENANT_ID` | Entra directory ID. It must match the organisation profile. |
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

At `/admin/sources`, only registered SharePoint libraries visible to the signed-in administrator and the service are selectable. The worker polls committed changes. Other connectors stay unavailable. Live consent and withdrawal checks in the Microsoft 365 trial are pending.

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

[manifest.json](manifest/manifest.json) offers Diraya in personal chats only and enables silent sign-in. Set `TEAMS_APP_ID`, `BOT_APP_ID`, `DIRAYA_WEBSITE_URL`, `DIRAYA_PRIVACY_URL` and `DIRAYA_TERMS_URL`, then run `pnpm run package` to write `dist/diraya.zip`.

## Not built yet

- **A live check.** Silent sign-in, card display and delivery still need a real tenant and Teams client.
- **Interactive employee sign-in** for consent and extra security checks in Teams. The browser sign-in above is for source administrators only.
- Background research for employees, group chats, sharing cards, usage limits and hosting.

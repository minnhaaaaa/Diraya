# Diraya Teams host

Receives Teams messages, verifies who sent them, passes the question to the [Company Brain](../company-brain/README.md) and sends back the cited answer.

> **First version.** Works with simulated identities, documents and model replies. It has never run against a real Microsoft 365 tenant. Employee sign-in is not built, so there is no production entry point yet.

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

## What happens to a message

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

## Connect a real deployment

Apply [schema.sql](schema.sql) after both Company Brain scripts. `teamsHost(...)` returns `handle`, a web-standard `(Request) => Promise<Response>` function, and `retry`. The handler can be a Next.js route or run through `serve(...)`. The deployment supplies

- `keys: connectorKeys()` and `send: connector({ appId, tenant, secret })`, with the secret read from a managed store
- `eligible`, a live check that this employee may use Diraya
- `brain`, built with `questionPolicy(...)`. Run the sync worker separately with its own policy.
- `allowText`, the organisation's content rules. `withoutCredentials` catches obvious keys and passwords only.
- `retentionDays` from the organisation's policy
- `background`, which keeps work running after the response, such as `after` in Next.js

## App package

[manifest.json](manifest/manifest.json) offers Diraya in personal chats only. Set `TEAMS_APP_ID`, `BOT_APP_ID`, `DIRAYA_WEBSITE_URL`, `DIRAYA_PRIVACY_URL` and `DIRAYA_TERMS_URL`, then run `pnpm run package` to write `dist/diraya.zip`.

## Not built yet

- **Employee sign-in.** The Company Brain needs a delegated Graph token for each reader. That requires [Teams bot SSO](https://learn.microsoft.com/microsoftteams/platform/bots/how-to/authentication/bot-sso-overview) and a real tenant.
- Group chats, sharing cards, admin pages, usage limits and hosting.

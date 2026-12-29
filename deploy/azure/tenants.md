# Hosting multiple organisations

This guide covers a fixed directory list. For new organisations signing up through the website, use [self-service onboarding](onboarding.md).

Use one Next.js application and one private worker for a small group of approved organisations. Each gets its own database, identity checks, permissions, source configuration, model credentials, sessions and workers. Both processes can access multiple customers’ credentials. Separate deployments remain appropriate where a customer requires process or infrastructure isolation. The [pilot instructions](README.md) still work unchanged for a single organisation.

## Register an organisation

1. Confirm the customer’s directory ID, hosting and model processing locations, permissions, budgets, retention and recovery arrangements. Obtain approval for each connected source and for any background work.
2. Confirm the bot, Entra app, Teams package and consent with the Microsoft 365 administrator. The [Microsoft bot authentication guide](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/authentication/auth-flow-bot) distinguishes Azure Bot registration type from the supported accounts on the Entra application. Use a separate registration for each customer or a suitably configured organisational Entra app with consent in every directory. Adding a row here cannot change Microsoft registration, grant consent or install the app.
3. Have the PostgreSQL operator prepare a separate database and restricted login for each organisation. The same PostgreSQL server can host them. Remove public CONNECT on each customer database, preserve access for the migration owner, and grant the runtime login CONNECT only to its own private database. Verify the new grants before taking a pilot offline. Run the [schema migrations and grants](README.md#prepare-postgresql-and-verify-the-images) separately on each database. Back up and stop writers before binding existing data.
4. As that database’s migration owner, apply the [directory binding](bind-tenant.sql) after the schemas. The script validates existing rows, installs foreign keys for tenant-bearing tables and grants read access to the binding. A conflicting tenant or existing records from another directory abort the transaction. Repeat after schema upgrades. Changing the runtime login for the same tenant also requires retiring the old login and its grants.

```sh
psql -X "service=$MIGRATION_SERVICE" -v runtime_role="$RUNTIME_ROLE" \
  -v tenant_id="$DIRECTORY_ID" -f deploy/azure/bind-tenant.sql
```

## Configure the two processes

In [main.bicep](main.bicep), supply the optional `tenants` array. Each entry has the following fields. Use reviewed private deployment parameters and keep credentials in the vault.

| Field | Meaning |
|---|---|
| `slot` | Unique configuration prefix, uppercase letters and digits, starting with a letter. Keep it stable. |
| `tenant` | Unique lowercase customer Entra directory GUID matching the organisation profile and database binding. |
| `appId`, optional `botTenant` | Bot application ID and its home directory. The home defaults to the customer directory and applies only to Bot Connector delivery. Employee and admin authentication and Graph requests always use the customer directory. |
| `provider`, `model`, `retentionDays` | Currently `gemini` or `openai`, the customer-approved model name, and a string containing the retention period or `none`. |
| Optional `policy`, `background` | Request the organisation's Teams policy or the policy plus delegated refresh grants. Background work also needs a distinct `backgroundIdentityName`, restricted vault permissions and the matching worker configuration. |

The template creates one server-only `DIRAYA_TENANTS` JSON array containing only `slot` and `tenant` pairs. In a deployment outside Azure, set this explicitly. For each slot, prefix the [pilot settings](README.md) with `DIRAYA_<SLOT>_` in place of `DIRAYA_`. The registry itself supplies the tenant ID. There is no global profile, model key or database fallback. For example, `DIRAYA_A_DATABASE_URL` uses the vault secret `diraya-a-database-url`.

- Supply `DATABASE_URL`, `ORGANISATION`, `APP_SECRET`, `EMPLOYEES` and `MODEL_API_KEY` separately per slot in both processes. Supply `TEAMS_POLICY` only when configured. The template supplies the scoped `APP_ID`, `BOT_TENANT_ID`, `MODEL_PROVIDER`, `MODEL` and `RETENTION_DAYS`.
- Supply scoped `SOURCE_ADMINS` only to the application, and scoped `BACKGROUND_GRANTS` only to the authorised worker. Keep migration credentials outside both processes.
- The common settings are `DIRAYA_ADMIN_ORIGIN` on the application, optional `DIRAYA_DATABASE_CA` for a private trust chain and `DIRAYA_DATABASE_POOL_SIZE` on each process. Each process divides its pool limit equally, rounding down. Allow at least two connections per tenant per process plus headroom for deployments, migrations and maintenance. With five slots, a budget of ten per process allows twenty runtime connections before overlapping revisions. Check the server limit and measure demand before adding tenants.
- Run `node src/production-cli.ts check-host application` and `node src/production-cli.ts check-host worker` in separate preflight jobs with each role’s settings. All entries must pass before that process starts. An invalid binding, a writable binding, public CONNECT or access to another private database fails startup.

## Verify and operate

Point Teams to `/api/teams`. Send each approved administrator their `/admin/sign-in?tenant=<directory-guid>` link. The registered redirect URI stays `/admin/sign-in` without a query. A routing hint selects the verifier. The normal Teams signature and activity checks, employee sign-in or administrator session still establish authority. The source page remains `/admin/sources`. Each browser holds one active administrator session for that origin.

The readiness endpoint reflects whether any tenant can reach its database. Check each directory independently after deployment. A fatal supervisor exit drains the other supervisors so the process can restart. Sessions remain in memory. A shared redeployment requires a fresh sign-in and can briefly interrupt every organisation. Verify restart and duplicate prevention before enabling background actions.

To suspend an organisation, revoke its permissions and delegated grants, remove its entry and secret references from both processes and retire prior revisions. Verify that old sign-ins, new messages and worker runs stop before releasing credentials. Removing the entry does not delete data. Apply the agreed retention, backup and deletion process separately. See [the live acceptance checks](../../TEAM.md#multi-tenant-hosting).

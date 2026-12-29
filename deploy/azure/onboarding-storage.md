# PostgreSQL for self-service onboarding

A database administrator does this **once per hosting environment**. Use a fresh set of names on PostgreSQL 18 with pgvector available. Allow only trusted service connections. On Azure, check the [extension allowlist](https://learn.microsoft.com/azure/postgresql/extensions/how-to-allow-extensions) for VECTOR. The [Azure public schema](https://learn.microsoft.com/azure/postgresql/security/security-access-control) can remain owned by the managed administrator, so the schema grants below are explicit.

## Prepare the databases

From the repository root open an interactive `psql -X` session to the server's `postgres` database with `sslmode=verify-full` and a trusted CA. Use the server administrator authorised to create roles, databases and extensions. Check the server and TLS with `\conninfo`. Enter these commands in order, using separate random secrets from the vault at each `\password` prompt. Stop on any error or name collision. Do not reuse an existing database as the template.

```sql
\set ON_ERROR_STOP on
SET password_encryption = 'scram-sha-256';
CREATE ROLE diraya_control_app LOGIN NOINHERIT;
\password diraya_control_app
CREATE ROLE diraya_provision LOGIN CREATEDB CREATEROLE NOINHERIT;
\password diraya_provision

CREATE DATABASE diraya_control ALLOW_CONNECTIONS false;
CREATE DATABASE diraya_maintenance ALLOW_CONNECTIONS false;
CREATE DATABASE diraya_template ALLOW_CONNECTIONS false;
REVOKE ALL ON DATABASE diraya_control, diraya_maintenance, diraya_template FROM PUBLIC;
GRANT CONNECT ON DATABASE diraya_control TO diraya_control_app;
ALTER DATABASE diraya_control ALLOW_CONNECTIONS true;
ALTER DATABASE diraya_maintenance ALLOW_CONNECTIONS true;
ALTER DATABASE diraya_template ALLOW_CONNECTIONS true;

\connect diraya_control
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO diraya_control_app;
SET search_path = public;
\i packages/company-brain/enrolment.sql
GRANT SELECT, INSERT, UPDATE ON public.diraya_enrolments TO diraya_control_app;

\connect diraya_maintenance
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO diraya_provision;

\connect diraya_template
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE EXTENSION vector WITH SCHEMA public;
GRANT CREATE ON SCHEMA public TO diraya_provision;
GRANT USAGE ON SCHEMA public TO diraya_provision WITH GRANT OPTION;

\connect postgres
ALTER DATABASE diraya_template ALLOW_CONNECTIONS false;
GRANT diraya_provision TO CURRENT_USER WITH SET TRUE;
ALTER DATABASE diraya_template OWNER TO diraya_provision;
ALTER DATABASE diraya_maintenance OWNER TO diraya_provision;
REVOKE SET OPTION FOR diraya_provision FROM CURRENT_USER;
```

The template must stay closed and empty apart from pgvector. Do not set `IS_TEMPLATE`. The owner can [clone a database](https://www.postgresql.org/docs/18/sql-createdatabase.html) without allowing other database creators to copy it. Use a direct database connection for the provisioner because it holds a session advisory lock across transactions.

## Connect and check

Store percent-encoded PostgreSQL URLs as server-side secrets. Use the correct DNS name for TLS. Keep the administrator password out of all services.

| Secret | Login and database | Processes |
| --- | --- | --- |
| `DIRAYA_CONTROL_URL` | `diraya_control_app` on `diraya_control` | Web, worker and private provisioner |
| `DIRAYA_PROVISION_URL` | `diraya_provision` on `diraya_maintenance` | Private provisioner only |

As the control login in `diraya_control`, check that `\dp public.diraya_enrolments` shows only SELECT, INSERT and UPDATE for this login. Confirm that CREATE on the public schema and CONNECT on maintenance are denied. As the provisioning login in `diraya_maintenance`, confirm that CREATE on the public schema is granted, the template blocks connections and CONNECT on control is denied.

Run `bash deploy/azure/provision-test.sh` with a [locally built worker image](README.md#check-the-release-locally) to exercise an isolated PostgreSQL server. This does not test Azure. Before rollout, verify two independently authorised directories on the intended host, including denied cross-directory reads, re-enrolment and restarts. Back up control, maintenance, tenant databases, role identities and vault secrets together. On a missing or replaced object, investigate the recovery mapping with the DBA. Never delete a reservation or reset a password just to clear a failed retry.

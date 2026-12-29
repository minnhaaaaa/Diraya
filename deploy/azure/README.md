# Host Diraya on Azure Container Apps

For company-managed signup, use the [self-service deployment](onboarding.md). This page covers the fixed pilot and operator-managed hosting.

The default pilot runs one organisation. For several approved organisations see [shared hosting and directory isolation](tenants.md). The Next.js application receives personal and approved group chat messages and serves the admin page. A private worker polls selected SharePoint libraries and can refresh opted-in assignments. Both run the same reviewed Teams host and use the existing PostgreSQL database. The app and worker each have one restricted database pool. Neither image contains a tenant, login or model key.

The [foundation](foundation.bicep) and [application](main.bicep) templates are optional deployment inputs. Compiling them does not contact your subscription. Creating a registry, running replicas, storing secrets, networking and AI use can incur charges. Review the plan and costs before provisioning. See the [Azure hosting verification](../../TEAM.md#azure-hosting-verification) for the pilot’s deployment status and remaining live checks.

## Check the release locally

From the repository root on Linux with Node.js 24, Docker, OpenSSL, Bash and the [Bicep CLI](https://learn.microsoft.com/azure/azure-resource-manager/bicep/install), build both images from the same tree.

```sh
bicep build deploy/azure/foundation.bicep --stdout >/dev/null
bicep build deploy/azure/main.bicep --stdout >/dev/null
docker build --platform linux/amd64 --target worker -t diraya-local-worker:teams-azure .
docker build --platform linux/amd64 --target application -t diraya-local-application:teams-azure .
docker pull pgvector/pgvector:pg18
bash deploy/azure/smoke.sh
```

The [test](smoke.sh) uses a new internal Docker network, disposable TLS credentials and an empty PostgreSQL 18 database. It checks migrations twice, preflight failures, both entry points, health, denial of unsigned requests, the Entra redirect and clean shutdown. It removes its containers, database volume and network on exit. A second pass uses two separate databases and restricted logins. It checks conflicting bindings, credential swaps, foreign writes, excessive CONNECT privileges, admin routing and both services under the optional smaller limits. The sync worker starts without selected sources. This check cannot send requests to a live tenant or model.

## Agree on the tenant before creating the bot

- **Microsoft 365 administrator** — Identify the trial directory containing the two Teams users. Confirm the single-tenant app registration, admin consent, employee object IDs and who may manage Diraya sources. Follow the [Teams settings](../../packages/teams-host/README.md#run-it-with-the-company-brain). Configure the app registration for the [web authorization code flow](https://learn.microsoft.com/entra/identity-platform/v2-oauth2-auth-code-flow) with the exact HTTPS redirect below. Keep Teams sign-in and browser administration separate.
- **Azure operator** — Confirm the subscription, resource group, region, network route and authority to create the Azure Bot with that app ID and tenant. Verify the directory IDs explicitly when Azure and the trial have different owners. The subscription's Contributor role alone does not establish Microsoft 365 permissions. Avoid creating a duplicate registration in the wrong directory.
- **Both** — Confirm the approved Graph grants and one library. The current host checks the administrator's delegated access and the service's ability to read the [library root](https://learn.microsoft.com/graph/api/driveitem-get). The worker uses application access to follow [drive changes](https://learn.microsoft.com/graph/api/driveitem-delta). Review the breadth of that grant with the tenant administrator. Employee retrieval requires each reader's delegated permission. Enabling a library never grants an employee access.

## Keep the pilot within free allowances

Check **Subscriptions → your subscription → View all free services** before creating a registry. On eligible new accounts the [12-month Azure offer](https://azure.microsoft.com/en-gb/pricing/free-services/) includes one **Standard** registry. Choose `REGISTRY_SKU=Standard` only after checking the subscription. Basic has a different billing meter. The template requires an explicit choice and leaves log storage off. Other services such as Key Vault, network traffic and the AI provider have separate allowances or charges.

With both replicas up, the default sizes total 1 vCPU and 2 GiB. Dividing the [monthly Container Apps grant](https://learn.microsoft.com/azure/container-apps/billing) by those sizes gives roughly 50 hours of simultaneous operation at full allocation. This is a planning estimate shared across the subscription. Other apps, overlapping revisions and startup time consume part of it. The grant is not a shutdown timer. Keep the trial spending limit enabled and check the actual meters and expiry in the portal. Running this setup around the clock can exceed the allowance.

Set `smallApplication` and `smallWorker` independently in [main.bicep](main.bicep) to trial [0.25 vCPU and 0.5 GiB](https://learn.microsoft.com/azure/container-apps/containers) per selected role. Both default to false. With both enabled, the same monthly grant covers about 100 hours of simultaneous operation if otherwise unused. Keep the worker at its original size if OCR or indexing falls behind. Validate peak memory, throttling, delivery latency and both queues under the intended load. See [the isolated checks](../../TEAM.md#multi-tenant-hosting).

### Estimating the shared monthly cost

These 30-day UAE North estimates use [Azure retail rates](https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices) checked on 29 December 2026. Each row covers one application and one worker running continuously. The endpoints represent idle and active CPU billing with the full [monthly Container Apps grants](https://azure.microsoft.com/pricing/details/container-apps/) available. Measure actual meters during the pilot.

| vCPU and memory per role | Compute alone | With one paid B1ms server, 32 GB storage and Basic registry |
|---|---:|---:|
| 0.25 vCPU and 0.5 GiB | $10.04–33.48 | $33.86–57.29 |
| 0.5 vCPU and 1 GiB | $21.71–72.36 | $45.52–96.17 |

Use 2,592,000 seconds for each running replica. Subtract 180,000 vCPU-seconds and 360,000 GiB-seconds once across the subscription. Multiply remaining vCPU-seconds by $0.000003 idle or $0.000024 active, and GiB-seconds by $0.000003. The paid column adds 720 hours at $0.02, 32 GB at $0.138 and 30 days at $0.1666. A paid Standard registry adds $15 over Basic. Retain the Standard allowance while eligible.

These figures exclude excess requests, add-on services, outbound traffic, additional backup storage, monitoring, taxes, support, model use and recovery capacity. Multiple databases on the same server share its finite storage, throughput and connections. Divide by active organisations only while measured demand fits this configuration.

For short tests, wait for in-flight work to finish, then use **Stop** on both Container Apps. Verify each reports **Stopped**. The bot will be offline and sync will pause. The registry, vault and database remain provisioned. At the next agreed test window, start both, confirm readiness and sign in again. For a CLI session with the verified subscription and resource names below, these [stop](https://learn.microsoft.com/rest/api/resource-manager/containerapps/container-apps/stop?view=rest-resource-manager-containerapps-2025-07-01) and [start](https://learn.microsoft.com/rest/api/resource-manager/containerapps/container-apps/start?view=rest-resource-manager-containerapps-2025-07-01) operations are asynchronous.

```sh
diraya_pilot_power() {
  local action="${1:?choose start or stop}" app id
  case "$action" in start|stop) ;; *) return 2 ;; esac
  for app in "${NAME:?set NAME}" "$NAME-worker"; do
    id=$(az containerapp show -g "${GROUP:?set GROUP}" -n "$app" --query id -o tsv) || return 1
    az rest --method post --url "https://management.azure.com$id/$action?api-version=2025-07-01" --output none || return 1
  done
}
# Run diraya_pilot_power stop after testing, or diraya_pilot_power start to resume.
# Check each app after the transition.
for app in "$NAME" "$NAME-worker"; do
  az containerapp show -g "$GROUP" -n "$app" --query '[name,properties.runningStatus]' -o tsv
done
```

## Prepare hosting

Use existing infrastructure or review [foundation.bicep](foundation.bicep) for a new dedicated application resource group. It defines a Consumption environment, a Container Registry with the selected tier and admin credentials disabled, a Key Vault using Azure RBAC, and a user-assigned managed identity. It creates no role assignments and leaves PostgreSQL unchanged. Use an existing network-integrated environment if a private route or controlled egress is required. Review [Container Apps networking](https://learn.microsoft.com/azure/container-apps/networking) and provide a restricted, tested database route. A developer workstation's firewall rule does not cover a hosted process. Do not open the database to all IPs or all Azure services.

1. Confirm the required providers for Container Apps, registry, vault, identity and Azure Bot in the chosen subscription. Set the Azure CLI context explicitly. Verify the resource group and subscription before any write. In the following commands, uppercase shell variables refer to your chosen non-secret settings. Registry and vault names must be available. Reuse the same settings for both templates.
2. Preview the foundation only if new infrastructure is needed. Run all shell examples in Bash.

```sh
az account show --query '{subscription:name,directory:tenantId}'
foundation=(location="$REGION" environmentName="$ENVIRONMENT" registryName="$REGISTRY" vaultName="$VAULT" identityName="$IDENTITY")
az deployment group what-if --resource-group "$GROUP" --template-file deploy/azure/foundation.bicep --parameters "${foundation[@]}" registrySku="${REGISTRY_SKU:?verify Basic or Standard}"
```

3. After approval, provision the reviewed resources using [Azure's deployment procedure](https://learn.microsoft.com/azure/azure-resource-manager/bicep/deploy-cli). The application template expects those resources in the same group. Grant the runtime identity [image pull access](https://learn.microsoft.com/azure/container-apps/managed-identity-image-pull) on the registry and [secret read access](https://learn.microsoft.com/azure/container-apps/manage-secrets) on the dedicated runtime vault. Keep the migration login and any unrelated secrets outside this vault. Give the build operator permission to publish both images separately.
4. Set `NAME` to a lowercase application name of 2–24 characters that also permits the suffix `-worker`. Using the environment's `defaultDomain`, the admin Web redirect is `https://<name>.<defaultDomain>/admin/sign-in`. The bot messaging endpoint ends in `/api/teams` on the same origin. Keep the original host and origin headers. Do not place an interactive sign-in redirect in front of the bot endpoint or health probe.

## Runtime inputs

Store the following values directly in Key Vault. The template uses managed identity references. Never put values in Bicep files, the Teams package, build arguments or Git. Restart the affected revisions and recheck them after changing identity lists or secrets.

| Key Vault secret | Runtime setting | Content |
|---|---|---|
| `diraya-database-url` | `DIRAYA_DATABASE_URL` | Restricted PostgreSQL URL with percent-encoded credentials and a verified hostname |
| `diraya-organisation` | `DIRAYA_ORGANISATION` | One approved [organisation profile](../../packages/company-brain/README.md#configure-one-organisation) as JSON |
| `diraya-app-secret` | `DIRAYA_APP_SECRET` | Entra application credential |
| `diraya-model-api-key` | `DIRAYA_MODEL_API_KEY` | Organisation-approved provider API key |
| `diraya-employees` | `DIRAYA_EMPLOYEES` | Comma-separated employee object IDs |
| `diraya-source-admins` | `DIRAYA_SOURCE_ADMINS` | Separately authorised administrator object IDs, application only |
| `diraya-teams-policy` | `DIRAYA_TEAMS_POLICY` | Optional [Teams policy](../../packages/teams-host/README.md#teams-assignments), enabled for both roles by `enableTeamsPolicy=true` |
| `diraya-background-grants` | `DIRAYA_BACKGROUND_GRANTS` | Delegated refresh grants, worker only. Supply a distinct existing `backgroundIdentityName` to enable both policy and grants |

Use the real tenant GUID in lowercase and actual Graph drive IDs and SharePoint hosts. Enable `sync`, `index`, `read`, `generate`, the `search` tool, `allowIntake` and an approved `workers.librariesMs` interval for the first PDF question. Leave `assignmentsMs` unset until delegated worker consent is configured. The worker waits for an administrator's selection.

**Optional assignment worker.** Provide a distinct managed identity for the worker and grant only the image pull and specific runtime secrets it needs. Scope the application identity to its own secrets. A vault-wide reader could still obtain worker grants. Review and remove any such access before adding delegated secrets. The template binds existing identities and creates no role assignments. Set `workers.assignmentsMs`, positive `limits.maxReplans`, the matching policy and worker grants together. Use `enableTeamsPolicy=true` alone for group and message features without background work.

Other parameters supply the Entra directory and application IDs, approved model name, `gemini` or `openai`, and the agreed assignment retention in days or `none`. The template sets `DIRAYA_ADMIN_ORIGIN` and `PORT`. The proposed pool limit is five connections per process. Allow for overlapping revisions during updates. Both replicas stay running because employee tokens and admin sessions are process-local and the worker polls. Restarting the app requires signing in again.

## Prepare PostgreSQL and verify the images

Use a private migration job with network access to the target database. Have its owner review the schema changes, backup and grants. Install pgvector in the target database first if the migration role cannot do it. In the worker image's default working directory, supply only `DIRAYA_MIGRATION_DATABASE_URL` and run these in order, stopping on any failure.

```sh
node src/production-cli.ts migrate
node ../teams-host/src/migrate.ts
```

Run [runtime-grants.sql](runtime-grants.sql) with psql as the table owner using the existing restricted role's name. The example uses a protected libpq service configuration. The runtime role also needs database connect and schema usage, with no create or ownership privileges.

```sh
psql -X "service=$MIGRATION_SERVICE" -v runtime_role="$RUNTIME_ROLE" -f deploy/azure/runtime-grants.sql
```

In a separate job using the worker image, set the application runtime inputs above including the admin origin. Remove the migration credential. Run `node src/production-cli.ts check-host`. It opens and closes both roles without starting HTTP listeners or background work. With delegated worker grants, instead run `node src/production-cli.ts check-host application` with application settings, then `node src/production-cli.ts check-host worker` with worker settings. The application rejects worker credentials. Check the profile, TLS and restricted login if the runtime database fails. Check all three Teams tables, grants, IDs, provider settings and the administrator pair if the trusted host fails.

## Publish the reviewed images and preview the release

When authorised to publish, authenticate to the registry and push the reviewed images using a unique release tag. The template deploys each image by digest.

```sh
set -euo pipefail
az acr login --name "$REGISTRY"
server=$(az acr show --name "$REGISTRY" --query loginServer -o tsv)
for role in application worker; do
  image="$server/diraya/$role:$RELEASE"
  docker tag "diraya-local-$role:teams-azure" "$image"
  docker push "$image"
done
digest() {
  az acr repository show --name "$REGISTRY" --image "diraya/$1:$RELEASE" --query digest -o tsv
}
release=("${foundation[@]}" name="$NAME" directoryId="$DIRECTORY_ID" botAppId="$BOT_APP_ID"
  provider="$PROVIDER" model="$MODEL" retentionDays="$RETENTION_DAYS"
  applicationDigest="$(digest application)" workerDigest="$(digest worker)")
az deployment group what-if --resource-group "$GROUP" --template-file deploy/azure/main.bicep --parameters "${release[@]}"
```

Check the identity, secret references, image digests, single-revision strategy and ingress in the preview. After approval, use `az deployment group create` with those reviewed arguments. Keep the previous image digests and compatible configuration for rollback. If a release fails, pause the worker, restore the compatible pair and recheck readiness and the selected library. Review database recovery separately. Never replay an uncertain delivery.

## Joint live acceptance

1. Check both revisions in Azure. Only the web app should expose ingress. Its [readiness probe](https://learn.microsoft.com/azure/container-apps/health-probes) must return 204. An unsigned POST to the Teams route must return 401. These checks establish neither consent nor delivery.
2. Sign in at `/admin/sign-in`. Verify the approved library, select it at `/admin/sources`, and confirm an actual PDF and its indexed version. Check that an employee cannot administer sources.
3. Configure the [Azure Bot and Microsoft Teams channel](https://learn.microsoft.com/microsoftteams/platform/concepts/build-and-test/manage-azure-bots) with the matching app ID and deployment output. Build the [Teams ZIP](../../packages/teams-host/README.md#app-package) with real IDs and public policy URLs. Install it for the two test users in the trial tenant.
4. Ask about the same restricted PDF in English and Arabic from separate personal chats. Open the citation as the permitted reader. Verify that the other reader learns nothing about the restricted document. Revoke access, repeat, restart the application, sign in again and check duplicate delivery. Record redacted outcomes in [TEAM.md](../../TEAM.md#teams-host). Install the updated personal and group manifest and follow the [two-person checks](../../TEAM.md#production-orchestration-in-teams).

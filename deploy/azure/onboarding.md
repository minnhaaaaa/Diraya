# Self-service Microsoft 365 onboarding

The administrator starts at **Set up Diraya** on the website. One platform deployment can accept new Microsoft work directories up to its configured capacity. The [fixed pilot](README.md) and [operator-managed installations](tenants.md) remain available separately.

## What the customer does

1. Sign in at `/setup` as an active Microsoft Global Administrator. Review Microsoft's consent prompt for the directory. Diraya checks the signed identity, role, membership and app grant. The browser cannot supply an organisation ID to register.
2. Choose an [AI connection](#ai-connections) for the organisation. Select a SharePoint site or paste its URL. Optionally start indexing authorised PDFs in its default document library. Indexing uses the selected search provider's allowance.
3. Review the employee audience. The default is all active members. **Advanced** lets IT limit access to up to 25 named work sign-ins, change the model ID where supported and set retention for new assignments. Guests and disabled accounts are excluded. Each employee still needs their own access to each result.
4. To install the personal Teams app for that audience, approve automatic installation and save. If the option is unavailable or IT prefers managed distribution, use the [Teams admin centre](https://learn.microsoft.com/en-us/microsoftteams/install-teams-apps). Changing the audience in the form clears installation approval.
5. The page refreshes during setup. When both services are ready, **Manage sources** opens the source panel in the same session. Check sync or enable indexing here. A later disconnect survives a restart. Review Teams installation counts separately. Verify the app and a cited answer with an eligible employee, then test a restricted employee.

Sign in again after a restart or a session expiry of at most ten minutes. Saved progress belongs to the directory. A blank key during an edit keeps the existing encrypted credential. Changes to the provider or library require a separate migration with a reindex and source-withdrawal review. This release covers private Teams questions over one approved SharePoint library. Additional connectors, group destinations and delegated background actions remain outside this setup flow.

## AI connections

| Choice | Customer approves | Setup |
| --- | --- | --- |
| Gemini or OpenAI | One provider for answers and document search | Its API key and an approved model |
| Claude or Grok | Anthropic or xAI for answers, plus Gemini or OpenAI for document search | The answer model and key, plus a different key for `gemini-embedding-2` or `text-embedding-3-small` |
| Free Llama 3.3, when enabled | Cloudflare for answers and BGE-M3 document search on Diraya's shared daily allowance | Explicit data processing approval. No customer key |

Search sends permitted document passages and queries to the embedding provider. The answer provider receives the question and relevant permitted evidence. Check both providers' terms before indexing confidential material. The [Gemini API terms](https://ai.google.dev/gemini-api/terms) restrict what can be sent to unpaid services. Approving a connection does not grant access to additional files. Changing the embedding provider requires a reviewed reindex.

For the free option, use a dedicated Diraya **Workers Free** account. Check its plan and [data handling](https://developers.cloudflare.com/workers-ai/platform/data-usage/) before setting `workersFreeConfirmed=true`. This is an operator confirmation, not a live billing check. Store the two optional vault references below. Leave the flag off without them. The account runs [Llama 3.3](https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/) and [BGE-M3](https://developers.cloudflare.com/workers-ai/models/bge-m3/). The [10,000 Neurons per day](https://developers.cloudflare.com/workers-ai/platform/pricing/) cover all organisations on this account together. One library can exhaust the allowance. A daily quota rejection pauses further model calls in that process until midnight UTC and defers affected PDF indexing. There is no automatic switch to paid providers. Upgrading the Cloudflare account could enable charges. Hosting costs are separate.

## Automatic Teams installation

1. Make the reviewed app available in the Teams Store or the organisation's [app catalogue](https://learn.microsoft.com/en-us/graph/api/appcatalogs-list-teamsapps?view=graph-rest-1.0). Check personal scope, the published bot ID and the manifest's `webApplicationInfo.id` against `botAppId`. Use a package compatible with self-installation without additional resource-specific consent. Tenant app policies still apply.
2. In addition to the base permissions below, request Graph application permissions `AppCatalog.Read.All` and [`TeamsAppInstallation.ReadWriteSelfForUser.All`](https://learn.microsoft.com/en-us/graph/api/userteamwork-post-installedapps?view=graph-rest-1.0). Have each existing directory grant updated consent before retrying. Set `teamsManifestId` to the manifest's top-level `id`. Leave it empty to keep manual distribution. Diraya never publishes the package or grants itself consent.
3. Reapply [enrolment.sql](../../packages/company-brain/enrolment.sql) as the table owner in the **control database** before upgrading existing services. It adds two scheduling columns. New installations get them during normal [storage setup](onboarding-storage.md).
4. Test with named employees first. After both heartbeats, the worker rechecks membership, resolves the published app and [reads the employee's installed apps](https://learn.microsoft.com/en-us/graph/api/userteamwork-list-installedapps?view=graph-rest-1.0) before writing. It counts only a matching readback, including an existing installation. If the response is lost, recovery checks again without repeating the uncertain write. Check consent, catalogue availability, employee eligibility and policy if attention is required. Resolve an unconfirmed installation in Teams admin centre and retry verification.

Approval covers one pass through the chosen audience. An administrator retry for all members may rescan the directory. Later joiners need a new rollout or a Teams policy. Turning installation off stops pending work. It cannot undo a request already sent, pin the app or uninstall existing copies. Employee access is checked independently.

## One-time platform preparation

- Set up the [Teams host and SSO](../../packages/teams-host/README.md) with an organisation-capable Entra registration, the matching bot identity and an approved package. A single-directory test registration alone cannot validate cross-directory access. Test inbound and outbound bot messages in both directories before inviting customers.
- Register exact HTTPS Web redirects for `/setup/microsoft` and `/setup/consent` on the public origin. Set [groupMembershipClaims](https://learn.microsoft.com/en-us/entra/identity-platform/reference-app-manifest) to `DirectoryRole`. Request delegated `openid profile User.Read Sites.Read.All Files.Read.All`, plus Graph application `User.Read.All` for [active member checks](https://learn.microsoft.com/en-us/graph/api/user-get) and `Sites.Read.All` for the [site root](https://learn.microsoft.com/en-us/graph/api/site-get) and approved library worker. This requests broad application read access. Review the whole registration because [admin consent](https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent) uses Graph `.default`. Organisations requiring selected-site-only permissions need another consent design. Only the validated selection is eligible for indexing.
- Prepare the [control database, private maintenance database and empty vector template](onboarding-storage.md) once on PostgreSQL. The ordinary app and worker reject the provisioning credential. The provisioner runs the worker image with `node src/provision-start.ts`, no ingress and a separate managed identity. No process needs an Azure admin password.
- Build [both reviewed images](README.md#check-the-release-locally). Use [onboarding.bicep](onboarding.bicep) in its own deployment with the existing environment, registry, vault, runtime identity, a distinct provisioner identity and the two image digests. Give both identities registry pull and read access only to their secrets below. Avoid vault-wide grants.

| Key Vault reference | Processes | Contents |
| --- | --- | --- |
| `diraya-control-url` | All three | Restricted control login URL |
| `diraya-setup-key` | All three | 32 random bytes encoded as unpadded base64url. Keep recoverable with registry backups. Changing it requires re-encryption |
| `diraya-provision-url` | Provisioner | Private maintenance login URL with role and database creation privileges |
| `diraya-app-secret` | App and worker | Microsoft application credential |
| `diraya-setup-profile` | App and worker | Reviewed server-side limits, operations and polling intervals |
| `diraya-workers-ai-token` | App and worker, optional | Account-scoped Workers AI token for inference on the dedicated free account |
| `diraya-cloudflare-account-id` | App and worker, optional | That account's 32 lowercase hexadecimal characters |

The profile accepts only `operations`, `limits` and `workers`. Start with a reviewed [production configuration](../../packages/company-brain/README.md#production-configuration). The following is a configuration example for private search, not an agreed customer policy.

```json
{
  "operations": ["sync", "index", "read", "generate"],
  "limits": {
    "revision": "initial", "tools": ["search"], "maxSteps": 3, "parallelism": 1,
    "maxModelCalls": 12, "maxReplans": 1, "allowIntake": true
  },
  "workers": { "librariesMs": 60000 }
}
```

Pass `botAppId`, `botTenantId` (registration home), `defaultOpenAIModel`, `defaultGeminiModel`, `defaultRetentionDays` (1–99999 or `none`) and `maxOrganisations`. Supply reviewed `defaultClaudeModel` and `defaultGrokModel` values or let the administrator enter those model IDs. Setup checks customer credentials against the chosen model's metadata. The free option checks local configuration only. Confirm generation, structured responses and embeddings separately with approved usage. The template sets `DIRAYA_CONTROL_URL` to opt into this runtime. Do not mix it with fixed pilot or slot settings.

Budget at least two control connections and two per organisation in **each** of the app and worker pools. Leave extra server capacity for provisioning, administration and overlapping releases. A failed reservation still occupies its slot for safe retry. All three services use a single running replica each. Review actual spend and available trial credit before deploying. Processes share access to encrypted configuration across tenants. Use separate infrastructure if process isolation is required.

## Acceptance and recovery

Run with Docker and the local images from the build guide. The test uses a disposable TLS PostgreSQL instance with an internal network, no live Graph access and no provider usage.

```sh
bicep build deploy/azure/onboarding.bicep --stdout >/dev/null
bash deploy/azure/provision-test.sh diraya-local-worker:teams-azure diraya-local-application:teams-azure
```

A failed consent or form check does not start provisioning. The database records one revision per successful settings change. The provisioner can reclaim a job after five minutes if interrupted. Save and retry a failed setup with the same administrator or another verified Global Administrator. If a resource identity changed or the template is unavailable, investigate the private database before retrying. Do not recreate a missing binding or rotate a key to clear the error.

Application and worker discovery poll every ten seconds. Readiness expires after 75 seconds without a matching heartbeat. If the service cannot confirm startup after two minutes, check platform health and the approved library, then retry. Complete the [two-directory live checks](../../TEAM.md#self-service-onboarding) before launch. Offboarding, key recovery and permission revocation require a verified operational procedure before taking customer data.

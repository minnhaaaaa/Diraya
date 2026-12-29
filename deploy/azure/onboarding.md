# Self-service Microsoft 365 onboarding

The administrator starts at **Set up Diraya** on the website. One platform deployment can accept new Microsoft work directories up to its configured capacity. The [fixed pilot](README.md) and [operator-managed installations](tenants.md) remain available separately.

## What the customer does

1. Sign in at `/setup` as an active Microsoft Global Administrator. Review Microsoft's consent prompt for the directory. Diraya checks the signed identity, role, membership and app grant. The browser cannot supply an organisation ID to register.
2. Choose Gemini or OpenAI, supply the organisation's API key and select a SharePoint site from the suggestions. If the site is missing, paste its site URL. Optionally start indexing PDFs in the default document library. Indexing uses the customer's API account.
3. Review the visible defaults and save. **Advanced** lets IT change the model ID, retention for new assignments and access from all active members to up to 25 named work sign-ins. Guests and disabled accounts are excluded. Each employee still needs their own access to each result.
4. The page refreshes while provisioning. When both processes report the current configuration, **Manage sources** opens the source panel using the same session. Check sync or enable indexing here. A later disconnect survives a restart.
5. A Teams administrator must make the reviewed package available and [install it for the chosen audience](https://learn.microsoft.com/en-us/microsoftteams/install-teams-apps). The link opens Teams admin centre. Confirm with an eligible employee and a restricted employee. The ready screen confirms the services started. It cannot confirm app installation, successful indexing or a first cited answer.

Sign in again after a restart or a session expiry of at most ten minutes. Saved progress belongs to the directory. A blank key during an edit keeps the existing encrypted credential. Changes to the provider or library require a separate migration with a reindex and source-withdrawal review. This release covers private Teams questions over one approved SharePoint library. Additional connectors, group destinations and delegated background actions remain outside this setup flow.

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

Pass `botAppId`, `botTenantId` (registration home), `defaultOpenAIModel`, `defaultGeminiModel`, `defaultRetentionDays` (1–99999 or `none`) and `maxOrganisations`. Choose compatible models with the customer. The setup check reads [Gemini](https://ai.google.dev/api/models) or [OpenAI](https://developers.openai.com/api/reference/resources/models/methods/retrieve) model metadata. Confirm generation and embeddings separately with approved usage. The template sets `DIRAYA_CONTROL_URL` to opt into this runtime. Do not mix it with fixed pilot or slot settings.

Budget at least two control connections and two per organisation in **each** of the app and worker pools. Leave extra server capacity for provisioning, administration and overlapping releases. A failed reservation still occupies its slot for safe retry. All three services use a single running replica each. Review actual spend and available trial credit before deploying. Processes share access to encrypted configuration across tenants. Use separate infrastructure if process isolation is required.

## Acceptance and recovery

Run with Docker and the local images from the build guide. The test uses a disposable TLS PostgreSQL instance with an internal network, no live Graph access and no provider usage.

```sh
bicep build deploy/azure/onboarding.bicep --stdout >/dev/null
bash deploy/azure/provision-test.sh diraya-local-worker:teams-azure diraya-local-application:teams-azure
```

A failed consent or form check does not start provisioning. The database records one revision per successful settings change. The provisioner can reclaim a job after five minutes if interrupted. Save and retry a failed setup with the same administrator or another verified Global Administrator. If a resource identity changed or the template is unavailable, investigate the private database before retrying. Do not recreate a missing binding or rotate a key to clear the error.

Application and worker discovery poll every ten seconds. Readiness expires after 75 seconds without a matching heartbeat. If the service cannot confirm startup after two minutes, check platform health and the approved library, then retry. Complete the [two-directory live checks](../../TEAM.md#self-service-onboarding) before launch. Offboarding, key recovery and permission revocation require a verified operational procedure before taking customer data.

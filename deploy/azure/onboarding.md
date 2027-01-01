# Self-service Microsoft 365 onboarding

The administrator starts at **Set up Diraya** on the website. One platform deployment can accept new Microsoft work directories up to its configured capacity. The [fixed pilot](README.md) and [operator-managed installations](tenants.md) remain available separately.

## What the customer does

1. Sign in at `/setup` as an active Microsoft Global Administrator. Review Microsoft's consent prompt for the directory. Diraya checks the signed identity, role, membership and app grant. The browser cannot supply an organisation ID to register.
2. Choose an [AI connection](#ai-connections) for the organisation. Select a SharePoint site or paste its URL. Optionally start indexing authorised PDFs in its default document library. Indexing uses the selected search provider's allowance.
3. Review the employee audience. The default is all active members. **Advanced** lets IT limit access to up to 25 named work sign-ins, change the model ID where supported and set retention for new assignments. Guests and disabled accounts are excluded. Each employee still needs their own access to each result.
4. To install the personal Teams app for that audience, approve automatic installation and save. If the option is unavailable or IT prefers managed distribution, use the [Teams admin centre](https://learn.microsoft.com/en-us/microsoftteams/install-teams-apps). Changing the audience in the form clears installation approval.
5. Saving starts setup immediately. The page shows progress while the application and worker verify the saved settings. When both services are ready, **Manage sources** opens the source panel in the same session. Check sync or enable indexing here. A later disconnect survives a restart. Review Teams installation counts separately. Verify the app and a cited answer with an eligible employee, then test a restricted employee.

Sign in again after a restart or a session expiry of at most ten minutes. Saved progress belongs to the directory. A blank key during an edit keeps the existing encrypted credential. Changes to the provider or library require a separate migration with a reindex and source-withdrawal review.

## Work settings

Start with one SharePoint library and two named employees. **Work settings** is optional. Leaving it empty keeps private document search. The application and worker load the same version of each organisation’s settings. Only the platform profile can enable a capability. An employee still needs current Microsoft access.

| Admin choice | Additional step | First live check |
| --- | --- | --- |
| Shared assignments | Enter an existing Teams group chat link or ID, a label and a key. Optionally name a backup by work sign-in. | Preview `/share <key>` privately, confirm, then use `/work` in the approved group. Recheck after removing a member. |
| Private search | Allow Outlook, Teams chats, Teams meetings, Teams channels, Gmail, public Slack channels and GitHub repositories independently. Save and select the resources under **Manage sources**. | Search each employee’s own messages. A group approval must never make its message history searchable. Check that sharing a mail excerpt needs a separate setting and private confirmation. |
| Approved actions | Give a route key, eligible work sign-ins and approval window. Set exact recipients for a new Outlook draft or send, and/or a Word filename, title and folder item ID in the chosen library. | Ask privately for a new Outlook message. Select an approved destination. Use `/do <key> <assignment>` for combined document and mail routes. Reject the first preview. For an approved test, verify the actual destination and replay the event without a second write. |
| Background research | Choose eligible work sign-ins and an end time. Each employee sends `/connect-watch` privately and signs in to Microsoft, then selects **Watch changes** on a verified result. | Update a cited file and restart the worker. Check that `/disconnect-watch` blocks further access even with a cached token. `/stop` stops watches in the current conversation. |

Before rolling out [personal source renewal](../../packages/teams-host/README.md#employee-connection-setup), reapply the Teams schema in each existing tenant database. Keep the setup key stable across deployments. Verify one private connection, restart the application and check that the employee can still open the cited original. Turning off a source must block the next lookup and any pending reply.

**Background research** uses separate consent. Private sign-in links expire after five minutes. Every group reader needs separate delegated consent. The service binds each encrypted offline grant to a directory, settings version and employee. Changing settings clears all offline grants in that organisation, including pending sign-in attempts. Employees must reconnect. A disconnect removes Diraya’s stored access and does not revoke the directory’s Microsoft application consent. Background work cannot approve or send mail.

Use the [Teams permissions](../../packages/teams-host/README.md#employee-and-group-access) for the features the organisation approves. For offline research, register the additional HTTPS Web redirect `/setup/watch` and allow delegated `offline_access`, `User.Read`, `Files.Read.All` and, for group membership, `Chat.ReadBasic`. Do not paste refresh credentials into setup. The optional actions support new mail and new Word files. Replies, forwarding and attachment selection remain outside the Teams route editor.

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
- Before rolling out employee sign-in, follow the [Teams OAuth instructions](../../packages/teams-host/README.md#run-it-with-the-company-brain). Set `teamsOAuthConnection` to the name of the existing Azure Bot connection. The template passes that name to the application and does not configure Microsoft credentials. Apply the updated [Teams schema](../../packages/teams-host/schema.sql) to each existing tenant database with its migration login before restarting. New tenant provisioning includes this schema automatically.
- For a single-tenant trial only, set `singleTenantPilot=true` and use its confirmed bot home directory. This selects the tenant-specific Microsoft sign-in endpoint and limits the application, Teams installation and provisioning to that directory. Use a dedicated control database. Keep the default off for general multi-organisation onboarding.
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

To offer private search, enable only the approved tools among `outlook`, `teams`, `teamsChannels`, `teamsMeetings`, `gmail`, `slack` and `github`. Complete [employee connection setup](../../packages/teams-host/README.md#employee-connection-setup) before offering them. The website’s Google login does not grant mailbox access. Enable an assignment polling interval in `workers.assignmentsMs` with a positive replan budget to offer background research. Leave library polling enabled. Only organisations that approve background actors start assignment polling. The control schema must include the `watch_grants` column. Reapply [enrolment.sql](../../packages/company-brain/enrolment.sql) as the schema owner before deploying over an existing installation.

Pass `botAppId`, `botTenantId` (registration home), `defaultOpenAIModel`, `defaultGeminiModel`, `defaultRetentionDays` (1–99999 or `none`) and `maxOrganisations`. Supply reviewed `defaultClaudeModel` and `defaultGrokModel` values or let the administrator enter those model IDs. Setup checks customer credentials against the chosen model's metadata. The free option checks local configuration only. Confirm generation, structured responses and embeddings separately with approved usage. The template sets `DIRAYA_CONTROL_URL` to opt into this runtime. Do not mix it with fixed pilot or slot settings.

Budget at least two control connections and two per organisation in **each** of the app and worker pools. Leave extra server capacity for provisioning, administration and overlapping releases. A failed reservation still occupies its slot for safe retry. All three services use a single running replica each. Review actual spend and available trial credit before deploying. Processes share access to encrypted configuration across tenants. Use separate infrastructure if process isolation is required.

## Acceptance and recovery

Run with Docker and the local images from the build guide. The test uses a disposable TLS PostgreSQL instance with an internal network, no live Graph access and no provider usage.

```sh
bicep build deploy/azure/onboarding.bicep --stdout >/dev/null
bash deploy/azure/provision-test.sh diraya-local-worker:teams-azure diraya-local-application:teams-azure
```

In one isolated [release test](provision-test.sh) with the local application and worker images, **432 ms** elapsed from the first save until both services reported readiness and the installer woke up. The test used no Microsoft or Azure services. It measured neither Teams installation nor PDF indexing.

A failed consent or form check does not start provisioning. Each successful save commits a revision and sends an empty PostgreSQL notification. The first save wakes the private provisioner. Once provisioning succeeds, it wakes the application and worker. Edits to an active organisation wake both services directly. An approved Teams installation can start as soon as both services report readiness for that revision.

The services also check the control database every ten seconds to renew heartbeats and recover missed notifications. The provisioner can reclaim a job after five minutes if interrupted. Save and retry a failed setup with the same administrator or another verified Global Administrator. If a resource identity changed or the template is unavailable, investigate the private database before retrying. Do not recreate a missing binding or rotate a key to clear the error.

Readiness expires after 75 seconds without a matching heartbeat. If the service cannot confirm startup after two minutes, check platform health and the approved library, then retry. Complete the [two-directory live checks](../../TEAM.md#self-service-onboarding) before launch. Offboarding, key recovery and permission revocation require a verified operational procedure before taking customer data.

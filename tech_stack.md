# Diraya | Technology decisions

[Overview](README.md) · [Product plan](plan.md) · [System architecture](architecture.md)

## Decision register

The [Company Brain package](packages/company-brain/README.md) supports Gemini, OpenAI, Claude, Grok and an optional Cloudflare Workers AI connection. See the [test record](TEAM.md#self-service-onboarding) for verification status. Hosting, production identity and customer connections remain open.

| Area | Direction | Status |
|---|---|---|
| Application | Next.js for the hosted service and admin controls | The [English and Arabic source panel](packages/company-brain/README.md#source-management) runs at `/admin/sources`. The [Entra administrator flow](packages/teams-host/src/admin.ts) uses OpenID Connect with PKCE. Live consent and deployment remain pending. |
| Employee experience | Teams private and group chats with individual Microsoft Entra identities | [Delegated roster checks and English and Arabic cards](packages/company-brain/README.md#multiplayer-collaboration) tested offline. [Progress forms](TEAM.md#shared-progress-and-corrections) exercised in Chromium. [Verified host routing](packages/teams-host/src/interactions.ts) tested with controlled Graph and Connector responses. Live delivery pending. |
| Knowledge | Gmail, Outlook, Teams, Slack, SharePoint and Entra directory, independently configured | [Source settings](packages/company-brain/README.md#source-management) persist in PostgreSQL. SharePoint PDF indexing and [delegated Entra employee lookup](packages/company-brain/README.md#directory-links) have offline coverage. [Personal Outlook and Teams search](packages/company-brain/README.md#private-microsoft-365-search) uses delegated Microsoft Graph requests. [Gmail and Slack readers](packages/company-brain/README.md#gmail-and-slack-search) use employee grants and on-demand HTTP requests. PDF extraction requires a separate file decision. |
| PDF processing | Page-level text extraction and Arabic and English OCR | Poppler and Tesseract for text and scanned pages in the first worker |
| Runtime | TypeScript on Node.js 24 | [Microsoft 365 server integration](packages/company-brain/README.md#microsoft-365-server-integration) with [organisation limits and independent worker settings](packages/company-brain/README.md#production-configuration). Hosted deployment pending. |
| Persistence | PostgreSQL for assignment state, revisions, group membership, findings, work dependencies and activity | [Private recovery](packages/company-brain/README.md#private-assignment-memory) and [shared recovery](TEAM.md#shared-progress-and-corrections) tested. [Draft approvals and receipts](TEAM.md#outlook-draft-approval) tested across database restart. [Verified TLS and restart checks](TEAM.md#production-configuration) passed on isolated PostgreSQL with pgvector. Managed hosting pending. |
| Assignment intake | Organisation-selected structured model, PostgreSQL and Adaptive Cards 1.2 | [Private intake](packages/company-brain/README.md#natural-language-assignment-intake) uses the OpenAI, Gemini or Claude adapter. Apply the [migration](packages/company-brain/assignments.sql) for delivery receipts and interpretation labels. Enable it per organisation. [Offline tests](TEAM.md#natural-language-assignment-intake) used controlled responses. Live interpretation and Teams delivery remain open. |
| Orchestration | Organisation-selected planner, TypeScript search, procedure and review workers, PostgreSQL checkpoints | [Capability discovery](packages/company-brain/README.md#dynamic-capability-discovery) checks available tools against current policy, reader permissions and SharePoint evidence. [Temporary specialists](packages/company-brain/README.md#dynamic-specialist-creation) use the existing assignment checkpoints for worker identity, call limits and recovery. [Reviewer requests](packages/company-brain/README.md#autonomous-specialist-coordination) use the organisation’s structured model adapter and the same PostgreSQL plan history. [Read-only orchestration](packages/company-brain/README.md#dynamic-agent-orchestration) and [adaptive replanning](packages/company-brain/README.md#adaptive-replanning) tested offline and across database restart. The [background worker](packages/company-brain/README.md#background-orchestration) uses PostgreSQL row locks and expiring leases to refresh authorised research. [Draft approval](packages/company-brain/README.md#outlook-draft-approval) tested with a controlled connector. [Objective verification](packages/company-brain/README.md#objective-completion-verification) uses the configured provider and versioned PostgreSQL receipts. [Human clarification](packages/company-brain/README.md#human-clarification-and-escalation) adds a nullable PostgreSQL field and English and Arabic Adaptive Cards 1.3. The [assignment coordinator](packages/company-brain/README.md#assignment-execution) stores document claims and binds mail to verified outputs. Word generation uses Open XML and fflate. The SharePoint adapter checks the uploaded bytes through Graph. Apply the [assignment migration](packages/company-brain/assignments.sql) before starting the server. Live provider evaluation and tenant integration remain open. |
| Outlook destination | [Private draft planner](packages/company-brain/README.md#plan-a-draft-from-verified-research), PostgreSQL proposal reservations and a [Graph connector](packages/company-brain/src/microsoft.ts) | Separate adapters save drafts and [send approved plain-text emails](packages/company-brain/README.md#send-an-outlook-email). [Reply, reply all, forward and file handling](packages/company-brain/README.md#attachments-replies-and-forwarding) checks the source version, To, CC, BCC, parent header and file digests. [Chunked uploads](packages/company-brain/src/upload.ts) use delegated draft creation, Graph upload sessions and immutable IDs. [Offline and restart checks](TEAM.md#outlook-reply-all-copies-and-large-attachments) used controlled HTTP responses. Employee sign-in, permissions and live verification remain open. |
| Hosting | Azure Container Apps and managed secret storage, evaluating UAE deployment first | [Bicep templates](deploy/azure/README.md) support independent application and worker sizes. The smaller pair passed isolated checks. Live capacity and cost remain unverified. |
| Organisation isolation | Shared Next.js application, background worker and separate private database provisioner | [Self-service enrolment](deploy/azure/onboarding.md) with encrypted configuration and a restricted PostgreSQL database per directory. Two-directory checks passed offline. Live Microsoft verification remains open. |
| Retrieval | PostgreSQL full-text search and pgvector cosine search combined with RRF | Exact record lookup and [one-hop traversal](packages/company-brain/README.md#record-relationships) use a PostgreSQL GIN index across linked, approved libraries. |
| [Knowledge graph](packages/company-brain/README.md#knowledge-graph) | PostgreSQL relationships tied to current PDF passages | Typed IDs can link records across approved libraries in one organisation. Every reader must retain access. |
| [Conflict handling](packages/company-brain/README.md#linked-sources-and-conflicts) | Question-specific comparison through the organisation’s selected model and an independent authority lookup | Gemini, OpenAI and Claude request formats tested offline. Live accuracy, cost and each organisation’s policy integration remain open. |

Choose the minimum infrastructure that passes the [release checks](plan.md#release-evidence). Keep policies, evidence references, procedures and assignment history portable. Verify hosting, backups, logs, OCR and model processing locations separately.

## Enterprise AI connections

Each organisation chooses its answer model during [onboarding](deploy/azure/onboarding.md#ai-connections). Claude and Grok also require a separately approved Gemini or OpenAI key for embedding documents and queries. Employees continue using their own Microsoft identities and permissions in Teams. A consumer chat subscription alone does not establish API access.

| Option | What the administrator connects |
|---|---|
| [Claude](https://platform.claude.com/docs/en/api/overview) | An Anthropic API workspace with authorised access to the selected Claude model. |
| [OpenAI](https://developers.openai.com/api/reference/overview) | An OpenAI API project with model access and billing. Retain [Azure OpenAI](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/how-to/managed-identity) as a separate connection path for customers with a Microsoft deployment. |
| [Grok](https://docs.x.ai/developers/quickstart) | A customer-funded Grok API team with permission to use the selected model. |
| [Gemini](https://ai.google.dev/gemini-api/docs/api-key) | A Google Cloud project with the Gemini API enabled, appropriate billing and authorised model access. |
| [Cloudflare Workers Free](https://developers.cloudflare.com/workers-ai/platform/pricing/) | Consent to use Llama 3.3 and BGE-M3 through Diraya's dedicated free account. No customer key. The shared daily allowance can run out. |

**Proposed connection behaviour**

- The administrator selects the provider and model. Verify the organisation’s authorisation, permitted data use and model capabilities before enabling work. Keep credentials scoped to that organisation and outside chat, prompts and logs.
- Use the same assignment, permission and approval checks across providers. The model proposes actions. The service validates and executes them. A model connection grants no access to mail, files or other business systems.
- If access expires, quota runs out or a required capability is unavailable, preserve progress and notify the administrator. Never forward company data to a different provider or charge another account automatically.
- Verify each connection independently with English, Arabic and mixed-language assignments. Check tool arguments, approval handling, revocation, interrupted work and destination evidence. Record results by provider, deployment and model. Advertise support only after that path passes.

## Keeping company knowledge current

Use [Microsoft Graph change notifications](https://learn.microsoft.com/en-us/graph/change-notifications-overview) for supported resources. For authorised SharePoint document libraries, use [drive delta queries](https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0) for initial enumeration and subsequent changes. Track progress per library. Recheck permissions independently of content changes.

Use live lookups when background indexing is unavailable or the index may lag. Measure the time from source change to a verified answer separately from indexing time. Notification delivery, provider limits and OCR can delay updates. Do not promise zero latency.

The first [delegated SharePoint lookup](packages/company-brain/README.md#finding-a-pdf-while-the-library-is-syncing) checks up to six candidates in one selected library and can index one permitted PDF. It requires both employee access and an independent library indexing grant. The supervisor tracks selection revisions in PostgreSQL. Live latency and throttling still need measurement.

## Connector requirements

**Microsoft feasibility.** Plan for [central Teams app installation](https://learn.microsoft.com/en-us/microsoftteams/install-teams-apps) for all eligible employees. [Teams bot SSO](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/authentication/bot-sso-overview) covers private and group chats. Channel authentication needs separate planning. [Creating a draft](https://learn.microsoft.com/en-us/graph/api/user-post-messages?view=graph-rest-1.0) requires delegated Mail.ReadWrite for this path. Restrict the service to the approved operation and [retrieve the saved message](https://learn.microsoft.com/en-us/graph/api/message-get?view=graph-rest-1.0) for verification. If the grant is declined, preserve progress and mark draft creation blocked. For [sending](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0), check delegated Mail.Send independently and require Mail.Read for verification against Sent Items.

Google classifies [gmail.readonly](https://developers.google.com/workspace/gmail/api/auth/scopes) as restricted. Plan for restricted-scope verification and a security assessment for server processing or transmission. Before enabling Gmail in production, confirm permitted use and transfer for each AI provider under the [Workspace API user data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy). If approval is missing, keep Gmail unavailable and allow other authorised sources to continue.

**Slack launch boundary.** Teams remains the first employee interface. Use [Slack Real-time Search](https://docs.slack.dev/apis/web-api/real-time-search-api/) for user-initiated requests within the configured scope. Verify the employee’s linked Slack identity. Require both administrator and user grants for private channels and files. Search permission alone does not allow file downloads. For the commercial app, confirm Slack Marketplace eligibility before enabling this path. Keep retrieval on demand and exclude Slack content from background indexing.

Review provider terms, permissions, availability and actual deployment behaviour before enabling each path. See [source controls](architecture.md#company-brain-sources) for the administrator experience.

## Background email and phone alerts

Proposed for [urgent email calls](architecture.md#urgent-email-calls). The existing on-demand mail grant alone does not enable background processing in Diraya.

- **Gmail** — Use [Gmail push notifications](https://developers.google.com/workspace/gmail/api/guides/push) through Cloud Pub/Sub. Renew watches daily and use mailbox history to reconcile changes.
- **Outlook** — Use [Microsoft Graph change notifications](https://learn.microsoft.com/en-us/graph/outlook-change-notifications-overview), renew subscriptions before expiry and reconcile the monitored inbox with [per-folder delta queries](https://learn.microsoft.com/en-us/graph/delta-query-messages).
- **Reliability** — Persist progress per mailbox, periodically check for missed changes and report stale coverage. Continuous operation is a design goal. Delivery can be delayed.
- **Voice** — Provider undecided. Verify outbound calling to UAE numbers, caller identification, Arabic and English speech, delivery status, cost limits, data handling and applicable calling requirements before activation. Keep email content out of the voice provider request.

## Proposed deployment

1. **Deploy the service.** We propose running [Next.js in a container](https://nextjs.org/docs/app/getting-started/deploying) on Azure Container Apps with an HTTPS endpoint for Teams. Run the worker separately without public ingress. Store durable state in managed PostgreSQL, keep credentials in a managed secret store and monitor failures without logging message bodies.

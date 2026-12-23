# Diraya Company Brain

Server-side TypeScript for the [first shared goal](../../TEAM.md). One instance serves one customer-approved SharePoint document library. It synchronises PDFs and answers questions from current, permitted passages. There is no upload route, sample dataset or employee-facing web app.

## Run the checks

Use Node.js 24, pnpm 10 and Poppler (`pdftotext` and `pdftoppm`). Install Tesseract with the `ara` and `eng` language packs on workers that process scans. From the repository root run

```sh
cd packages/company-brain
pnpm install --frozen-lockfile
pnpm check
pnpm test
```

The tests use an isolated PostgreSQL engine with pgvector, in-memory test PDFs, deterministic test embeddings and controlled Graph/model responses. They do not need cloud credentials. The test doubles are outside the runtime package entry point.

## Connect the host

Apply [schema.sql](schema.sql) once to a dedicated PostgreSQL database with pgvector available. Use a migration identity to install the extension. The worker and application need only the appropriate data access. Keep database connections, service grants and model credentials on the server.

The example below shows the interface for the Teams and identity workstream. The arguments must come from trusted application services. Never accept identity, audience, grants, provider configuration or callback implementations from an HTTP body.

```ts
import { companyBrain, postgres, sharePoint, openAI, runWorker } from "./packages/company-brain/src/index.ts";

const brain = companyBrain({
  db: postgres(pool),
  library: sharePoint({ tenant, drive }, sharePointHostname, {
    service: getApprovedLibraryToken,
    delegated: getCurrentReaderToken,
  }),
  models: openAI(getOrganisationApiKey, approvedResponsesModel),
  authorize: checkCurrentPolicy,
  allowText: checkContentPolicy,
});

// In the administrator's connect action
await brain.connect();

// In the separate worker process
await runWorker(brain, abortSignal, configuredPollIntervalMs, recordWorkerEvent);

// In the authenticated Teams handler
const result = await brain.ask({ actor, audience, assignment, purpose }, question);
```

- Bind one library, tenant, credential broker and provider together. Scope the background grant to a library approved in full. Do not use this implementation for a folder-only grant. Use a delegated token for each reader, including the acting employee. Missing access never falls back to the service grant.
- Implement [Policy](src/types.ts) to verify organisation, assignment membership, the complete current audience, allowed operations, enabled connection, approved model usage and spending limits. The content policy must reject restricted material and secrets before storage or transmission. Both checks are required. Treat returned text as untrusted and render citations from the supplied metadata.
- On disconnect, revoke access in the host, stop the worker and call `brain.disconnect()` under the authorised removal policy. This deletes that connection’s local index and cursor. Rebuilding with another embedding space requires an explicit reindex. Never switch providers silently.
- The worker reconciles [Graph delta pages](https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0) on a timer. Each page commits changes and its cursor together. A new revision withdraws old chunks before fresh extraction. Interrupted indexing can be reclaimed after five minutes. Monitor worker errors and investigate pending revisions with three attempts. Use a sandboxed worker with resource limits for untrusted documents.

## Retrieval and answers

1. Extract page text with Poppler. OCR pages without readable text. Preserve page numbers and original text when normalising Arabic and English for keyword search. Split into overlapping passages within each page.
2. Search the same library and embedding space in parallel. PostgreSQL ranks matching terms using inverse document frequency and saturating term frequency. [pgvector](https://github.com/pgvector/pgvector) ranks cosine distance exactly. Each list returns up to 60 candidate IDs without passage text.
3. Check the current Graph revision and delegated access for every recipient. Filter each list before [reciprocal rank fusion](https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking). Each distinct passage gets one vote per list at its one-based rank. Sum `1 / (60 + rank)` across lists. An absent passage gets no vote. The result is a rank score, never a confidence probability.
4. Pass at most six permitted passages to the approved model. The initial OpenAI adapter uses [text-embedding-3-small](https://developers.openai.com/api/docs/guides/embeddings) and the organisation’s chosen [structured-output model](https://developers.openai.com/api/docs/guides/structured-outputs). It requests a concise answer supported by one excerpt. The server resolves its ID to an exact quote, file URL, version and page.
5. Verify the quote against the passage and ask the model to assess support separately. Recheck authorisation and revision before disclosure. Any unsupported claim withholds the entire answer. A model check can still be wrong. Always show the evidence.
6. Handle `insufficient_evidence` without implying that a restricted file exists. Treat thrown policy, provider and infrastructure errors as unavailable operations. Do not expose raw exceptions in chat or logs.

## Limits before rollout

- The Teams host, consent broker, content screening, admin controls, secrets, hosted worker deployment and production tenant are external dependencies. Graph and OpenAI need live verification. Other source and model adapters remain planned.
- New files can lag until the next delta and indexing pass. Stale revisions are refused. Live full-text fallback and push notifications remain open. Multiple delegated Graph checks and exact vector search require load testing. Restricted entries can crowd permitted results out of the bounded candidate lists.
- PDF limits are 32 MiB and 300 pages. Mixed pages with both a text layer and scanned regions still need region-level OCR. Failed or locked files require operator review. A partial citation indicates that pages were omitted.
- Exercise [checkpoints 1 and 2](../../TEAM.md#checkpoints) with authorised accounts. Check two identities with different access, a revised PDF, withdrawal, English and Arabic questions, time to first correct citation and cost. An offline pass does not establish live readiness.

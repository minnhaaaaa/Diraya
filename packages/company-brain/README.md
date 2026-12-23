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

### Optional provider test

An organisation pays for its own API use. Employees keep their own Microsoft identities. A ChatGPT login cannot authenticate this service. For development, an eligible subscriber can [link promotional credits to an API organisation](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions). Check that the credits are active before making requests. An administrator can create a [dedicated OpenAI project and service account](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform) with approved model and spending limits. Keep the key on the server, outside chat, source control and logs.

With approval to spend test credits, supply `DIRAYA_TEST_OPENAI_KEY` and `DIRAYA_TEST_OPENAI_MODEL` through a private environment and run `pnpm test:provider`. This separate command calls the OpenAI embeddings and Responses APIs. It uses only [fixed public implementation facts](test/provider.live.ts), isolated PostgreSQL with pgvector and in-memory PDFs. It checks an English and an Arabic request for the same fact, the exact quote, page, answer language and two questions with missing information. It never reads a customer drive or local PDF. Use the same hosted identity and source checks as the release plan for live acceptance. The regular test suite stays offline.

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
- On disconnect, revoke access in the host, stop the worker and call `brain.disconnect()` under the authorised removal policy. This deletes that connection’s local index and cursor. This version changes the passage format. An older index or changed embedding space requires a rebuild. Stop the worker, remove the old derived index with the authorised disconnect action, reconnect the approved library and resynchronise before serving answers. Source documents remain in SharePoint. Reindexing uses the organisation’s embedding budget. Never switch providers silently.
- The worker reconciles [Graph delta pages](https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0) on a timer. Each page commits changes and its cursor together. A new revision withdraws old chunks before fresh extraction. Interrupted indexing can be reclaimed after five minutes. Monitor worker errors and investigate pending revisions with three attempts. Use a sandboxed worker with resource limits for untrusted documents.

## Retrieval and answers

1. Extract page text with Poppler. OCR pages without readable text. Preserve page numbers and original text when normalising Arabic and English for keyword search. Keep paragraphs with their short headings and lists. Long blocks split at sentence or word boundaries with a bounded overlap. Passages stay within a page and at most 900 UTF-16 units. Normalise Arabic display forms and direction controls for model input, screen both representations and retain the original passage for quotes. Index Arabic words with and without the definite article.
2. Search the same library and embedding space in parallel. PostgreSQL ranks matching terms using inverse document frequency and saturating term frequency. [pgvector](https://github.com/pgvector/pgvector) ranks cosine distance exactly. Each list returns up to 60 candidate IDs without passage text.
3. Check the current Graph revision and delegated access for every recipient. Filter each list before [reciprocal rank fusion](https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking). Each distinct passage gets one vote per list at its one-based rank. Sum `1 / (60 + rank)` across lists. An absent passage gets no vote. The result is a rank score, never a confidence probability.
4. Select up to six permitted passages by RRF. Present the strongest hit from each distinct document page first, then any remaining passages in rank order. The initial OpenAI adapter uses [text-embedding-3-small](https://developers.openai.com/api/docs/guides/embeddings) and the organisation’s chosen [structured-output model](https://developers.openai.com/api/docs/guides/structured-outputs). It requests a supporting phrase first and a concise answer in the question’s dominant language. The server matches the phrase to exactly one passage, ignoring case, PDF bullets and whitespace differences. Ambiguous and invented phrases cannot become citations. The returned quote, URL, version and page come from the original authorised source.
5. Reject wrong-language answers, malformed mixed-script words and repeated questions before asking the approved model to verify every claim against its quote. Treat the language checks as heuristics. Recheck authorisation and revision before disclosure. Any unsupported claim withholds the entire answer. A model can approve its own mistake. Review the meaning, translation and evidence separately.
6. Return only `insufficient_evidence` to the host for withheld answers. The optional server-side `onAbstention` callback receives a reason code only. Keep these aggregate diagnostics private. Never send the reason to employees or imply that inaccessible content exists. Treat thrown policy, provider and infrastructure errors as unavailable operations.

## Limits before rollout

- The Teams host, consent broker, content screening, admin controls, secrets, hosted worker deployment and production tenant are external dependencies. Graph and OpenAI need live verification. Other source and model adapters remain planned.
- New files can lag until the next delta and indexing pass. Stale revisions are refused. Live full-text fallback and push notifications remain open. Multiple delegated Graph checks and exact vector search require load testing. Restricted entries can crowd permitted results out of the bounded candidate lists.
- PDF limits are 32 MiB and 300 pages. Mixed pages with both a text layer and scanned regions still need region-level OCR. Failed or locked files require operator review. A partial citation indicates that pages were omitted.
- Exercise [checkpoints 1 and 2](../../TEAM.md#checkpoints) with authorised accounts. Check two identities with different access, a revised PDF, withdrawal, English and Arabic questions, time to first correct citation and cost. An offline pass does not establish live readiness.

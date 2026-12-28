# Diraya | Two-person delivery plan

[Product plan](plan.md) · [Architecture](architecture.md) · [Technology choices](tech_stack.md) · [Engineering rules](agents.md)

**First shared goal** — An employee asks a question in Teams about an authorised SharePoint PDF. Diraya answers using the organisation’s AI connection and cites the correct page. A colleague without access cannot see the restricted material.

**Status** — Company Brain implementation has started. All live checkpoints are pending. Minha owns all three core features. The complementary split for her teammate is proposed. Each owner builds the complete experience, including the user interaction, service logic, persistence, permissions, failure handling, automated tests, deployment and live demonstration. The other person reviews the change and tests it as a user.

## Who owns what

| Owner | Features owned end to end | First deliverable |
|---|---|---|
| **Minha** | **Company Brain** — source selection, automatic synchronisation, retrieval, permissions, PDF extraction, citations and freshness | Answer a question from a permitted SharePoint PDF and cite the correct page |
| **Minha** | **Multiplayer collaboration** — invitations, private and shared context, contributions, live updates, takeover and handoff | Two colleagues contribute evidence without sharing private mail |
| **Minha** | **Dynamic agent orchestration** — durable assignments, planning, temporary specialists, dependencies, revisions, approvals and verification | Resume an interrupted assignment and revise the plan when evidence changes |
| **Teammate** | Teams deployment and identity, organisation onboarding, provider connections, Outlook draft execution, administration and service operations | Centrally install Diraya, verify two employee identities and connect one customer-funded provider |
| **Together** | Agree the interfaces, review each other’s work, exercise isolation and recovery, validate the product with employees and decide release readiness | Run the first shared goal with two work identities on the same deployed build |

**Boundary decisions.** The teammate owns Teams installation and sign-in. Minha owns the employee conversation and all knowledge retrieval, including Teams history and Outlook reading. Minha decides when an authorised action is needed and evaluates the result. The teammate builds the Outlook write and read-back operation. Keep reading, drafting and sending independently authorised.

## First working session

- [ ] **Together** choose the hosted environment and confirm the proposed runtime, storage and worker in the [technology register](tech_stack.md#decision-register). Identify who can approve the test tenant, provider budget and source access. Record missing access as a blocker.
- [ ] **Minha** choose a permitted PDF, record the correct page and who can open it, then build the first source connection and a persistent assignment that can use it.
- [ ] **Teammate** initialise the shared Next.js project, document runnable commands, deploy the first reviewed build and connect Teams to Entra. Prepare two authorised work identities with different source access.
- [ ] **Together** agree the handoff below before integrating. Use separate feature branches, review each other’s changes and deploy the same commit for the joint run.

### The handoff between features

The teammate’s Teams integration supplies verified organisation and actor identities. Minha’s orchestration service binds the assignment ID, revision, purpose and audience. Her Company Brain rechecks access and returns permitted evidence with source, version, page, freshness and disclosure limits. The teammate’s provider integration receives only the authorised model input. The [Outlook connector contract](packages/company-brain/README.md#connector-and-recovery) binds the proposed draft to its operation ID and returns the independent read-back for Minha’s completion check.

Both paths use the [tool result contract](architecture.md#how-an-assignment-earns-completion). Recheck permissions before model use, sharing and writing. The AI provider cannot grant access. Keep provider selection at company level and each employee’s work identity separate.

## Company Brain build record

**23 December 2026 · Component evidence only.** The [server package](packages/company-brain/README.md) covers parts of checks 02, 05, 06, 07, 08, 09 and 10. No live acceptance box is checked.

- The automated suite exercises real PDF text extraction, bilingual token handling, pgvector and keyword ranking, RRF, source change replay, isolation, permission loss, cancellation and citation checks. The database integration cases also ran against native PostgreSQL 18 with pgvector 0.8.1.
- An offline check used a 12-page reference PDF, 22 passages, multilingual E5 embeddings and a local Llama 3.2 3B model. Relevant passages appeared in the top six for two English and two Arabic questions. The final support check allowed one English response and withheld three, including both Arabic responses. This small diagnostic does not establish production answer quality. A rasterised page also passed an English OCR spot check.
- The repeat used the same English PDF and offline models after the passage and answer changes. The original splitter separated a definition from its explanation. The English draft combined the two excerpts while citing only one. Both original Arabic drafts copied English text. The local models were diagnostic tools only. The service has no local fallback.
- The new index contained 33 passages. All four questions again retrieved a relevant page within the six passages. The final run answered **2/4**, both English. Both Arabic drafts mixed scripts inside words and were withheld. A separate check with manually authored reference answers passed both English answers and one of two Arabic answers through the same verifier. Do not count those as generated answers.
- Four additional answerable questions produced two English answers and one Arabic answer. The verifier rejected an invented numerical range in the fourth. An English and an Arabic question with no answer in the document both produced abstentions. A separate two-page Arabic text fixture ranked the intended page first for both Arabic questions, but neither generated reply passed verification. These small development cases are insufficient for a release decision.
- Type checking, 23 offline tests and the database cases on native PostgreSQL 18.7 with pgvector 0.8.1 passed. The [provider test](packages/company-brain/README.md#optional-provider-test) stopped with missing configuration and ran with controlled responses. An authorised API run is pending. Keep bilingual acceptance open until both reviewers check relevance, wording, source support and justified abstentions independently on fresh questions.
- **Minha** — Verify a real library sync, citation quality, scanned Arabic PDFs, permission changes and retrieval latency with the approved organisation model. Review false abstentions separately from retrieval misses.
- **Teammate** — Supply the verified tenant, assignment and audience, scoped Graph grants, content policy and approved model connection. Run the joint acceptance checks below on a hosted build.

**24 December 2026 · Gemini API evaluation.** This covers parts of checks 02, 05, 06, 07 and 10. The [public test](packages/company-brain/test/provider-cases.ts) runs separately from customer acceptance.

- The live Gemini Developer API run used `gemini-embedding-2` and `gemini-3.1-flash-lite`. Two in-memory PDFs contained eight pages of public implementation facts. Poppler extracted English and tagged Arabic text. A controlled library supplied the files. No customer record, private reference PDF or Microsoft tenant was involved.
- The first two answers cited the correct English page in English and Arabic. Verification of the third answer timed out. The continuation batched the four outstanding question embeddings and completed the initial evaluation within 20 total requests. Both questions with missing evidence were withheld. Three of four answerable questions passed. The English answer based on Arabic text cited the right passage at rank 3. The Arabic answer lost the meaning of “every reader” even though the supporting Arabic page ranked first. The model verifier missed that omission.
- The prompt and verifier now require the answer to preserve who is covered. A separate language check flags an apparent loss of universal scope in direct questions about people when the source is one sentence. The [regression test](packages/company-brain/test/ranking.test.ts) covers both languages. The provider test allows 90 seconds per Gemini request. The server keeps its 60-second timeout.
- The focused live run (`pnpm test:gemini --access`) used eight further requests. English preserved “every reader” and cited page 3. Its phrase “validity of every reader” needs clearer wording. The Arabic response reached verification, which timed out after 90 seconds. No answer was released. The Arabic fix still needs live confirmation. The ranking and missing-evidence questions were not repeated after the prompt change.
- Type checking and 37 offline tests passed, including both full and focused tests with controlled responses, quota failure, withheld drafts on verifier timeout, citations, revoked access and isolation. A Gemini comparison on the original four reference-PDF questions, scanned Arabic, multi-sentence policies and a hosted Teams and SharePoint walkthrough still need approved evaluation. These small public cases do not measure production accuracy.

### Arabic verification retest

**24 December 2026 · Company Brain, checks 02, 05, 06, 07 and 09.** The approved Gemini free-tier project handled 18 requests across diagnostics and the live Arabic test. Only public implementation facts were used.

- An isolated Arabic verification sent the entire request in 182 ms and timed out before response headers at 60 seconds. Changing the verdict format alone also timed out. Reducing the output budget to 128 tokens produced a valid check in 785 ms on the same input, but another request still stalled. We observed HTTP 503 responses. The exact reason for the upstream delays is unknown.
- [The verifier](packages/company-brain/README.md#verification-latency-and-failures) now uses a 10-second deadline and can retry once after a new permission check when the host permits it. The previous 90-second test override is gone.
- **All three live Arabic cases passed** with `gemini-3.1-flash-lite` and `gemini-embedding-2`. Both supporting passages ranked first. The mixed-language RRF question returned 60 with English page 2. Verification received a 503 after 279 ms and succeeded on the authorised retry with headers in 687 ms. The Arabic source question preserved “كل قارئ” and cited page 3. Its verifier returned headers in 564 ms. The question about a founding date was withheld. A separate negative control rejected an Arabic claim that one reader’s access would suffice.
- The 11-request test took 78.25 seconds, including 46.09 seconds of intentional test pacing. One answer generation took 19.79 seconds to return headers. These are individual observations. A broader latency and wording review remains open.
- Type checking and 44 offline tests passed, including partial response timeouts, retry limits, refusal, changes to source version, budget, screening and reader access. A separate local OCR check on a two-page public fixture recovered the exact Arabic access sentence from a rasterised page, ranked it first, cited page 2 and withheld the shared answer after one reader lost access. The standalone heading was missing. Models and library access were controlled for this OCR check.
- The original reference PDF, customer deployment, real scans and the joint Teams and SharePoint walkthrough still need separate evaluation. Keep the live release boxes open.

### Original four-question retest

**24 December 2026 · Company Brain, checks 02, 05, 06, 07 and 09.** All four original questions produced verified answers on Gemini 3.1 Flash-Lite with Gemini Embedding 2. Each citation matched the expected PDF page and revision. Both Arabic answers explained the mechanism in Arabic. This small evaluation covers one technical guide and a controlled library. Live tenant acceptance remains open.

The isolated run extracted 33 passages from the original 12-page PDF. It indexed 32 technical passages after excluding group notes and editorial instructions. Keyword search, pgvector and RRF supplied the permitted shortlist. The document, raw answers, vectors and credentials stay outside the repository. Earlier runs used different models and 22 or 33 passages. The results do not isolate the effect of the model or the prompt.

| Question | Cited page | Generation | Verification |
|---|---:|---:|---|
| Earlier system states, English | 9 | 1.206 s | 1.234 s |
| Hybrid retrieval, English | 10 | 4.722 s | 10-second timeout, then 2.567 s |
| Historical reconstruction, Arabic | 9 | 2.845 s | HTTP 503 after 1.061 s, then 9.704 s |
| Semantic search, Arabic | 8 | 1.006 s | 0.898 s |

- Median generation time was 2.03 seconds with no generation retries. These figures measure API request and body time. The user also waits for retrieval, policy checks, verification and any recovery.
- In a separate comparison on the same public Arabic question and six passages, the old generator took 42.34 seconds and the revised one took 1.13 seconds. One pair cannot distinguish service variability from prompt or output changes. The reference run used 15 requests and the comparison used two.
- The [generation and verification controls](packages/company-brain/README.md#verification-latency-and-failures) have separate retry permissions. Type checking and 48 offline tests passed. Claude was checked with controlled responses only.

### Claude answer checks

**24 December 2026 · Company Brain, partial evidence for checks 02 and 05.** The Anthropic model list confirmed access to Claude Haiku 5.5 with structured outputs. The [adapter tests](packages/company-brain/test/claude.test.ts) check the generation and verification budgets, evidence matching, verdict counts, refusals and quota errors. The Haiku 5.5 requests disable adaptive thinking. Type checking and all 49 offline tests passed. This check sent no source content and measured no answer latency.

### Before multiplayer

**26 December 2026 · Company Brain, partial evidence for checks 04, 05, 06 and 07.** The server now requires an assignment revision alongside the audience. Type checking and 55 offline tests passed. Six [audience and citation tests](packages/company-brain/test/brain.test.ts) cover incomplete context, membership changes during a question, stale assignment versions, fresh retrieval after a join, access loss and different citation metadata between readers. The tests used controlled identities and provider replies. The live checks below remain open.

Recommended order for the first SharePoint walkthrough

1. **Minha** — Wire the source controls and persistent assignment API into the authenticated host with your teammate. Verify the approved library, initial scan, pending changes and extraction gaps without exposing restricted files.
2. **Teammate** — Supply a hosted Teams build, two verified identities with different permissions, the administrator grant, delegated access for each reader and one approved AI connection.
3. **Together** — Run [checkpoint 1](#1-start-work-and-connect-a-source-01-06-10-12) and [checkpoint 2](#2-get-a-useful-verifiable-answer-02-05-06-11). Check the same question privately and for both readers, revise the PDF, revoke access during an answer and repeat after restart. Compare model input, final citations and actual Teams delivery. Record the edit and first correct answer times separately. Keep the wider source and provider checks open for launch.

### Private assignment recovery

**26 December 2026 · Partial evidence for checks 01, 02, 05, 06, 07, 08, 09 and 10.** The [server API](packages/company-brain/README.md#private-assignment-memory) now saves private assignments, revisions, questions, waiting reasons and references to checked evidence. Type checking and 69 offline tests passed. The [assignment suite](packages/company-brain/test/assignments.test.ts) reopens an on-disk database, exercises delayed source access, prevents stale edits and checks that revoked citations disappear. It uses controlled Graph and provider responses.

An isolated PostgreSQL 18.7 instance and a separate Node.js process were both restarted. The original assignment ID, revision, constraints, Arabic waiting reason and question survived. Twelve simultaneous opening events produced one assignment. One of twelve competing edits succeeded. Eight identical question events produced one new revision. One of ten workers obtained the claim. An outdated worker could not save its result, and removal deleted all six test revisions.

**Next joint check** — The Teams host supplies the verified employee, tenant, personal conversation and activity IDs. Start a question, delay source consent, restart the service and reopen the original message. Restore consent, verify the cited page in SharePoint, revoke access and reopen the same saved work. Check the original chat, a second identity and a different organisation. The hosted walkthrough, automated retention cleanup and group participation remain open.

### Source management

**26 December 2026 · Partial evidence for checks 01, 05, 06, 07, 08, 09, 10 and 12.** The [source controls](packages/company-brain/README.md#source-management) save independent selections for each organisation. The frozen install, type check and all 79 offline tests passed. The [source tests](packages/company-brain/test/sources.test.ts) cover admin access, mailbox combinations, stale consent and confirmation, lost notifications, failed scans, assignment withdrawal and a reconnect during model authorisation. They use controlled grants and provider responses.

With PostgreSQL 18.7 and pgvector 0.8.1 in an isolated instance, one of twelve competing initial saves succeeded. After restarting the database and the Node process, the two libraries, scan status and private assignment survived. One of ten competing reductions applied. The retained library, stopped question and two change records matched the confirmed actions.

Chromium checks used the React panel with the server API, an isolated database and controlled consent responses. English and right-to-left Arabic passed at widths from 320 to 1440 pixels. The walkthrough checked keyboard opening and dismissal, unavailable controls, scope changes, failed scan and recovery, cancellation, confirmation, narrow dark layouts and access errors.

**Next joint check** — Mount the panel in the hosted admin route. Use real administrator and restricted employee identities to select an approved library and reject an unauthorised edit. Confirm the worker starts, a revised PDF becomes searchable and a scope reduction stops a pending question. Reconnect and confirm that old citations stay unavailable. Compare the source files, Teams replies and change history. Keep all live boxes open until verified.

### Permission-aware record relationships

**26 December 2026 · Partial evidence for checks 02, 04, 05, 06, 07, 09, 10 and 11.** The [relationship suite](packages/company-brain/test/relationships.test.ts) exercised twelve cases using Poppler, PostgreSQL with pgvector, test-only reference codes, controlled permissions and deterministic model responses. The complete offline suite passed 92 tests. No customer documents or live AI services were used.

- In a 68-page test collection, the supporting page was outside both top-60 rankings. Following a shared record ID found it within the six-passage limit. A separate Arabic PDF using Arabic digits linked to the English supporting page. Missing, restricted and similar IDs could not substitute for an explicit reference.
- A reader losing access on either side stopped use of the link. The tests checked model inputs, final citations, saved work, replacement and deletion, organisation and library isolation, and removal of both saved keys on disconnect.
- A separate PostgreSQL 18.7 instance with pgvector 0.8.1 indexed two test PDFs using the previous schema. Applying both updated scripts twice made those passages linkable without another embedding call. After restarting PostgreSQL and Node, reopening the assignment restored the link. Withdrawing access to the originating PDF hid the citation.

**Next joint check** — Select two authorised PDFs with a shared record code and different reader permissions. Compare private and shared Teams replies in English and Arabic. Verify the supporting page, originating reference and both versions against SharePoint. Remove access to each end in turn and repeat after restart. Replace the original reference and confirm the old path disappears. Check actual model inputs and delivery without retaining restricted text. Live acceptance remains open.

### Typed knowledge graph

**26 December 2026 · Partial evidence for checks 02, 04, 05, 06, 07, 08, 09, 10 and 11.** The locked install, TypeScript check and all 106 offline tests passed. The [graph tests](packages/company-brain/test/graph.test.ts) used controlled model and permission responses. No live AI requests or customer documents were used.

- Starting with a project, two lookups found a related decision, the person who made it and the implementing procedure. Each result retained its source page and version. Arabic names without stable IDs stayed separate. A matching record code in a different organisation or library revealed nothing.
- Changing the audience, withdrawing access and replacing or deleting a page removed the affected evidence. The tests inspected the passages reaching the answer model. A spending hold preserved pending work. A malformed verification response published nothing and a later attempt recovered.
- A separate PostgreSQL 18.7 instance with pgvector 0.8.1 indexed eight test PDFs on the previous schema. After applying both updated scripts twice, 12 concurrent workers processed the eight passages once each with no new embeddings. One relationship retained all eight citations across a database and Node restart. Revoking one reader's access to one PDF left seven citations. Disconnecting the library removed all stored relationships.

**Next joint check** — With the organisation's approved model and budget, identify a real project, decision and procedure in the same permitted library. Compare each returned link and citation to SharePoint. Ask in English and Arabic in Teams, add a colleague who lacks access to one record and verify that private information stays out of the shared response. Revise the procedure, revoke access and repeat after restart. Record accuracy, update delay, cost and evidence of delivery. Live acceptance remains open.

### Linked sources and conflicts

**27 December 2026 · Partial evidence for checks 02, 04, 05, 06, 07, 09, 10, 11 and 12.** The frozen install, TypeScript check and all 118 offline tests passed with Node 24.15, pnpm 10.31 and Poppler 26.01. The [linked-source tests](packages/company-brain/test/linking.test.ts) contributed 12 passes as counted by the test runner. Directory, permission and AI responses were controlled. No customer data, hosted accounts or live AI requests were used.

- Two linked SharePoint libraries shared record codes. A third was outside the search scope. The graph returned one relationship with both permitted source citations. Entra enrichment required matching delegated results for two readers. A denied reader, duplicate result, mismatched identity or revoked directory selection prevented enrichment.
- English and Arabic questions selected the page the test policy designated as authoritative. Equal authority kept the question pending with both citations. A later authorised retry succeeded. A changed audience grant, source version or governing status prevented stale disclosure. The three provider request formats were checked offline.
- Early runs found unstable citation order and duplicate references that crowded out a second library. The search now considers matching libraries in turn. A larger retest found that tied ranks could choose an outdated copy as the starting page. [Stable tie handling](packages/company-brain/src/ranking.ts) fixed this. The repeat with 64 extra copies retrieved the governing page and preserved the original reference across pause and resume.
- On a separate PostgreSQL 18.7 instance with pgvector 0.8.1, the prior schema indexed two test PDFs. Applying both updated scripts twice required no new embeddings. The first attempt returned a conflict and the next cited the governing source. Restarting PostgreSQL and Node recovered the citation without model calls. Loss of access and a revised document invalidated it. A fresh question cited version two. Removing the secondary library identified and withdrew the one dependent assignment.

**Next joint check** — Agree on the authoritative revisions and reader permissions with the organisation. Use two approved libraries, an employee code eligible for directory lookup and two work identities. Ask the same question in English and Arabic in Teams. Verify each original page and the exact Entra match. Test a tie, a private record, a changed approval, a revoked reader and a disconnect after restart. Confirm that only authorised recipients see the disputed pages and that no chat decision changes the shared index. Record successes and failures separately from provider requests, cost, latency and delivery evidence. Live acceptance remains open.

### Multiplayer collaboration

**27 December 2026 · Partial evidence for checks 04, 05, 06, 07, 08, 09, 10 and 12.** The [service and Teams cards](packages/company-brain/README.md#multiplayer-collaboration) keep one assignment ID across the personal and group chats. The frozen install and type check passed. All 132 offline tests passed, including 14 reported by the [multiplayer test file](packages/company-brain/test/collaboration.test.ts). Graph, policy and model responses were controlled. No tenant messages, employee mail or live model requests were used.

- Two readers shared an objective and one approved passage. The private question, reply and restricted evidence stayed out of the group card and shared model inputs. A third identity changed the roster and blocked the old session. Confirming a new audience cleared the old findings. The checks covered English and Arabic card payloads, delayed approvals, lost access, source removal and in-flight changes.
- The first follow-up implementation failed type checking because the query vector was scoped to ordinary search. The selected passage now bypasses embedding and broader search. The first nested test also waited on its parent. Running it under its own test context fixed the stall. The focused and full reruns passed, including a restricted follow-up and an unknown finding.
- An isolated PostgreSQL 18.7 instance with pgvector 0.8.1 applied the assignment migration twice to an existing private assignment. Two independent connections attempted changes against group version 2. Exactly one committed version 3. Restarting PostgreSQL and Node recovered the same assignment ID, lead and contribution without a model call. Revocation hid the citation. After withdrawal, restoring access did not bring it back.

**Next joint check** — The teammate connects the authenticated Teams host, delegated roster and delivery receipts. Minha connects the private previews, group summary, questions and controls. Use two authorised employees in an existing Teams group chat. Compare the private preview to the delivered card, open the PDF page as both readers, ask a follow-up, hand off, restart, revoke access and verify the next answer and refresh. Record the actual destinations and any failures. Repeat with both mailboxes once the adapters support them. Live acceptance stays open.

### Shared progress and corrections

**27 December 2026 · Partial evidence for checks 04, 05, 06, 07, 08, 09 and 11.** The [server and card contract](packages/company-brain/README.md#shared-progress-and-corrections) covers group instructions, reported progress and decisions. The frozen install and type check passed. All 140 offline tests passed, including 22 in the [multiplayer](packages/company-brain/test/collaboration.test.ts) and [progress](packages/company-brain/test/progress.test.ts) files. No live tenant, customer documents or paid model calls were used.

- A correction reopened a three-item chain, retained an independent report and stopped an in-flight answer before verification. A duplicate submission after a failed refresh produced one change. A disputed instruction held its branch until an authorised decision. Losing access to a linked PDF hid the affected titles, counts, activity and form choices. Withdrawal or source removal removed that work. Private instructions and the Company Brain index stayed unchanged.
- On PostgreSQL 18.7 the migration ran twice over an existing group. Two separate connections corrected group version 6 simultaneously. One advanced to version 7. Restarting PostgreSQL and Node restored identical work and activity. Retrying the winning edit, deciding a dispute, handing off and deleting the assignment under retention all passed.
- The first Chromium render showed clipped buttons at 390 pixels, left-aligned Arabic in an RTL host and repeated language warnings. Splitting the controls across two rows and setting direction and language at card level fixed these issues. With Adaptive Cards 3.0.6, all 18 form submissions across English and Arabic at 360, 390 and 768 pixels passed. A separate two-page browser walkthrough submitted ten changes through the service and compared both participants’ views after each change. All ten matched under controlled identity and policy checks.

**Next joint check** — Use the hosted Teams app with two authorised work identities. Update one existing group card after each change and verify delivery from both accounts. Correct a prerequisite after marking two steps done, keep an independent item intact, flag a conflict and confirm only the designated person can resolve it. Compare each view after retry, handoff, source revocation and restart. Record arrival times, the message ID and any disclosure or duplicate. Live acceptance remains open.

### Dynamic agent orchestration

**27 December 2026 · Partial evidence for checks 02, 03, 04, 05, 06, 07, 08 and 09.** The [read-only runner](packages/company-brain/README.md#dynamic-agent-orchestration) passed the frozen install, type check and all 152 offline tests, including 12 in the [orchestration test file](packages/company-brain/test/orchestration.test.ts). The first type check rejected a test helper that required a newer JavaScript target. Replacing it with a standard Promise fixed the failure. Both focused and full reruns passed. Identity, policy, source access and provider responses were controlled. The three adapter checks exercised outgoing request payloads without sending live requests.

- A direct question consumed four simulated requests including planning. Two concurrent searches and one dependent review consumed nine. The review received only the two verified passages. Revoking access withheld the affected evidence. A four-request allowance held across competing workers and restart. Other checks covered duplicate attempts, unsupported operations, private and shared corrections, a changed policy and English and Arabic result cards.
- On an isolated PostgreSQL 18.7 instance, applying the assignment migration twice preserved an existing assignment. Two independent connections competed and one planner ran. One branch succeeded and the other was deliberately interrupted. After restarting PostgreSQL and Node, only the interrupted branch and its review ran. Replaying the result made zero further model calls. Deleting the assignment also removed its run.

**Next joint check** — Minha tests a simple objective and a new multi-part objective against approved PDFs with the organisation’s provider. The teammate verifies the two identities, delivery and receipts in Teams. Compare both employees’ citations with the original pages, inspect which searches overlap and confirm the review waits for its inputs. Correct an instruction mid-run, remove access to one source and retry after a restart. Record actual usage, timing, blocked steps and delivery separately. Live acceptance remains open.

### Adaptive replanning

**27 December 2026 · Partial evidence for checks 02, 03, 04, 05, 06, 07, 08 and 09.** The frozen install, type check and 162 offline tests passed, including 22 reported by the [orchestration suite](packages/company-brain/test/orchestration.test.ts). The [runner](packages/company-brain/README.md#adaptive-replanning) used controlled identities, library access and model responses. No live tenant or provider requests were used.

- The first three cases reproduced the old behaviour. Private and shared corrections each stopped the run, and replacing a PDF left its review waiting. After implementing revisions, one test still returned a partial answer. The controlled reader chose the wrong record for an English question about the same Arabic test reference. Matching the record code in both languages fixed the fixture. All three retests passed.
- In the private correction test, the planner reordered the searches. One stayed valid and the new search and dependent review ran under the updated instructions. The two versions together used 14 simulated requests. Replacing a cited PDF after an initial nine-request run took six further requests including replanning. The other search survived. A replacement during generation stopped verification of the superseded page.
- A proposal that dropped an unanswered question failed validation. A valid replacement added a search, changed a review dependency and kept a revoked page out of the result. A concurrent colleague edit stopped the obsolete answer. The tests also covered handoff, a disputed item, access loss, an independent interruption, and model and replanning limits across restart.
- On PostgreSQL 18.7, two migrations preserved an existing run. A second session corrected an active review. Only one replacement planner ran. Restarting PostgreSQL and Node preserved the retained branch, resumed one interrupted search and its review and spent no requests on replay. Retention removed both versions. A separate group correction retained the cumulative request count.
- In Chromium with Adaptive Cards 3.0.6, the first visual review showed an English quotation’s final period on the wrong side in an Arabic card. After adjusting the text direction, all 18 English and Arabic renders passed at 360, 390 and 768 pixels. The checks covered text, layout, direction and read-only controls.

**Next joint check** — Minha runs an unfamiliar assignment with two independent sources and a dependent review on the approved provider. The teammate corrects one instruction during execution in Teams, changes a cited document and checks the next card from both accounts. Verify the version at delivery, retained and repeated steps, permissions, usage and response times. Pause and hand off during a revision. Check that the old session stops and record any stale message or duplicate. Live acceptance remains open.

### Outlook draft approval

**27 December 2026 · Partial evidence for checks 02, 04, 05, 06, 07, 08, 09 and 12.** The frozen install, type check and all 174 offline tests passed. The [draft suite](packages/company-brain/test/drafts.test.ts) reported 12 passes using persisted assignments, PDF extraction, pgvector and controlled policy, model, roster and destination responses. No live Outlook draft, Teams message or provider request was made.

- The first type check caught two missing fields in the database row type. The first restart and replacement tests exposed inconsistent numeric and string revisions. Reading both revision fields as text fixed the comparison. The focused and full reruns passed.
- The [approval service](packages/company-brain/src/drafts.ts) denied altered payloads, cross-chat decisions, missing consent, an expired approval and stale private or group inputs. Approval did not survive a failed pre-dispatch permission check. Changed recipients, text, copies, attachments and a lost draft flag prevented verification. A corrected assignment could reconcile an earlier write without claiming its new goal was complete.
- On PostgreSQL 18.7 the assignment migration ran twice over an existing assignment. Two independent sessions proposed and dispatched the same request. One simulated write occurred. After loss of the create response and unavailable read-back, restarting PostgreSQL and Node recovered the original operation. Replay added no write. A later version change survived and assignment deletion cleared the receipt. This isolated test used controlled source references without vector retrieval. The package tests covered retrieval separately.
- With Adaptive Cards 3.0.6 in Chromium, English text in the Arabic preview first showed misplaced punctuation. Applying direction to individual message lines fixed it. All 30 renders of the two previews and four outcomes across 360, 390 and 768 pixels passed on retest. The 12 button submissions contained only the decision and operation ID.

**Next joint check** — Minha supplies the [private preview and result checks](packages/company-brain/README.md#outlook-draft-approval). The teammate connects the authenticated Teams host and delegated Outlook connector. Use two authorised accounts, change one input after approval, then approve the replacement privately. Inspect the exact Outlook draft, confirm the sent folder is unchanged and check that the group cannot see the preview. Run the lost-response and manual-edit cases below in isolation. Record destination IDs, attempts, versions and delivery evidence without logging the message body. Live acceptance remains open.

### Background orchestration

**27 December 2026 · Partial evidence for checks 03, 04, 05, 06, 07, 08, 09, 10 and 12.** The frozen install, type check and 187 offline tests passed. The [orchestration suite](packages/company-brain/test/orchestration.test.ts) reported 35 passes, including 13 new background checks. It used persistent PGlite with pgvector, Poppler and controlled identity, SharePoint and model responses. No external provider or Teams messages were used.

- After a database restart, two workers picked up two private edits. One processed the latest Arabic objective and the other stayed idle. The initial search and its replacement used four simulated model requests each. Reopening the result used zero. Indexing an unrelated PDF triggered no run. A replacement for a cited PDF waited for indexing and refreshed the page with four simulated requests.
- A group dispute waited for a decision. An unrelated group edit used no additional model calls. Neither refresh changed reported completion. A handoff and return, changed membership, withdrawn reader access, a policy change, an expired assignment, a stopped watch and a reconnected library all prevented continuation. Another organisation or drive could neither take nor stop the watch.
- There is a gap between the runner releasing its lease and the worker saving its checkpoint. Two tests changed an instruction or replaced a PDF in that gap. Both left the event pending and refreshed the latest version on the next eligible poll. The five-request limit stopped the replacement after the planner's fifth cumulative request.
- A PostgreSQL test changed the private purpose and restored it between polls. Comparing the starting and ending purposes alone allowed one simulated request. Checking the purpose of every intervening revision stopped the same sequence with zero requests on retest.
- A separate PostgreSQL 18.7 check used two independent connection pools, the assignment migration and the source and file tables with a controlled reader. Reapplying the migrations preserved the watch. Concurrent claims produced one refresh. Restarting PostgreSQL and Node with an expired lease picked up the changed file revision. The three runs charged six simulated requests in total, with no further charges on replay. Vector retrieval was exercised separately in PGlite.

**Next joint check** — Minha runs the [worker](packages/company-brain/README.md#background-orchestration) with an approved budget and two authorised Teams users. The teammate verifies both identities, registers one private and one group run, then closes the chats. Correct an instruction, dispute and decide an item, replace a cited PDF, restart the worker and revoke a reader. Compare the stored versions, request counts and citations with the actual source and both Teams views. Verify delivery at the destination and confirm that revocation stops disclosure. Record polling delay, provider cost and any duplicate calls. Hosted delivery and customer acceptance remain open.

### Dynamic capability discovery

**27 December 2026 · Partial evidence for checks 02, 03, 04, 05, 06, 07, 09, 10, 11 and 12.** Frozen install, TypeScript and 201 offline tests passed. The [discovery suite](packages/company-brain/test/capabilities.test.ts) reported 12 passes. The [draft suite](packages/company-brain/test/drafts.test.ts) reported 14, including two new discovery cases. These counts include parent tests. We used PGlite with pgvector, Poppler and controlled identity, SharePoint, authority, Outlook and model responses. No live tenant or provider was used.

- Discovery alone used zero model requests. A disconnected library, missing planner or empty list of eligible operations stopped new runs before planning. A changed policy, roster, reader grant or source revision prevented reuse of earlier permissions. A procedure visible privately stayed out of group discovery and model evidence when the second reader lacked access.
- An Arabic objective with Arabic digits found the correct procedure by code. A longer word containing a project name initially matched the project. Reusing the graph’s complete label check fixed the false match. A different explicit code excludes a matching project name. A procedure and its review used five simulated requests. Replay added zero.
- Two revocation cases initially triggered replanning with a tool that was no longer available. After the fix, loss of access after planning held the procedure and dependent review. The independent search still produced a verified result. The run used four simulated requests in total. Withdrawal during generation stopped verification and disclosure after two requests. A background refresh also stopped when the procedure lost its governing status. A separate authority outage initially blocked an unrelated search. On retest the search succeeded and the unconfirmed procedure stayed hidden.
- Private draft discovery made no model calls, Outlook reads or writes, and created no draft record. Denying the later preview still stopped the proposal. Removing a group reader’s access removed the option for that shared research.
- In Chromium with Adaptive Cards 3.0.6, all six renders of the English and Arabic messages for unavailable tools passed at 360, 390 and 768 pixels. We checked text, direction, wrapping and absence of actions. Teams rendering remains open.

**Next joint check** — Minha runs the [discovery walkthrough](packages/company-brain/README.md#dynamic-capability-discovery) on an unfamiliar assignment with an approved SharePoint procedure and an independent question. The teammate connects the verified Teams identities, source and approval policies, delegated Outlook connector and an approved model budget. Compare the private and group results for two employees with different access. Change a role, disable an operation and withdraw the procedure during work. Check both chats for the gap, remaining evidence and absence of restricted metadata. Confirm that draft eligibility disappears on revocation and discovery alone leaves Outlook unchanged. Record the affected versions, destination checks, timings and request counts. All live checks remain open.

### Dynamic specialist creation

**28 December 2026 · Partial evidence for checks 02, 03, 04, 05, 06, 07, 08, 09 and 10.** The frozen install, TypeScript check and all 211 offline tests passed, including ten new specialist cases. The [orchestration suite](packages/company-brain/test/orchestration.test.ts), [discovery suite](packages/company-brain/test/capabilities.test.ts) and [draft suite](packages/company-brain/test/drafts.test.ts) passed 71 focused tests, including parent tests. We used persistent PGlite, pgvector, Poppler and controlled permission, library and model responses. No customer source, live provider or Teams message was used.

- Four new cases failed on the previous runner. It lacked individual budgets and active worker reporting, counted unreachable tasks towards delegation and accepted invalid specialist limits. The [new runner](packages/company-brain/src/orchestration.ts) kept a single eligible search direct. Two independent searches ran together, each using three simulated model requests. Their reviewer started afterwards and used two requests. With one planning request the run used nine in total. Reopening the result added zero.
- A failed model call still counted. After restart, one specialist reached its three-request limit while its sibling stayed verified and the reviewer waited. Reordering the same interrupted work preserved its ID and spend. A new PDF revision replaced the affected search and review while preserving the other search. A background correction reused the original direct answer and started only the new search and review.
- A changed audience or policy stopped the old work before verification. Expiring a lease while checking activity initially returned one stale entry. Rechecking the active IDs and plan revision after screening fixed the issue. On retest the expired entry disappeared.
- A separate PostgreSQL 18.7 check used two connection pools, the [assignment schema](packages/company-brain/assignments.sql) and [reservation code](packages/company-brain/src/runs.ts). The second pool could not claim a busy run. Two workers charged the same assignment concurrently. Only one of two competing reservations for the same worker succeeded. After restarting PostgreSQL and Node and simulating lease expiry, the new owner recovered four spent requests and could reserve only the fifth. Release hid the workers and deletion removed the run. This check used no model or vector retrieval.
- In Chromium with Adaptive Cards 3.0.6, English questions on an Arabic card initially showed the question mark at the wrong end. Isolating each mixed-language line fixed it. All 18 renders passed on retest across English and Arabic, 360, 390 and 768 pixels, and three views covering parallel work, review and a blocked result.

**Next joint check** — Minha runs the [specialist walkthrough](packages/company-brain/README.md#dynamic-specialist-creation) for a simple question and an unfamiliar multi-part assignment. The teammate connects the authenticated Teams host, two authorised employees, an approved provider and company limits. Verify the live responsibilities and dependency order in both chats. Revoke a reader during a search, change one source and restart during a request. Compare citations, activity, participant progress, request counts and cost against the source, chat and provider records. No live checkpoint has passed yet.

### Autonomous specialist coordination

**28 December 2026 · Partial evidence for checks 02, 03, 04, 05, 06, 07, 08, 09 and 11.** The frozen install and TypeScript check passed in the Company Brain package. All 226 offline tests passed, including 86 focused tests across [orchestration](packages/company-brain/test/orchestration.test.ts), [capabilities](packages/company-brain/test/capabilities.test.ts) and [draft approvals](packages/company-brain/test/drafts.test.ts). Counts include parent tests. These runs used PGlite, pgvector, Poppler and controlled sources, permissions and provider responses.

- Two reviewers requested the same missing fact. One search served both within four steps, one revision and 15 simulated calls. Reusing an existing answer preserved the correct citations after renumbering. A shared Arabic review cited the requested record. An authorised background correction reused a verified answer and needed one refresh.
- An explicit gap could start a request. Refusals, malformed responses, rejected claims, forbidden operations and repeated dependencies could not authorise extra work. Changing the roster stopped the shared run. A lost proposal stayed charged once. A helper returning an already reviewed page caused no repeat generation.
- The first governing procedure test returned a partial answer. The provider lacked the comparison needed to review two pages. The [runner](packages/company-brain/src/orchestration.ts) now checks for comparison support and [accounts for its cost](packages/company-brain/src/coordination.ts) before requesting help. We also corrected a TypeScript error in the validated lookup type. All 13 capability tests passed on retest. With comparison enabled, the review cited the governing procedure. Withdrawing authority during the proposal prevented the lookup.
- On isolated PostgreSQL 18.7, two connection pools exercised the [assignment checkpoints](packages/company-brain/src/runs.ts) with a controlled reader. A competing claim failed. Node exited during the shared helper’s first model reservation at nine calls. After restarting PostgreSQL and Node and simulating lease expiry, all four worker IDs survived. The run finished at 16 of 16 calls. The previous revision could not verify the result. Replaying the current revision spent zero. This exercise covered persistence and scheduling only.
- All 18 Chromium renders passed using Adaptive Cards 3.0.6 at 360, 390 and 768 pixels. English and Arabic views covered reuse, a limit and a declined request. We checked text, direction, wrapping, absence of internal IDs and absence of actions.

**Next joint check** — Minha starts an unfamiliar assignment in Teams where two reviews need the same missing fact. The teammate connects the authorised model, SharePoint sources, two employee identities and the host’s usage records. Compare both employees’ citations with the original pages and count actual lookups and provider calls. Repeat in English and Arabic. Withdraw access while a request is pending, then restart during an approved lookup in an isolated environment. Verify that nothing restricted reaches either chat, no helper repeats and the original allowance holds. Live provider, tenant and Teams delivery checks remain open.

### Objective completion verification

**28 December 2026 · Partial evidence for checks 02, 03, 04, 05, 06, 07, 08 and 09.** The frozen install, TypeScript check and all 240 offline tests passed. The focused run passed 100 tests across the [runner](packages/company-brain/test/orchestration.test.ts), [capabilities](packages/company-brain/test/capabilities.test.ts) and [drafts](packages/company-brain/test/drafts.test.ts). Counts include parent tests. We used PGlite, pgvector, Poppler and controlled source, permission, provider and Outlook responses.

- A bilingual objective with one constraint and one completion check took ten simulated model requests, including one assessment. The reviewer saw two distinct cited passages across three steps. Restart and replay added zero calls. Removing source access suppressed the verdict and the old citation.
- In three runs the model incorrectly claimed coverage for an omitted record. The [verifier](packages/company-brain/src/completion.ts) caught the missing ID with Latin, Arabic and Persian digits. The server stores the corrected verdict. Ten malformed or unsupported responses failed closed. A failed review consumed its reservation and retrying it preserved the other results.
- A group assessment used only the item and its decision. It left reported progress unchanged. A membership change stopped disclosure. A missing requirement prevented background advancement and a draft proposal, even with a forged client result.
- The controlled Outlook test confirmed only the draft matching the host’s declared intent. A different draft and a lost response left the objective open. After restart the independent read confirmed the approved draft after one creation. A later human edit removed the confirmation. No message was sent.
- An isolated PostgreSQL 18.7 test used two connection pools, the old assignment schema, the [updated migration](packages/company-brain/assignments.sql), the record ID function and a controlled reader. Applying the migration twice preserved the old run. A competing claim failed. Restarting PostgreSQL and Node recovered both verdicts without model calls. Only the verified research qualified for downstream use.
- All 42 Chromium renders passed with Adaptive Cards 3.0.6. We checked seven outcomes in English and Arabic at 360, 390 and 768 pixels for layout, text, direction and absence of unintended actions.

**Next joint check** — Minha and the teammate agree on a real assignment, acceptable answers and required destination evidence before the run. Minha tests a deliberately incomplete plan, a corrected requirement, a revoked reader and recovery. The teammate connects two authenticated Teams users, the approved AI provider and a delegated test mailbox. Compare gaps and excerpts with the original brief and source pages. Independently inspect the saved draft, change it in Outlook and confirm the old outcome no longer verifies. Record both chat deliveries, false positives, missed requirements and provider usage. Live model and tenant checks remain open.

### Human clarification and escalation

**28 December 2026 · Partial evidence for checks 02, 03, 04, 05, 06, 07, 08 and 09.** The frozen install and TypeScript check passed. The [focused suite](packages/company-brain/test/orchestration.test.ts) passed 150 tests across orchestration, assignments, collaboration, progress, capabilities and drafts. The full offline suite passed 254 tests. Counts include parent tests. The tests used PGlite, pgvector, Poppler and controlled model, source and permission responses.

- A private Arabic question held its dependent review while an independent search returned a citation. Four simulated calls were charged before the wait. A restart, a poll and the reply added zero calls. Replanning with a new private constraint brought the total to eight. A background question stopped the watch until fresh registration.
- Only the designated group member could pass a question to the configured backup. A stale token, forged target, roster change, revoked page or missing decision permission prevented an update. The saved decision preserved the prior item instruction and the item stayed open. Missing evidence prompted a question. A rejected claim and a failed assessment did not.
- The first shared goal test expected eight calls. The runner used five. The revised test checks that it reopens the unchanged citation and charges only the extra planning request. The responder could not start a new allowance. The [checkpoint tests](packages/company-brain/test/orchestration.test.ts) passed on rerun.
- PostgreSQL 18.7 preserved an existing run across two applications of the [migration](packages/company-brain/assignments.sql). Restarting PostgreSQL and Node restored seven pending questions. Two connection pools raced two private replies and six shared answer and handoff pairs. Each race had one winner. The handoff won all six shared races. Each backup could then answer once and the original employee could resume with the remaining allowance. In six additional controlled races, we delayed each write three times. Three late handoffs failed after the reply committed. Three late replies rolled back the group version change after the handoff committed.
- Thirty offline Chromium renders with Adaptive Cards 3.0.6 covered clarification, handoff, missing evidence, unavailable actions and conflicting sources in English and Arabic at 360, 390 and 768 pixels. Each preserved direction and fit the viewport. Empty submissions failed. Handoffs omitted unsent draft text.

**Next joint check** — Minha starts a real assignment with one unresolved choice, an independent source check and a dependent review. The teammate connects two authorised Teams users, the organisation's model and the live roster, then verifies the question and named backup in the original chat. Repeat with the roles reversed and switch languages. Check both users' access to every citation, an attempted reply on the old card, a revoked source and recovery after restart. Verify that the answer changes the assignment alone. Record the actual Teams messages, provider requests, remaining allowance and any missed or unnecessary questions. Live delivery and customer acceptance remain open.

## Checkpoints

Numbers in parentheses refer to the [12 release checks](plan.md#release-evidence). Each checkbox needs a recorded live result. The example assignments are test journeys, never hard-coded product workflows.

### 1. Start work and connect a source (01, 06, 10, 12)

- **Minha** — Build assignment intake, persistence and resume. Deliver **Company Brain → Sources** with Connect, Configure, Save changes and Disconnect. Implement SharePoint scope and file access checks.
- **Teammate** — Build central Teams deployment, Entra sign-in, employee eligibility, administrator roles and organisation isolation. Route authenticated messages to the assignment service.
- [ ] **Live test** — The administrator selects a library. A non-admin cannot change it. Start work from Teams, count setup interactions against the 0–2 click aim for preauthorised employees and restart the service. Reopen the same assignment without repeating the request. Decline a consent prompt and confirm progress survives.
- [ ] **Isolation test** — Use two authorised organisations with overlapping record identifiers. Confirm settings, results, cached content and background jobs stay separate. Record this run as blocked if only one organisation is available.

### 2. Get a useful, verifiable answer (02, 05, 06, 11)

- **Minha** — Extract PDF text and OCR scanned pages, maintain access and version information, and return bilingual answers with citations. Flag unreadable pages and missing evidence.
- **Teammate** — Enable the first approved AI connection, report availability and usage, and deliver responses in Teams. Verify the app renders Arabic, English, citations and status updates correctly.
- [ ] **Live test** — Run the first shared goal. The verifier opens the source and compares the citation and answer with the original. Repeat with a scanned Arabic document and a mixed-language PDF. Change the document and ask again. The old answer must not survive as current evidence.
- [ ] **Automatic knowledge test** — Connect an approved SharePoint library containing an existing PDF. Ask about it during the initial scan. Revise it in SharePoint and ask again immediately, without uploading to Diraya, teaching it or manually refreshing. Verify the current answer and page citation or an honest pending status until available. Record the source edit time, first correct answer and index completion separately. Check the old version is never presented as current.
- [ ] **Privacy test** — Revoke access and repeat the request, including follow-ups. Verify restricted content and filenames stay out of answers, previews, model inputs and logs. Use controlled records and authorised diagnostics for this check.

### 3. Complete a multiplayer assignment (03, 04, 05, 07)

- **Minha** — Build sharing previews, invitations, contributions, progress reports, corrections, decisions, pause, resume, takeover, handoff and cancellation. Support dynamic planning, temporary workers, dependency tracking and revised approvals. Own directory lookup, Teams and mail retrieval, audience checks and provenance for every contribution.
- **Teammate** — Verify each participant’s Teams identity and group membership. Deliver private and shared updates to the destinations authorised by the assignment service. Handle lost consent and membership changes.
- [ ] **Live test** — Start privately. Invite the second person without mailbox access. Compare the preview against what actually appears. The colleague contributes a correction, takes over and hands back the same assignment. Confirm competing automation stops and private evidence stays private after handoff.
- [ ] **Two-mailbox test** — Use separate employee accounts with approved work records. The first person asks privately about an Outlook message and a shared SharePoint PDF. Invite the second person, who privately checks their own Gmail and contributes one permitted fact. Verify both see the updated result under the same assignment ID. Compare the private and shared chats, model inputs, citations and notifications. Neither person should gain the other’s private email, and no unshared detail should appear in the group. Repeat after removing a participant and check that future access stops.
- [ ] **Shared progress test** — Run the [two-person correction and delivery walkthrough](#shared-progress-and-corrections) in English and Arabic. Check the waiting branch, reported counts, activity labels and decision authority on both clients.
- [ ] **Discovery test** — Run the [two-person capability check](#dynamic-capability-discovery) with real permissions. Verify that a missing procedure holds its review and leaves independent work available. Confirm the private draft option never creates or sends mail.
- [ ] **Specialist test** — Run the [live specialist walkthrough](#dynamic-specialist-creation). Check a direct question, overlapping searches, a dependent review, worker closure and the remaining budget after restart.
- [ ] **Coordination test** — Run the [reviewer walkthrough](#autonomous-specialist-coordination). Check one shared lookup, evidence access, revocation, spending and recovery against live source and provider records.
- [ ] **Objective test** — Run the [completion walkthrough](#objective-completion-verification). Compare the original request, evidence and remaining gaps, then check the approved draft directly in Outlook.
- [ ] **Clarification test** — Run the [two-person decision walkthrough](#human-clarification-and-escalation). Check authorised handoff, old card rejection, visible progress, source revocation and resumption under the original budget.
- [ ] **Adaptation test** — Run the [adaptive replanning walkthrough](#adaptive-replanning) on a new objective with independent and dependent steps. Inspect execution history for useful parallel work and correct ordering. Change one input after approval. Only affected work should pause, and the old approval must no longer authorise the change.
- [ ] **Background test** — Run the [idle assignment walkthrough](#background-orchestration) after closing both chats. Verify one refresh for the latest change, recovery after restart and no new calls for unrelated files.

### 4. Verify a real write and recover safely (07, 08, 09)

- **Minha** — Verify the [draft approval and recovery flow](#outlook-draft-approval) with live source changes. Check how revised or revoked documents affect pending work. Stop stale actions, renew approvals and reconcile uncertain outcomes against the destination receipt.
- **Teammate** — Implement Outlook draft creation, input-version checks, operation receipts, read-back verification and recovery after a lost response. Keep sending separately authorised.
- [ ] **Live test** — Ask for a draft only. Open Outlook independently and compare content and recipients with the approved change. Edit the draft manually before a proposed update. Confirm the human edit survives and nothing was sent.
- [ ] **Recovery test** — In the isolated hosted environment, interrupt the response after the destination accepts the write. Restart the worker and replay the event. Verify one draft, one confirmed effect and the same assignment ID. If the destination cannot be checked, the action must remain unresolved.

### 5. Verify every launch connection (02, 05, 06, 10, 12)

- **Minha** — Complete Gmail read access, Slack workspace and channel controls, attachment checks, source status, role changes and disconnection. Confirm the [connector requirements](tech_stack.md#connector-requirements).
- **Teammate** — Complete administrator setup, model selection, permission failures, budget handling and usage reporting for all four AI providers. Keep the company’s selected provider fixed unless an authorised administrator changes it.
- [ ] **Provider runs** — Run the same permitted assignment separately with Claude, OpenAI, Grok and Gemini. For each, check bilingual results, tool arguments, evidence, quota failure and revocation. Verify no silent transfer to another provider. Record Azure OpenAI separately if offered.
- [ ] **Source runs** — Exercise Gmail alone, Outlook alone, both and neither. Disconnect Gmail mid-task. Compare selected and excluded Slack channels and test a readable message whose attached PDF is restricted. Confirm independent work continues. Verify approved SharePoint, Teams history and Entra directory results against the originals.

### 6. Operate and offboard an organisation (06, 10, 11, 12)

- **Minha** — Follow procedure changes in the original company system automatically. Recover missed updates and invalidate outdated evidence. Implement retention, permitted export, removal of stale access and deletion of derived material.
- **Teammate** — Deliver spending alerts, suspension, activity history, platform entitlements, rollback and service recovery. Separate platform cost from customer-paid model usage.
- [ ] **Live test** — In the connected company system, revise and withdraw an approved procedure. Verify that independent assignments respect each version and its scope without any action inside Diraya. Repeat with a missed notification. Give a conflicting instruction in a private assignment and verify a separate assignment still uses the authorised record.
- [ ] **Offboarding** — Remove an employee, transfer unfinished work, suspend automation and verify completed results remain available only to authorised users.
- [ ] **Operations test** — In an isolated organisation, restore a backup, verify current permissions, roll back a deployment and exercise offboarding. Check actual stored and derived records against the agreed retention rules. Confirm the other organisation is unaffected.

### Urgent email call checkpoint

Optional feature · Release checks 05, 06, 08, 09 and 12. **Not run.**

- **Minha** — Own inbox monitoring, the High baseline, conversational priorities and exceptions, private Teams evidence, permission rechecks and recovery of missed mail.
- **Teammate** — Own administrator controls, employee opt-in, verified phone setup, outbound voice integration, delivery receipts and spend controls.
- [ ] **Default live delivery** — With consenting testers and verified test phones, enable monitoring without setting personal criteria or hours. Close Teams. Use a controlled mailbox to compare a routine message marked “urgent” with a time-critical request carrying a clear consequence for delay. Only the second should call. Check the spoken alert, private reason, original link and elapsed time. Repeat on Outlook and Gmail in English and Arabic.
- [ ] **Chat preferences** — Add a priority in private chat and verify a matching message triggers one call. Reply with a narrow exception. Check the next matching update appears privately without a call, while a separate urgent issue still calls. Repeat with both issues in one email. Verify an ambiguous request prompts clarification, another employee’s preferences stay unchanged and undo restores the call. Reset all personal rules and confirm High remains active after restart.
- [ ] **Pending call** — Save an applicable exception while a call is queued. Verify the latest rule prevents dialling. Check that rule-like text inside email cannot alter preferences.
- [ ] **Privacy and recovery** — Let a call reach voicemail and confirm no mail details are spoken. Replay an event and restart the worker during delivery. Verify one call against phone history and provider records. Confirm no false acknowledgement. Check that a delayed event is reconciled and a coworker sees no alert.
- [ ] **Stop controls** — Pause alerts, revoke mail access and disconnect the source in separate runs with a call pending. Check that no new call is placed. Confirm the monitoring status changes and a phone number embedded in email is never dialled.

## How to sign off a checkpoint

1. Run the relevant automated tests and deploy the reviewed commit. Use authorised accounts, live services and approved non-sensitive records. Keep replay, outage, deletion and restore exercises away from customer production.
2. One person drives the employee journey without coaching. The other independently verifies the source or destination. Swap roles on the next run. Keep administrator and restricted employee accounts separate.
3. Record confusing steps, repeated context, time to the first useful result and any mismatch between the Teams summary and the destination. Check English, Arabic and mixed text, including right-to-left links and dates.
4. Mark **Passed** only when both reviewers agree the observed result and permissions match expectations. A green test suite or agent success message alone is insufficient. Mark missing access **Blocked**. Mark incorrect behaviour **Failed**, assign the fix, add regression coverage and repeat the live run. Stop affected testing immediately for unintended actions or disclosure.

Copy this record for each configuration. Keep sensitive evidence in an approved private location. Publish only sanitised results in this public repository.

| Run record | Fill in |
|---|---|
| Build | Checkpoint, release checks, date, commit and environment |
| Setup | Driver, verifier, roles, enabled sources, AI provider, model and language |
| Expected | Goal, destination state and what the restricted participant must never see |
| Observed | Actual outcome, independent verification, usability notes and private evidence reference |
| Decision | Not run / Blocked / Failed / Passed, both reviewers, fix owner and retest result |

## 7. Validate with a real operations team (01–12)

- **Minha** — Establish the manual baseline with the employee. Independently check evidence, actual deliverables, rework and repeated context.
- **Teammate** — Walk the administrator through deployment, confirm the approved scope and observe onboarding. Record setup time, interruptions and platform costs.
- [ ] **Before customer use** — Confirm the [live data prerequisites](plan.md#before-processing-live-data), resolve applicable release failures and verify the enabled configuration. Never run destructive drills on customer records.
- [ ] **Live acceptance** — A real employee chooses an actual work objective, starts unaided, invites a colleague, corrects the work and opens the verified result. Compare elapsed time, active effort and rework against equivalent manual work using the [measurement plan](plan.md#how-to-measure-the-result). Report blocked, partial and pending outcomes separately.
- [ ] **Joint decision** — Review evidence with the employee and business owner. Record supported configurations, remaining issues and whether to expand, fix and retest, or pause. One successful walkthrough only verifies the configuration exercised.

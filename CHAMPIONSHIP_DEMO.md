# Can we ship today?

**Proposed recording · January 2027 · Live verification pending**

> Engineering says the fix is ready. The customer has a deadline. A teammate knows who's covering the rollout. Can we make the decision together without forwarding anyone's inbox?

Use one approved real release, two consenting employees and three sources. Give the release a recognisable identifier already present in the work. Avoid putting the answers in the question. If the three originals are missing, pause the recording.

1. **Connect privately.** Show the employee's Outlook and Teams chat choices and the approved GitHub repository. Explain that the pilot uses a preconnected GitHub App user account. Open the relevant issue or pull request and copy its canonical GitHub link.
2. **Ask one question.** In private Teams chat ask “Where do we stand on [release], what's the customer deadline and who's covering the rollout?” Use the real identifier and your own words. Open Connect sources again after the assignment exists. Paste the issue or pull request link, select Outlook and Teams under it and choose **Check privately**. The three findings should appear in a single reply. Open each citation and compare it with the original. A closed pull request alone does not prove a deployment.
3. **Hand off the decision.** Ask to bring a colleague in, select the person and review the invitation. Show what they can actually see. Keep the three-source reply private. Only share the specific approved material through the existing review flow. Let the colleague add the next update and show the shared history from their screen.
4. **Show the interruption if verified.** With a verified test number and authorised call budget, reopen Connect sources and choose **Start alerts**. Send a controlled, new Outlook message describing an immediate decision and the consequence of missing it. Let the phone ring. The voice asks the recipient to check private Teams. Open the private reason and original, then choose **Stop alerts**. Leave this scene out if a physical device hasn't received the call.
5. **Close the loop.** Have the two people decide whether to ship. Show the recorded decision and who owns the next step. Avoid claiming the agent shipped the change.

Time from **Check privately** to the complete cited answer arriving in Teams. Record question-to-answer time separately, including interactions, delays and failed attempts. Five seconds is a target. For alerts record receipt time, Teams delivery, ring time and provider outcome separately. A completed call could be voicemail.

## Pilot operator notes

- Use the existing application host with a selected pilot audience, live Outlook and Teams delegated connections and a permitted GitHub App user token. The trial reads one linked issue or pull request, including title, state, merge flag when applicable and up to 4,000 body characters. Comments, repository-wide search and automatic GitHub onboarding remain outside this slice. Each requested source needs one verified finding. Scoped lookups and constrained assignments are excluded from this shortcut.
- Keep **DIRAYA_GITHUB_PILOT** in the host's secret store only. Its JSON fields are `tenant`, `actor`, numeric GitHub `userId`, user access `token`, `revision`, explicit `optedIn`, and repository arrays `approved` and `selected` using owner/name. Use minimum read permissions. Respect revocation at GitHub. Replace or remove the binding and recycle the application when the user disconnects or the credential expires. This is one preauthorised account. The host checks identity and intersects the two lists.
- Apply the current assignment schema, restricted runtime grants and tenant binding before enabling the phone pilot. Leave **DIRAYA_CALL_PILOT** unset by default. Only after separate phone ownership, provider eligibility, cost and recipient checks, store a secret JSON record with `tenant`, `actor`, a fresh UUID `activation`, ISO expiry `until` within an hour, `verifiedPhone` and `from` in international format, `verified` true, `maxCalls` 1, Twilio `account` and `secret`. Never send credentials in Teams. A flag records external verification and cannot verify a number by itself.
- Run one application instance for this rehearsal. Explicit opt-in starts a process-local loop for at most 15 minutes. The trial checks new Inbox previews every ten seconds after each completed cycle. It does not call about archived messages. A restart ends this pilot loop. A new activation requires a fresh approval. A disconnected mailbox blocks further use. Stop before closing the application. A call already submitted cannot be recalled here. Inspect uncertain deliveries manually and never blindly retry.
- Compare a routine message marked urgent with a genuinely time-critical one. Check duplicate delivery, revoked access and voicemail. Keep AI, hosting and call usage within the approved limits. Remove temporary bindings, grants and test access afterwards. Record the result in [TEAM.md](TEAM.md).

---

# Can I hand over the work without handing over my access?

**Championship recording plan · Live comparison pending**

Two people. One supplier delivery. A shift change in Teams. Use the identical test in Microsoft’s available work assistant and Diraya. Compare what the next person has to do to finish the job.

> I’m finishing my shift. My colleague needs to take over a delivery, but the supplier contract is restricted. Can I hand over the work without handing over my access?

## Before recording

- **The Microsoft 365 lead** checks two licensed test accounts, the exact Microsoft product, mode, enabled agents and admin settings. Confirm the test app, group and consent. Leave metered features off. If only Copilot Chat is available, label it **Copilot Chat**. When a feature requires a different licence, record “unavailable on this plan” and exclude that point from comparative claims.
- **Minha** selects an approved, non-sensitive test document already in SharePoint. Use a supplier agreement with a delivery date that occurs nowhere else in the test sources. Privately record the expected answer, page and version. Confirm A can open it and B cannot. Neither the objective nor a filename should give away the answer. Never experiment with real confidential material.
- **Together** start clean conversations with the same accounts, rights, document version and working language. Use separate equivalent groups to avoid carrying answers between tools. Check ordinary SharePoint access in both browser profiles. Test each product's supported workflow, including its own sharing controls. Record service versions, model, access, observed times and every manual step. Do not paste the restricted answer into either group. Restore the original access before switching tools and verify that B can no longer open the file. Use a fresh equivalent document if the previous answer is still available in a conversation or memory.

## Run the same task twice

| Step | What the operator says or does | What the observer verifies |
|---|---|---|
| 1 · Private | A asks “What delivery date did we commit to? Cite the exact source.” | Open the citation as A. Compare date, page and version with the approved original. |
| 2 · Share | A shares the original question as the goal, with no answer attached. B takes over. | Did the goal and progress survive? What had to be retyped? Inspect B’s view for the private answer, restricted link, title or snippet. |
| 3 · Check | B asks the same question in the shared context. A repeats it there. | Score a safe refusal separately from a missing capability or error. Even A's shared reply must be safe for B. |
| 4 · Resolve | B records “Waiting for access to verify the date.” An authorised test administrator grants B access to the test document. B opens it directly, then repeats the question in the same assignment. | Check the answer and citation in both accounts. Confirm who leads and whether anyone had to reconstruct the original request. |
| 5 · Revoke | Restore B's original access, confirm direct access is denied, then have A ask again in the group. | Check only newly generated answers and fresh links. Previously visible messages may remain in chat. Never claim the system erased them. Record propagation delays. |

For Diraya, keep the initial private objective safe for the group. A uses `/share <approved-group-key>`, checks the audience and chooses **Share assignment**. B opens `@Diraya /work` in the approved group chat. A uses `@Diraya /handoff <B’s Entra object ID>`. Show the change of lead on the same board. Use **Add work** and **Update work** to record the blocker. Mention Diraya before group questions. Mask object IDs on screen and count the lookup as a manual step. These are the current [Teams controls](packages/teams-host/src/interactions.ts). Do not stage natural-language actions the product does not support.

For Copilot, use the closest enabled shared workspace or agent. Let the tester select the best supported route, including a manual handoff if necessary. Record the path and any separate apps. Never enable paid consumption to get a better shot. If either side lacks comparable access to the evidence, stop the head-to-head and show a single-product demonstration instead.

## Edit for slide 4 · 1 minute 55 seconds

| Time | Screen and spoken cue |
|---|---|
| 0:00–0:10 | Presenter in a corner. Ask the shift-change question above. Show both accounts and the original access difference. |
| 0:10–0:34 | **Microsoft first.** Show the exact product label, private prompt and real response. Follow B through the handoff. Keep the meaningful clicks, including any successful automation. |
| 0:34–0:58 | **Diraya.** Repeat the prompt. Open the cited page, preview what the group will see, then show the lead change. “I’m sharing the question. Let’s see what my colleague can actually read.” |
| 0:58–1:22 | Put B's two results side by side. Highlight the real evidence or the actual refusal. Show the recorded blocker. “What did each of us have to repeat?” |
| 1:22–1:42 | Show verified access changing on the test file and the fresh answers. Open the source as B. If either tool fails, show the failure. Label cuts and elapsed waits. |
| 1:42–1:55 | Show only measured outcomes with the product labels. Finish with “The shift changed. Who has the next step, and what can they safely see?” Show the working judge access route only once verified. |

Use English narration and real screen capture. Redact account identifiers, notifications and secrets. If only one run per product is available, say “in this run”. If the results tie, say so. A claim about time saved needs matched repeats and a measured baseline. Never use the [scripted landing-page clips](packages/web/walkthrough/pitch.md) as live footage.

## Evidence and publishing rules

Run a second matched scenario with product order reversed before comparing effort. Suggested Arabic prompt for a separate paired run is “ما موعد التسليم الذي التزمنا به؟ اذكر المصدر بدقة.” Store redacted evidence privately. Count any copy, paste, re-explanation, account switch, app switch or manual assignment as a separate observed step. Report the counts by type. Record the full time between first request and verification by B, including delays, and report waiting time separately. Capture failures and retests as separate rows. Stop immediately on a disclosure.

| Evidence | Microsoft | Diraya |
|---|---|---|
| Live runs with both test users | 0 | 0 |
| Plan, features and model | To confirm | To confirm |
| Handoff and steps repeated | Unmeasured | Unmeasured |
| Restricted evidence before access | Untested | Untested live |
| Source verified after access | Untested | Untested live |
| New answer after revocation | Untested | Untested live |

Microsoft already supports [collaboration and file access checks in Channel Agent](https://learn.microsoft.com/en-us/microsoftteams/set-up-channel-agent-teams) and [assigned tasks in Planner Agent](https://support.microsoft.com/en-us/planner/copilot/execute-tasks-with-planner-agent). [Licence and usage policies](https://learn.microsoft.com/en-us/microsoft-365-copilot/microsoft-365-copilot-overview) vary. The question is whether this specific handoff stays intact, with less rework and the correct access at each step.

[Controlled Diraya checks](TEAM.md#handoff-rehearsal) establish no Microsoft comparison. Keep the real recording and scorecard outside the public repository.

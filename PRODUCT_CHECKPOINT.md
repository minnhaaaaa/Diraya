# Diraya · Employee experience checkpoint

31 December 2026 · Product direction and live acceptance criteria

An employee should be able to ask a question in everyday language, get a clear answer backed by sources they can access, and bring a colleague into the same work without explaining everything again.

## What an employee should experience

1. **IT sets the available sources once.** The admin chooses which company libraries and personal integrations are available. An employee can use an eligible Teams conversation without asking IT to register each chat.
2. **The employee chooses what to connect.** On the first private message, Diraya introduces itself and offers **Connect sources**. Show only options the organisation allows. Personal connections start off. Skipping setup still allows questions about accessible company documents. Confirm successful connections and let employees change or withdraw them later.
3. **Ask in everyday English or Arabic.** An employee can ask “Did the delivery date change?” and follow up with “Who confirmed it?” Diraya should use the conversation and relevant authorised sources, answer plainly in the chat and link to the supporting message or page. If it needs clarification, ask a short question. No special command or board should be needed.
4. **Invite one colleague.** The employee can say “Can you bring my colleague into this conversation?” or choose **Invite a colleague**. Pick an eligible coworker from the organisation directory. Confirm the intended person and preview what they will see. Do not silently choose a larger group. The coworker should join the same assignment with the permitted earlier questions, answers, decisions, corrections and open work in order.
5. **Use each person’s own context.** Once the invited colleague accepts, Diraya can look for relevant information in that person’s connected mail under their own identity and consent. Show a proposed finding privately to its owner before sharing it. Only publish what the source policy permits the group to see. Joining alone never gives another employee access to a mailbox.

**History boundary to verify.** The intended history is the conversation about the work being shared. Preserve as much of it as permissions allow, including earlier exchanges. Exclude unrelated private conversations, withheld excerpts and restricted filenames or links. A new participant should see the permitted thread without restarting the assignment. Recheck access when the audience changes. Already delivered copies cannot be recalled by withdrawing access.

## What has actually been shown

| Capability | Evidence and remaining gap |
|---|---|
| Source selection | Admin selection and returning-employee opt-in and disconnect worked in the pilot. [First-use controls](packages/teams-host/src/personal-settings.ts) have offline coverage. A new employee still needs to try the entire flow without coaching. |
| Private answers | [Test 2](TEAM.md#test-2-retrieval-and-outlook-retest--31-december-2026) got correct answers from a named Teams chat, an existing Outlook email and a SharePoint PDF. All three missed five seconds. The PDF opened at the cited page on retry. Source setup required rephrasing. |
| Other sources | [Meeting timing](TEAM.md#live-calendar-test--31-december-2026) worked on four of six questions. Attendance, meeting chat, personal conversations, channel search, Gmail and Slack still need live acceptance. |
| Multiplayer | Two employees used an existing Teams group for shared work. The [current invitation](packages/company-brain/src/cards.ts) shares the objective. It warns that changing the audience can clear shared work. The [offline invitation and history flow](TEAM.md#direct-invitations-and-shared-work--31-december-2026) adds a picker for one colleague, recent changes and approved evidence. [Shared history](TEAM.md#shared-conversation-history-and-semantic-suggestions--31-december-2026) now pages through recorded questions, original Teams reply links, approved findings and changes. Live acceptance remains open. |
| Mail contributions | [Private contributions](packages/teams-host/src/interactions.ts) have a restricted path for configured groups. Two-person groups have a separate admin opt-in for private Outlook and Gmail reviews. Semantic ranking of recent mail and automatic use of approved excerpts have offline coverage with simulated embeddings. A two-person live check remains open. Reading mail and sending mail are separate. Live sending remains unverified. |

## Next checkpoint with two employees

Use approved test material. Have each employee work without coaching or a list of commands. Record the original questions, final answers, source checks and failures separately from simulated results.

- [ ] IT enables a subset of integrations. A new employee sees only those options, skips all personal connections and gets a cited answer from an authorised company document.
- [ ] The employee connects one source, asks an informal follow-up in the other language and gets the right answer. Disabling the source prevents a repeat lookup. A disabled integration never appears as an available option.
- [ ] Start privately, make a correction and invite one coworker without an existing group alias. Verify the preview against the coworker’s actual view. Both can continue the same conversation and see the correction. Neither sees an unrelated private message or a restricted source.
- [ ] Ask something only the coworker’s mail can answer. First decline access, then connect and approve a permitted finding. Confirm the shared reply uses the approved fact without exposing the mailbox or unrelated correspondence.
- [ ] Remove the coworker or revoke access and repeat. Verify that fresh answers, citations and summaries respect the change. Confirm the remaining participant’s permitted history and progress survive.
- [ ] Measure time from question to correct final chat reply for each source. The target is five seconds. Record progress notices, retries and refusals separately.

These checks contribute to [release checks 01, 02, 04, 05, 06, 07 and 12](plan.md#release-evidence). Record live outcomes in [TEAM.md](TEAM.md).

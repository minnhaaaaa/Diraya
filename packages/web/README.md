# Diraya product preview

Run `pnpm install --frozen-lockfile` and `pnpm dev` here with Node 24 and pnpm 10.
For the production checks, run `pnpm check`, `pnpm build` and `pnpm test`.
Playwright uses Chromium. Set CHROMIUM_PATH to an existing Chrome executable or install the Playwright browser.

The English landing page illustrates the proposed Teams and Outlook experience.
It uses local illustrations and optional audio. No tenant, mailbox or model is connected.
The Enterprise link opens planned subscription information.

## Verification · 27 December 2026

- Frozen install, strict TypeScript and production build passed. The initial strict check caught an untyped audio element in the test. The corrected test passes.
- Both [Chromium checks](landing.spec.ts) passed against the production build. They cover timed playback, opt-in audio, chapter controls, reduced motion, keyboard activation, mobile navigation and FAQs.
- Checked previews at 320, 390, 820 and 1440 CSS pixels. A dark layer obscured the narrow opening scene. Restricted that layer to later chapters and rechecked the layout.
- The separate Company Brain frozen install and type check passed, with 140 of 140 offline tests passing in the existing checkout.
- The story relates to [release checks](../../plan.md#release-evidence) 01, 04, 05 and 09. No live release check, customer outcome or performance claim follows from these page tests. Physical devices and other browser engines remain untested.

## Scroll revision · 27 December 2026

The opening type, gallery, paper and envelope share one reversible scroll timeline.
The tour advances the same timeline over 30 seconds. Sound is optional and
crossfades four local loops. The portraits are illustrations, not customer evidence.

The frozen install, strict type check and production build passed again.
All three [Chromium tests](landing.spec.ts) passed in 36.4 seconds, including
audio gain checks at seven scroll positions (forward, halfway, backward).
Reviewed desktop and narrow screenshots between chapters. Reduced headline
distortion, moved the entering portraits away from the text and filled sparse
transitions with kinetic type. The earlier offline package run was not repeated
for this presentation-only revision. Live release checks remain open.

## Automatic opening · 27 December 2026

A fresh visit starts the horizontal reveal, د, rotating emblem and English name.
After the headline settles, automatic scrolling starts. Scroll, swipe or use
the keyboard to take over. Restored positions, anchor links and reduced motion
skip the automatic sequence. Audio remains opt-in.

Frozen install, type check, production build and 4/4 [Chromium checks](landing.spec.ts)
passed. Inspected the opening frames and distinct colleague portraits at desktop
and phone widths. An initial wheel test stopped playback but lost the scroll
distance. Cancelling the pending frame immediately fixed it and the added
wheel test passed. This is a visual preview only. Checks 01, 04, 05 and 09
in the release plan remain unverified live.

## Two landing drafts · 27 December 2026

The root route and `/draft-1` show the mountain dawn cover and gallery. The blue
variant remains at `/draft-2`. Its Draft 1 menu link returns to the homepage.
Both editions share the logo introduction, sound and chapters.

Frozen install, type check and production build passed. Inspected Draft 2 at
320, 390, 596, 820 and 1440 CSS pixels. In the first Chromium run the wordmark
intercepted the scroll button. Disabled pointer events on the decorative SVGs.
All five [browser tests](landing.spec.ts) then passed in 42.3 seconds, including
the two-draft navigation and automatic tour. No live service checks were run.
The scope of release checks 01, 04, 05 and 09 is unchanged.

### Draft 2 flight and sound replay

Menu → Replay with sound restarts the shared opening and four score tracks.
Fresh visits start quietly. Reduced motion keeps the manual chapter controls.
Fixed duplicate React keys found in the development preview. The frozen install,
type check and production build passed. After a port conflict, the initial
five-test suite passed on 3227. With the folding fan added, all five Chromium
tests passed again on 3211 in 46.4 seconds, including audio playback and all
four automatic landings. Visually checked the flight at 1280 and 390 pixels.
Release checks 01, 04, 05 and 09 remain limited to the preview here.

### Continuous paper fan and opening replay

Draft 2 now moves the same nine sheets through all four stops. An explicit
Replay with sound opts into motion for that run. Normal reduced-motion visits
remain manual. Unanchored reloads return to the cover.

The first run caught an inherited 50% positioning offset and a test that
scrolled before hydration. Reset the fan origin, waited for checkpoint zero,
and separated the fan from the first and third headings. Rechecked those
landings at 1280×800 and 390×800. Type check, build and six Chromium tests
passed (45.8s), including replay from checkpoint four with reduced motion.
Preview checks only. No change to live checks 01, 04, 05 or 09.

### Blue cover and first-visit playback

Draft 2 uses a sky blue accent and a continuous nine-sheet fan from the
cover onwards. The first intro waits for hydration and a visible tab.
Reduced-motion visitors see the opening and then use manual chapters.
Fresh visits start muted. Anchored links skip the intro.

Type check and production build passed. All seven Chromium tests passed
in 48.3s, including initial playback, live line changes, pointer tracking,
and the full replay with audio. Inspected the cover and four chapter
transitions at 1280×800 and 390×800. Preview only, no live service tests.

### Draft 1 homepage

Type check, production build and all seven Chromium tests passed (43.7s),
including homepage autoplay, scroll takeover and navigation from Draft 2.
Preview only. No live service checks.

### Orbital cover · 28 December 2026

The logo animation leads into three counter-rotating rings. Enter skips to
the original gallery and autoplay continues without a click. The accent is
navy (#102956) on white. Draft 2 retains its separate palette.

Frozen install, type check and production build passed. The initial orbital
version passed seven Chromium tests. After a port conflict during the navy
rebuild, reran all four affected tests against that build (4/4 in 13.3s).
Checked the cover at 390, 596 and 1280 pixels wide. Preview only, no live
service checks or changes to release checks 01, 04, 05 and 09.

### Mountain cover and interactive examples · 28 December 2026

The current homepage replaces the orbital cover with an original generated
mountain landscape. The source example quotes the preview FAQ. The verification
example compares two renderings of the same sample sentence. It illustrates
the intended interaction and does not contact Outlook or test live readback.

Frozen install, type check and production build passed. After adding keyboard
coverage, the Enterprise selector matched a second hidden menu entry and the
draft button focus assertion failed during chapter navigation. Targeted the
accessible link and waited for each chapter and panel to appear before
pressing keys. All eight production Chromium tests passed in 46.5 seconds.
The rerunnable [browser suite](landing.spec.ts) checks source expansion and
draft comparison at 320, 390, 768 and 1280 CSS pixels. Release checks 01,
04, 05 and 09 remain preview-only here. No live provider tests were run.

## Mountain title reveal · 28 December 2026

The stacked blue title opens onto the Hajar panorama and then the four-image
overview. The first mobile check found a header overlap with the expanded
draft at 320 × 600. Reduced header padding and adjusted the panel position.
The frozen install, type check, production build and all nine [Chromium
tests](landing.spec.ts) passed on retest (50.9 seconds, four workers on port
3213). Checked the gallery framing at widths of 390, 768 and 1280 CSS pixels.
Release checks 01, 04, 05 and 09 cover preview interactions only. No live
provider or tenant checks were run.

## Dubai skyline reveal · 28 December 2026

The previous generated skyline is a 3840 × 2160 WebP upscaled
from 1672 × 941. The browser preserves its proportions and crops around the
tower. Checked the masked and open frames at 390 × 800, 1280 × 800 and
3840 × 2160 in Chromium. Frozen install, type check and production build
passed. All nine [browser tests](landing.spec.ts) passed in 44.9 seconds,
including decoded dimensions and the final camera scale. These are preview
checks only for 01, 04, 05 and 09. No live services were exercised.

Retested the purple waterfront replacement with animated grain at the same
three sizes. Type checking and the production build passed. All nine
Chromium tests passed in 45.7 seconds.

## Blue waterfront motion · 28 December 2026

The previous waterfront renderer animates the sky and water in
WebGL 2. Reduced motion and browsers without WebGL 2 use the still image.
Checked the production view at 390 × 844 and 1280 × 720. Compared two
desktop frames during the full reveal with grain disabled for measurement.
Clouds and reflections changed while the sampled tower and building regions
were pixel-identical. Type checking, production build and all nine
[Chromium tests](landing.spec.ts) passed in the final run (51.3 seconds for
the browser suite). Preview scope only for checks 01, 04, 05 and 09.

## Still waterfront and five-colour palette · 28 December 2026

The main page uses [Dubai Skyline reflection](https://commons.wikimedia.org/wiki/File:Dubai_Skyline_reflection.jpg)
by Tvisha2, licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
The local JPEG is the 6000 × 4000 original. The cropped photograph
is also offered under CC BY-SA 4.0. This replaces the generated skyline and
removes the waterfront renderer. The two drafts now share the automatic
playback timeline as well as the audio files and mixer.

Checked the phone and desktop crops at 390 × 800 and 2364 × 1479. Two
3840 × 2160 captures at adjacent scroll positions differed only at the
progress bar. Frozen install, type check and build passed. All nine
[Chromium tests](landing.spec.ts) passed in 45.1 seconds including matching
audio sources. Preview checks 01, 04, 05 and 09 only. No live tests.

## Palette comparison · 28 December 2026

This earlier version defaulted to ink and gold. Use the header swatches or the query
`?palette=ocean` to compare the frosted blue version at the same scroll
position. The skyline now uses the original monochrome photograph without
the colour tint. Checked both palettes at 390 and 1280 CSS pixels.
Type checking and production build passed. All ten Chromium tests passed
in 44.5 seconds. After adjusting the curtain contrast, rebuilt and reran both
title and palette checks successfully. Preview scope only for 01, 04, 05
and 09, with no live services.

## Blue palette · 28 December 2026

The [Color Hunt palette](https://colorhunt.co/palette/f0efe083d7ea4688bd304b8e)
replaces gold as the default. The two blue swatches select `?palette=blue`
or `?palette=ocean`. Checked both at 390 and 1280 CSS pixels. Type checking,
production build and all ten Chromium tests passed (45.6 seconds for the
suite). Preview checks 01, 04, 05 and 09 only. No live services tested.

## Pastels on black · 28 December 2026

Draft 1 now ignores the old palette query and uses one black background
with blush, peach, mint, lilac and cream. The opening split uses #001F3F.
Checked the title, reveal, gallery and source at 390 and 1280 CSS pixels.
Type checking and production build passed. Nine of ten Chromium checks
passed initially. The title test matched both SVG groups after the letters
received separate colours. Scoped the selector to the outer group and
reran both title tests successfully. Preview scope only for checks 01,
04, 05 and 09. No live services tested.

## Dune title · 28 December 2026

Draft 1 uses [the five-colour palette](https://coolors.co/000000-7ea16b-f7f7ff-355691-db5461)
and a [seeded grain texture](app/sand.ts) drawn at viewport size. The first
visual check showed the title covering the texture. Isolated the scene
layers and rechecked the title and skyline at 390 and 1280 CSS pixels.
Frozen install, type check and build passed. Nine Chromium tests passed
initially. The black fill assertion selected both the title and its mask.
Scoped it to the mask and reran both title tests successfully, including
grain density and layer order. Preview scope for 01, 04, 05 and 09 only.
No live services tested.

## Three-colour dune title · 28 December 2026

Draft 1 uses black, #355691 and #F7F7FF. Sand opacity decreased from
82% to 66% on the title, 24% to 19% on the skyline and 54% to 43% in
the chapters. Checked the rendered preview at 1280 and 390 CSS pixels.
Type checking, production build and all ten Chromium tests passed
(44.2 seconds for the suite). Preview checks 01, 04, 05 and 09 only.

## Project story and measurement · 28 December 2026

Draft 1 preview coverage for checks 01, 04, 05 and 09. The calculator uses
illustrative inputs of 12 manual minutes, 4 assisted minutes including review
and 120 monthly searches. The resulting 16 hours are hypothetical. No matched
employee baseline, error reduction or production cost has been measured.

The [four-question run](../../TEAM.md#original-four-question-retest)
measured generation separately from verification. Two verifications retried.
The [Arabic retest](../../TEAM.md#arabic-verification-retest) used a different
sample. The [two reviewers](../../TEAM.md#autonomous-specialist-coordination)
used simulated model calls. [Phone alerts](../../TEAM.md#urgent-email-call-checkpoint)
remain planned. The two video slots have no footage.

Node 24.15, pnpm 10.31, Poppler 26.01. Frozen installs and type checks passed
in both packages. Company Brain passed 286/286 offline tests with no skips.
No new provider or tenant calls. The web production build passed. Reviewed
the gallery and new sections in Chromium at 390 and 1280 pixels. The first
browser run passed 10/11. A global summary selector opened the new evidence
panel. Scoped the selector and open-state assertions to the FAQ.
Full rerun passed all 11 Chromium tests in 44.1 seconds, including positive, zero, negative and missing calculator inputs at 320 and 1280 pixels.

## Static savings estimate · 28 December 2026

Preview only for check 01. Replaced the calculator with a hypothetical
16 hours per team per month using the same assumptions. Type check, build
and focused Chromium test passed at 320 and 1280 pixels. Verified the
estimate, assumptions and absence of controls. No employee timing study.

## Continuous scroll · 28 December 2026

Preview checks 01, 04, 05 and 09 only. The result pages stack as in
[Loopsii](https://loopsii.com/). The fixed illustration area follows
[Light Origins](https://lightorigins.fiddle.digital/en). Diraya draws its own
grains. Time savings remain hypothetical, calls planned and videos placeholders.

Type checking and production build passed after preserving the canvas null
check across callbacks. Reviewed five positions at 390 and 1280 pixels.
The first layout let the waveform overlap the video heading. A shared grid
now releases it at the end of the call section. Both widths passed visual
reinspection. Chromium passed 11 of 12 initially. The new test measured
the illustration during smooth anchor scrolling. After waiting for the
anchor to settle, the focused retest passed at both widths, including
reverse scroll and the transition into videos. No live integrations tested.

## Delivery example · 28 December 2026

Preview only for checks 01, 04, 05 and 09. Removed the development results
from the public story and menu. The warehouse hours, dispatch exception and
supplier reply are illustrative. Phone alerts remain planned. The monthly
estimate is unchanged. Type check, build and four focused Chromium tests
passed, covering navigation, gallery examples, savings, handoff and scroll
reversal. Reviewed the handoff and call scenes at 390 and 1280 CSS pixels.
No customer data, live calls or outcome measurements.

## Telecom billing example · 28 December 2026

Website preview for checks 01, 04, 05 and 09. The cancellation clause,
date, sample invoice reply and monetary assumptions are hypothetical.
No named customer or live mailbox. The calculation assumes 50 teams ×
120 monthly disputes × (12 − 4) staff minutes ÷ 60 = 800 hours, or
16 per team. At AED 120 per hour that time is worth AED 96,000 if fully
redeployed. The AED 8 per dispute cost assumption is independent of actual
pricing. AED 48,000 net value divided by AED 48,000 cost gives 100% ROI.
No measured savings, cash reduction or commercial result. Before making
customer claims, follow the matched comparison in CHAMPIONSHIP.md and
the measurement rules in EXECUTION_PLAN.md.

Type check, production build and all 12 Chromium tests passed. Reviewed
the rendered story and estimate at desktop and phone widths, including
320 pixels. No model or provider calls.

## Shared agent and organisation-wide estimate · 28 December 2026

Preview checks 01, 04, 05 and 09. The opening now uses an illustrative
expense claim in a shared chat. Organisation setup remains separate from
employee installation. This replaces the telecom and percentage example.
Eight minutes per person over 20 working days gives 16 hours for six
people or 800 hours for 300 people. AED 120 per hour is an assumed rate.
No measured customer savings or live connections. Type check, production
build and all 12 Chromium tests passed. Checked the opening and shared
agent scenes visually at 320 and 1280 pixels.

## Dubai to Abu Dhabi walkthrough · 28 December 2026

Preview checks 01, 04, 05, 06 and 09. The Microsoft Teams animation uses
an illustrative Jebel Ali to Mussafah fibre delivery. All excerpts, dates,
times and people belong to the simulation. It sends no invitations, reads
no mail and implies no named customer. Only the approved details appear
in the shared conversation. The time model still assumes eight minutes
per person, AED 120 per hour and 20 working days. For 300 people that
means 40 hours per day or 800 hours per month. No customer outcome measured.

Type check and production build passed. Inspected layouts at 320, 390,
768 and 1280 CSS pixels. Chromium passed 12 of 13 initially, including
the 50.3-second autoplay test, manual invitation and all three sources.
The savings assertion matched the hourly rate twice. Scoped it to the
expanded calculation and the focused retest passed at both widths.
No live Microsoft services, model requests or tenant acceptance checks.

### 2026-12-28 · Animated Company Brain story

Preview checks 01, 04, 05, 06 and 09. The Dubai café case is illustrative.
The story scrolls from documents to collaboration to a draft. Only the
optional demo loads clips. The footage comes from the local prototype in
walkthrough, with no tenant access or customer data. Replace the three
diraya-chat clips, posters and transcripts together when approved footage
is available. The YCInsight cost and accuracy numbers come from supplied
article text. No independent benchmark or measured Diraya savings.

The production build and type check passed. Chromium passed 13/13 in
landing.spec.ts, including 52 seconds of automatic playback and demo
controls at 320, 390, 768 and 1280 pixels. Inspected the story at 320 and
1280 pixels. Rebuilt after copy edits and moving invariant fold calculations
outside the point loop. No live integration or provider tests.

### 2026-12-28 · Etisalat example

Preview checks 01, 04, 05, 06 and 09. The hypothetical Etisalat story
replaces the café case. The 40 stores, AED 250 fee, dates and contract
are fictional. The AED 10,000 is a disputed bill, not measured savings.
Re-recorded three local clips and inspected their final frames. No tenant
or live provider access. Type check and production build passed. Port 3211
was busy, so Chromium ran on 3296. Four focused tests passed in
landing.spec.ts covering mobile chapters, transcripts and playback,
savings and automatic progression to savings. Checked the new questions
at 320 and 1280 CSS pixels.

### 2026-12-28 · What fixed it last month?

Preview checks 01, 04, 05, 06 and 09. The [spoken pitch](walkthrough/pitch.md)
and three re-recorded prototype clips replace the billing story. The
Etisalat top-up incident is fictional. A colleague checks today’s payments
before the team drafts a reply. The 12-minute and 4-minute lookup times
are assumptions for the same task. No user study or live services involved.

Type check and production build passed. Inspected all three final video
frames and the story at 320 and 1280 pixels. Four focused Chromium checks
passed in landing.spec.ts for manual navigation, demo playback and
transcripts, time estimates and the sand sequence. The initial test command
stopped before reporting autoplay.
The isolated autoplay retest passed in 51.2 seconds on the preview server.

### 2026-12-28 · From last month’s warning to today’s reply

Preview checks 01, 04, 06 and 09. Kept the fictional Etisalat opening.
The Company Brain surfaces the double payment risk and checks a new
Operations email and the support guide. No invitation or live connections.
The [script](walkthrough/story.json) supplies both the transcript and
the three locally staged clips. Reviewed all three final frames.

Type check and production build passed. Manual navigation, playback and
transcript checks passed. The gallery transition test checked all three
titles forward and backward at 390 and 1440 CSS pixels. After inspecting
mobile screenshots, inset and centred the words to protect their edges.
The first test command stopped before autoplay reported a result.
On the rebuilt preview, the transition and autoplay retests both passed. Verified the three mobile title frames visually.

### 2026-12-28 · ADNOC tender and multiplayer

Preview checks 01, 04, 05 and 09. The original tender sequence
and [pitch](walkthrough/pitch.md) illustrate a shared assignment. The
fictional example makes no claim about ADNOC policy or a customer
deployment. No live invitations, connected services or model requests.
One change to a 24-person staffing plan results in two distinct checks
for Finance and Legal. The seven task estimates total 33 h and 8 h 45 min
across the team, including 3 h of review in both cases. The rounded
difference of 24 h is a scenario assumption. No measured benchmark.

Type checking and production build passed. Inspected the five scroll stops
at 320, 390, 768 and 1280 pixels wide and increased mobile document text.
Checked the update order in motion at 1440 pixels. The first focused run
passed 4/5. The autoplay test started its five-second viewport wait while
Etisalat was still playing. Extended the wait to cover the transition.
Full Chromium retest passed all 15 landing.spec.ts tests, including the automated journey through both examples to daily savings.

### 2026-12-28 · One bid from search to shared review

Preview checks 01, 04, 05, 06 and 09. One hypothetical ADNOC bid now
connects the Company Brain search and the shared staffing change. The
[spoken pitch](walkthrough/pitch.md), [prototype](walkthrough/story.json),
alert and timeline use the same fictional tender. The previous Ruwais
proposal is evidence in that example. No real client documents or live
connections were used. The monthly search illustration and per-tender
estimate overlap and should not be added together.

Re-recorded and inspected all three staged clips. Type check and build
passed. Visually checked the 30-day and 21-day comparison at 320 and
1280 CSS pixels. Verified the five focused Chromium checks for keyboard
navigation, transition separation, multiplayer revisions, estimate and demo.
End-to-end autoplay also passed, for six of six focused Chromium tests.

### 2026-12-28 · The 7:30 pm call

Preview coverage for [checks 01, 04, 05, 07 and 09](../../plan.md#release-evidence)
and [urgent email calls](../../architecture.md#urgent-email-calls). No live
release check was closed. The [call](app/incoming-call.tsx) uses a generated
ringtone and recorded synthetic voice. Browser autoplay policy may require
“Hear the call”. No phone service, mailbox or live Teams connection was used.

The [briefing](app/recovery.tsx) and [prototype transcripts](walkthrough/story.json)
describe a fictional Etisalat account. The AED 2 million contract and both
preparation times are hypothetical. The 195-minute difference is arithmetic
on assumptions, with no measured baseline, customer outcome or user trial.

Production build and type checks passed. The first Chromium run of
[landing.spec.ts](landing.spec.ts) passed 14 of 15 cases, including the full
timed tour. The transcript assertion expected “repair report” where Ahmed
says “service report”. Corrected that assertion and reran the walkthrough
successfully alongside two new call tests. These verified the ring, timed
sentences, replay, scroll cancellation, simulated autoplay denial and mute.
Checked the briefing at widths of 320, 390, 768 and 1280 CSS pixels.
Physical devices and other browser engines remain untested.

After fixing reverse navigation and resetting call state on replay, all six
focused Chromium checks passed against the rebuilt preview.

### 2026-12-28 · Scroll motion restoration

Restored the floating gallery around the call and extended the reversible
type transitions to the shared briefing. Preview coverage for checks 01,
04 and 07 only. This change does not exercise live connections.

Type checking and the production build passed. All 18 Chromium checks in
[landing.spec.ts](landing.spec.ts) passed, including the complete timed
tour, forward and reverse transitions, and call controls. Inspected the
gallery at widths of 320, 390, 768 and 1366 CSS pixels. The Firefox driver
rejected direct evaluation even on a blank page. A separate Firefox check
using an initialization script confirmed the opening and seven scroll
positions covering the title, gallery, RISK, SHARE and return to the title.
Firefox blocked unprompted audio as expected. No physical-device tests.

### 2026-12-28 · Shorter shared briefing and automatic audio

The current preview uses one word transition after the call. The waves morph
continuously, then three colleagues update a single shared plan. The meeting
change and illustrative time comparison replace the five-page sequence.
Preview scope remains checks 01, 04 and 07. No live connections or outcomes
were tested.

The score starts with the opening, lowers for the recorded call and stops
when the story reaches monthly savings (FAQ on Draft 2). Replay story starts
a new run. If a browser blocks audio, the page retries on ordinary interaction
while the transcript remains visible. The old listen and sound buttons are gone.

Build and type checks passed. Checked all three briefing views at 320, 390,
768 and 1280 CSS pixels. In Chromium the first suite passed 14 of 18 tests.
Retests set a known autoplay policy, waited for hydration before interacting,
sampled the fan position before moving the pointer and matched the exact
play button name so it would not match Replay story. Separate playback
checks covered a simulated refusal and recovery, and all four music tracks
remaining paused after the savings boundary, including after another keypress.
All four initially failing cases passed on targeted reruns. The uninterrupted tour also passed with autoplay enabled.

### 2026-12-28 · Restore opening chapter transitions

The main gallery again uses RISK, FIND and TRACE before the shared plan.
The voice recording plays with its transcript and no phone graphic or waveform.
Preview coverage for release checks 01, 04 and 07 only. No live service tested.

Type checking, production build and seven focused Chromium tests passed.
Checked the transcript layout at 320, 390, 768 and 1366 CSS pixels.
Firefox confirmed the opening, all three words and the reverse path back
to the title at nine sampled positions. Firefox blocked unprompted audio.

### 2026-12-28 · Embedded preview motion

Reproduced a skipped opening and missing transitions in the existing preview.
The browser reported reduced motion. Rounding scroll progress skipped every
halfway word. Local loopback gallery previews now start in full motion, with
a saved Reduce motion option in the menu. Hosted pages follow system settings
by default. The dated timeline was replaced with a fictional billing example.

Build and type checks passed. Nine targeted Chromium cases passed including
a new test for the embedded browser setting and the saved motion preference.
Observed the automatic title reveal, call, RISK, FIND, TRACE and client bill
in the original in-app tab. Preview checks 01, 04 and 07 only. No real bill,
email, call or live company source was accessed.
After the scroll restoration fix, all four targeted retests passed including automatic playback and wheel takeover.

### Mobile call and shared briefing preview

Release checks 01, 04 and 07, local preview only. Type checking and production build passed.
Chromium passed 19 of 20 [landing cases](landing.spec.ts) initially. The remaining
test checked a transparent child for the blue background. Corrected the assertion
to check the parent that paints it. All seven focused retests passed, including
delayed JavaScript, automatic intro and call audio, scroll transitions, the shared
credit update, hourglass and savings. Inspected layouts at 320, 680, 768 and 1440 px.
The call is a recorded example of a planned opt-in feature. No live account or
phone was accessed. The contract value and time comparisons in the
[walkthrough](walkthrough/pitch.md) are illustrative, with no measured baseline.

Call preview audio check for the [single ring](public/diraya-alert.mp3) — the served file matched the replacement. FFmpeg detected one ring from 0.19 to 1.76 seconds and speech at 2.31 seconds. Both Chromium call tests passed (automatic playback and blocked playback retry). No live call was placed.

### Contract first and savings soundtrack

Local preview checks 01, 04 and 07. Build and type checks passed.
10 of 12 focused [Chromium tests](landing.spec.ts) passed initially. A walkthrough
timed out and the story test expected art before the automatic intro ended.
Allowed time for the intro and reran both with the score test, 3/3 passed.
The final dial motion, score and wheel checks passed 3/3. Verified reduced
music during the call, the highest loop at both estimates, and paused tracks
at Video Guides. Checked layouts at 320, 680, 768 and 1440 px. No live calls
or measured savings.

### Savings orb preview

Checks 01, 04 and 07, local visuals only. Build and type check passed.
Four [Chromium cases](landing.spec.ts) passed for the shared update, moving
orb on a flat background, score and hourglass. Increased grain contrast after
reviewing screenshots. Both orb and shared update retests passed. Inspected
the final result at 320, 680, 768 and 1440 px. Estimates are unchanged.

Autoplay recovery, preview checks 01 and 07. Web build and type checks passed. Three [Chromium tests](landing.spec.ts) passed for simulated autoplay rejection and focus return, interaction retry and score mixing. Confirmed audio stays paused after Video Guides. Native browser permissions and live calls were not tested.

### Dark administration workspace

Local self-service onboarding and source management checks. The web type check
and production build passed. Chromium passed all 11 cases in [setup](setup.spec.ts),
[startup](startup.spec.ts) and [pilot notices](pilot.spec.ts), including rollout
counts, work settings, Arabic layout and unauthenticated access denial. With an
isolated test host, checked source list widths and keyboard dialog open, Escape
and focus return at 320, 390, 820, 950 and 1440 px. No live tenant, permission
changes, device hardware, or other browsers were tested.

The compact rollout layout and source navigation passed the same 11 Chromium checks after removing the mountain backdrop. Rechecked both languages, mobile width and keyboard focus return for the source dialog at all five widths above.

### Google sign-in for /setup

Configure a Google web OAuth client with an exact redirect URI of
`https://<host>/setup/google/callback`. Supply the following runtime variables
on the web host. Keep the secrets in the deployment secret store.

- `DIRAYA_GOOGLE_ORIGIN` is the public HTTPS origin without a trailing slash.
  Local development also accepts HTTP on localhost or 127.0.0.1.
- `DIRAYA_GOOGLE_CLIENT_ID` and `DIRAYA_GOOGLE_CLIENT_SECRET` belong to that client.
- `DIRAYA_SESSION_SECRET` is a separate high-entropy secret of at least 32 characters,
  shared across web replicas. Rotating it invalidates existing Google sessions.

The sign-in requests only `openid email`. The callback checks the signed ID
token and verified email and sets a 30-minute encrypted account cookie. Google
users can view their account and the video guide section. Google sign-in
does not connect Gmail or enrol an organisation. Microsoft 365 rollout and
source management still require independent administrator authorisation.

Brand assets under public/logos are from Microsoft Office Fabric product icons,
[Microsoft Entra via Commons](https://commons.wikimedia.org/wiki/File:Microsoft_Entra_ID_color_icon.svg),
Google's product icons, Slack's brand CDN and the
[GitHub mark](https://github.com/logos).

Local release checks for the compact admin screens and account sign-in
(29 December 2026). Web type check and production build passed. All 14 cases
in setup, startup and pilot passed in Chromium on an isolated port after
updating the Arabic status assertion and scoping the error locator to the page.
The [offline Google test](test/google-server.mjs) used signed local tokens to
check state and nonce rejection, independent sign-in and sign-out. Checked
sign-in and expanded settings in English and Arabic at 320, 390 and 1440 px,
and source list widths and keyboard dialog focus at 320, 390, 820, 950 and
1440 px. No live account, tenant or connector was used.
Company Brain frozen install and type check passed. All 393 offline tests passed.

### Organisation settings and default provider

The setup form selects the free Llama 3.3 option when available, still
requiring explicit approval for Cloudflare. Saved providers stay locked.
Saving requests Teams installation for all active members where supported.
This includes previously limited audiences, so review the rollout notice
before saving. Guest access and individual source permissions are unchanged.

Local UI checks on 29 December 2026 covered the signed-out page, the separate
settings page and the free-tier setup form at 320 and 1360 px in English and
Arabic. Web type check and production build passed. Of 14 Chromium checks,
13 passed together and one passed on rerun after correcting the assertion
for the hidden saved site field. No live installation or model calls.

### Admin navigation and Playground

Open `/setup?panel=playground` in the hosted setup application. A signed-in
administrator needs an active organisation, a ready application and worker,
membership in the rollout audience and an available source. Security links to
Microsoft for sign-in history and verification settings.

Each question uses the model configured for the active organisation revision.
The baseline receives only the question. The Diraya side searches one selected
source and returns verified claims with links. No previous answers or demo
records are included. Each comparison can incur provider usage for the baseline,
retrieval or planning, generation and verification. Reload to pick up changes to
the organisation settings or sources.

SharePoint uses the selected, indexed library and the administrator’s own
delegated access. Outlook and Teams require the source policy, an approved
selection and the user's delegated employee connection. The Playground grants
no write actions and creates no Teams assignments. Standalone previews and
sessions without an authorised source offer only **Play demo**. This scripted
credit case runs entirely in the browser and never calls a model.

29 December 2026 offline checks. The production web build, web and Teams host
type checks and 16 Chromium tests passed. The setup test server supplied a
controlled comparison to verify the model label, request fields, citation,
demo isolation and rejection of model overrides. The local preview showed
a disabled composer and the demo in English at 1360 px and Arabic at 320 px,
with no horizontal overflow. The focused Company Brain run passed 67 tests
across `test/microsoft365.test.ts` and `test/operations.test.ts`, including
delegated access changes and source isolation. Graph and model transports
were controlled. Live tenant and paid provider acceptance remain pending.

The frozen Company Brain install and type check passed. The full offline run
passed 395 tests. The additional delegated message case ran in the focused
suite above. Counts overlap.

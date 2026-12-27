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

The root route shows Draft 2. Its menu links to the original violet gallery
at `/draft-1`. Both routes share the logo introduction, sound and chapters.
Draft 2 adds a hand-drawn paper plane, animated grain, a violet wordmark
and an architectural transition. The office scene is illustrative.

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

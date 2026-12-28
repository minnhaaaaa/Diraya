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

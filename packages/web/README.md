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
Play story advances the same timeline over 30 seconds. Sound is optional and
crossfades four local loops. The portraits are illustrations, not customer evidence.

The frozen install, strict type check and production build passed again.
All three [Chromium tests](landing.spec.ts) passed in 36.4 seconds, including
audio gain checks at seven scroll positions (forward, halfway, backward).
Reviewed desktop and narrow screenshots between chapters. Reduced headline
distortion, moved the entering portraits away from the text and filled sparse
transitions with kinetic type. The earlier offline package run was not repeated
for this presentation-only revision. Live release checks remain open.

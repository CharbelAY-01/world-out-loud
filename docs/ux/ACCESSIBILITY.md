# Accessibility plan and findings

Target: WCAG 2.2 level AA-aligned patterns. An automated scan does not certify compliance; manual
screen-reader testing with assistive-technology users is still required (see §Manual).

## Patterns implemented
* Landmarks (`header`, `nav[aria-label]`, `main`), a skip link, exactly one `h1` per screen; focus moves to the
  screen heading on navigation (never stealing focus from a field being typed in).
* Every control has an accessible name; icon-only buttons are labelled; toggles use `aria-pressed`;
  segmented choices are radio groups; dialogs are focus-trapped `alertdialog`s that restore focus.
* Async status: polite live regions for stream state and answer phases, assertive only for errors;
  the answer text itself is announced once, then spoken by TTS (no double reading by design: TTS can be
  turned off in Settings for screen-reader users who prefer their own voice).
* Targets ≥ 48 px, primary 88 px; no gesture-only or hold-only interactions (push-to-talk is tap-to-start /
  tap-to-stop); haptics only as an addition.
* Text: rem units, user text-size setting, reflow at 320 px without horizontal scrolling, `lang`/`dir`
  attributes follow the selected language.
* Themes: light / dark / high contrast; colour never the only carrier of meaning (badges have text).
* `prefers-reduced-motion` disables animations.
* Dashboard: tables in focusable labelled scroll regions, charts paired with data tables, bounding-box overlays
  duplicated as text lists.

## Automated results (executed)
| app | tool | scope | result |
|---|---|---|---|
| Mobile PWA | @axe-core/playwright, tags wcag2a/aa, 21a/aa, 22aa, best-practice | 36 scans: every screen at 320×640, 390×844, 844×390, plus dark and high-contrast | **0 violations** (any impact) |
| Dashboard | same | every page + frame drawer, dark + hc, 1440×900, 1024×768, live page and timeline at 390 px | **0 violations** after fixing 1 serious `scrollable-region-focusable` |
| Both | Playwright keyboard tests | skip link first, dialog focus trap, Escape returns focus | pass |
| Both | ESLint `jsx-a11y` recommended | all source | 0 problems |

## Manual (MANUAL TEST REQUIRED)
Not yet performed in this environment (no phone / screen reader available to the build agent):
1. TalkBack on Android Chrome: complete onboarding, start, ask by voice, replay, erase — eyes closed.
2. VoiceOver on iOS Safari: same; check `speechSynthesis` unlock on first tap.
3. NVDA + Firefox/Chrome on the dashboard: navigate timeline, open a frame, read OCR list, erase a session.
4. 200 % browser zoom and OS large text on both apps.
5. Usability observation with at least 2 consenting participants (record task success, time, comments in
   `docs/qa/METRICS.md` §User feedback).

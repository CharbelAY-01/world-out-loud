# Design system

**Intent:** calm, precise, trustworthy accessibility technology. The phone is used by people who may not see
the screen at all, so the visual layer serves sighted helpers and low-vision users while every function is
equally available through a screen reader and the keyboard. The dashboard is a quiet, data-dense tool for an
operator or examiner.

## Principles
1. **Audio first, visual second, never colour-only.** Every status has a text label, an aria-live
   announcement and (on the phone) optional haptics, never haptics alone.
2. **One obvious action per screen.** Start session / Ask are full-width, ≥ 88 px tall.
3. **Honesty is a visual state.** Uncertain answers ("I'm not sure") have their own neutral style; nothing is
   ever styled as "safe" or green "all clear".
4. **Restraint.** Navy/neutral base, a single *signal amber* accent used for primary actions and focus, no
   gradients, shadows only for elevation.

## Tokens
Source of truth: [`packages/ui/src/tokens.css`](../../packages/ui/src/tokens.css) (CSS variables) mapped
to Tailwind by [`tailwind-preset.cjs`](../../packages/ui/tailwind-preset.cjs). Three themes: light (default),
dark (`prefers-color-scheme` or `data-theme="dark"`) and high contrast (`data-theme="hc"`).

| token | light | dark | high contrast | measured contrast |
|---|---|---|---|---|
| `--wol-bg` | `#F6F7F9` | `#0A1422` | `#000000` | — |
| `--wol-surface` | `#FFFFFF` | `#111F33` | `#000000` | — |
| `--wol-text` | `#0E1A2B` | `#E8EDF4` | `#FFFFFF` | 16.3:1 / 15.7:1 / 21:1 |
| `--wol-text-muted` | `#4A5568` | `#A3B1C6` | `#FFFFFF` | 7.0:1 (on bg) / 7.6:1 (on surface) |
| `--wol-primary` | `#12325C` navy | `#F2B33D` amber | `#FFD400` | 12.8:1 white-on-navy |
| `--wol-accent` + `--wol-on-accent` | `#F2B33D` / `#0E1A2B` | same | `#FFD400` / `#000` | 9.4:1 / 14.7:1 |
| `--wol-accent-text` | `#8A5300` | `#F2B33D` | `#FFD400` | 6.3:1 / 8.9:1 |
| `--wol-success` | `#1D6B3A` | `#5BD18B` | `#7DFF9A` | 6.5:1 / 8.6:1 |
| `--wol-danger` | `#B42318` | `#FF8A80` | `#FF9B9B` | 6.6:1 / 7.3:1 |
| `--wol-warning` | `#8A5300` | `#F2B33D` | `#FFD400` | 6.3:1 / 8.9:1 |
| `--wol-border-strong` (UI boundaries) | `#76839A` | `#5B6B82` | `#FFFFFF` | ≥ 3:1 (WCAG 1.4.11) |

Contrast ratios were computed with the WCAG relative-luminance formula before the tokens were chosen
(an early light border `#8B97A8` measured 2.96:1 and was darkened). Automated axe runs on all themes found
0 colour-contrast violations.

**Type:** system UI stack (Segoe UI / SF / Roboto) — no web-font download on a phone; rem-based minor-third
scale (13–33 px) so OS text scaling works; mobile body text ≥ 16 px; answer text 20–24 px.
**Spacing:** 4-px base (4, 8, 12, 16, 24, 32, 48). **Radius:** 8 / 12 / 18 px, pills for status.
**Targets:** ≥ 48 px for every control, 88 px for primary phone actions (beyond WCAG 2.2 2.5.8's 24 px).
**Motion:** 120–200 ms ease; a pulse for "live"/"listening"; all animation disabled under
`prefers-reduced-motion`.
**Iconography:** lucide icons, always `aria-hidden` next to a visible or accessible text label.

## Components (`packages/ui` + app-level)
Shared: `Button` (primary / accent / secondary / ghost / danger; md / lg / xl; loading state), `Card`, `Badge`
(text label + optional dot), `Alert` (role=status, or role=alert for danger), `Spinner` (role=status),
`Skeleton`, `EmptyState`, `LiveRegion` (re-announces identical messages), `applyTheme`, time formatting.
Mobile: `Screen` (one h1, focus on navigation), `Layout` (skip link, header, bottom nav, network banner),
toggles with `aria-pressed`, radio segments, focus-trapped `ConfirmDialog` (alertdialog), `AnswerCard`.
Dashboard: `Shell` (skip link, nav, runtime + connection badges), `FrameCard`, `FrameDrawer` (Radix Dialog,
original/enhanced/side-by-side, `BBoxOverlay` SVG for OCR + detections), `HlsPlayer` (measured delay),
`Chart` (hand-rolled SVG with a data-table alternative), `ScrollX` (focusable labelled scroll region).

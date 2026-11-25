# Visual redesign 2026-11 — calm, Apple-like minimalism

Applies to the web dashboard, the mobile PWA (both through `packages/ui/src/tokens.css`) and the native Flutter
app (`apps/mobile-flutter/lib/src/ui/theme.dart`). Rules adapted from two open design guides, read as reference:
Impeccable (pbakaus/impeccable, Apache-2.0, "craft floor") and ai-design-skills (elayadesign, MIT). Accessibility
rules of this project always win over looks (blind / low-vision users: huge targets, strong contrast, no
gesture-only actions, reduced motion respected).

## Principles
- Content first, chrome quiet: neutral greys, white / black surfaces, one accent (Apple blue). Colour means
  state (success / warning / danger / live), never decoration. No gradients, no gradient text, no decorative glass.
- Hierarchy from size and weight, not boxes: few borders (1 px hairlines), soft shadows, no nested cards,
  no one-sided accent borders, no eyebrow labels above headings, no uppercase table headers.
- One typeface: the platform system font (SF Pro on Apple devices, Segoe UI Variable on Windows, Roboto on
  Android). Weights 400 / 500 / 600 / 700, never 900, no italics for emphasis. Headings tracking -0.02em.
- Type scale (px, size/line): 12/16, 14/20, 16/24, 18/28, 20/28, 24/32, 30/36, 36/40.
- Spacing scale only: 2, 4, 8, 12, 16, 24, 32, 40, 48, 64. Tight inside groups, generous between groups.
- Radii: 10 (controls), 14 (cards), 20 (sheets / large panels), pill for chips and segmented controls.
  Nested radius = outer - padding.
- Motion: one curve, `cubic-bezier(0.22, 1, 0.36, 1)` (Flutter: `Cubic(0.22, 1, 0.36, 1)`); 200 ms for
  colour/opacity, 300 ms for small moves, 500 ms for layout / page entrances. Animate transform and opacity only.
  Pressed controls scale to 0.98. Page entrance: fade + rise 8 px. Reduced motion (OS setting / 
  `prefers-reduced-motion` / `MediaQuery.disableAnimations`): no movement, final state at once.
- States everywhere: hover, pressed, focus ring (2 px surface gap + 3 px accent ring, >= 3:1), disabled, loading
  (skeletons that match the layout), empty (a composed message with the next step), error (inline, says what to do).
- Copy: sentence case, verbs that name the action, calm and specific, no exclamation marks.

## Colour tokens (contrast measured, WCAG 2.x)
| Token | Light | Dark | Notes |
|---|---|---|---|
| bg | #F5F5F7 | #000000 | |
| surface | #FFFFFF | #1C1C1E | |
| surface-2 | #EBEBF0 | #2C2C2E | fills, hover, segmented track |
| text | #1D1D1F | #F5F5F7 | 15.5:1 / 19.3:1 |
| muted | #636366 | #A1A1A6 | 5.5:1 on bg, 5.0:1 on surface-2 / 5.4:1 on surface-2 |
| border | #E3E3E8 | #38383A | decorative hairline |
| border-strong | #86868B | #7C7C80 | control boundaries, 3.6:1 / 4.1:1 |
| primary / accent (fill) | #0071E3 | #0071E3 | white text 4.7:1 |
| accent-text | #0066CC | #2997FF | links, 5.6:1 / 5.6:1 |
| success | #1A7F37 | #30D158 | 5.1:1 / 8.4:1 |
| warning | #A05A00 | #FFD60A | 5.3:1 / 12.1:1 |
| danger | #D70015 | #FF6961 | 5.4:1 / 6.0:1 |
High contrast theme is unchanged in spirit: black / white / yellow, thick borders, no shadows.

## Mobile (Flutter) specifics
- Large-title style headers (bold 30-34 px, left aligned) instead of a coloured app bar; app bar transparent,
  same colour as the background.
- The blind-first layout is kept: the main Ask/Listen button stays huge (>= 88 dp tall), every target >= 48 dp,
  all semantics labels unchanged.
- Cards: surface colour, radius 20, no elevation tint, hairline only in high contrast.
- Buttons: filled accent pill-ish (radius 14) for the primary action, tinted (accent 12 %) for secondary,
  red tint for destructive. Pressed: scale 0.98 over 200 ms.
- Page transitions: Cupertino-style slide on every platform (reduced motion: none).

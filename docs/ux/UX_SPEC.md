# UX specification: journeys, information architecture, wireframes, states

## Personas
* **Amal (primary)** — blind since adolescence, uses TalkBack daily, walks with a cane, wants to know what a
  sign or door plate says without asking strangers. Needs: audio-first, one big button, honest uncertainty.
* **Marc (primary)** — low vision, uses large text and high contrast, sometimes reads the screen at arm's length.
* **Dr. N. (operator/examiner)** — runs the demo on the laptop, inspects frames, evidence and metrics.

## Key journeys
```mermaid
journey
  title First use (phone)
  section Setup with helper
    Open link / scan QR from dashboard: 3: Amal
    Choose English or Français: 5: Amal
    Hear and accept consent & privacy explainer: 4: Amal
    Pairing code prefilled from QR, confirm: 4: Amal
    Allow camera, then microphone (explicit buttons): 3: Amal
  section Everyday use
    Press Start session (huge button): 5: Amal
    Hear "Live" announced; walk, phone at chest height: 4: Amal
    Press Ask, speak, press again: 5: Amal
    Hear short answer (or "I'm not sure" + tip): 5: Amal
    Replay / slower speech if needed: 4: Amal
  section Privacy
    Stop session: 5: Amal
    Erase my session (confirm, hear counts): 4: Amal
```

Other journeys implemented and E2E-tested: language switch mid-session; offline/backend-unreachable recovery;
permission denied → instructions to re-enable; proactive notices opt-in → notice → mute; session ended.
Dashboard: login → overview → live stream → timeline filter → frame drawer (overlays, original vs enhanced)
→ search ("why this frame") → Q&A evidence → pair a phone (code + QR) → retention / erase.

## Information architecture
```mermaid
flowchart LR
  subgraph Mobile /m/
    W[Language] --> C[Consent & privacy] --> P[Pair] --> PM[Permissions] --> H[Home]
    H --> L[Live: preview, status, ASK, text box, answer card]
    H --> HI[History] & S[Settings] & PR[Privacy & erase]
    L --> E[Session ended]
  end
  subgraph Dashboard /dashboard/
    LG[Login] --> O[Overview]
    O --- LV[Live] --- T[Timeline + frame drawer] --- SE[Search] --- Q[Q&A]
    O --- D[Devices & sessions] --- A[Analytics] --- ST[Settings & privacy] --- DG[Diagnostics]
  end
```
Mobile bottom navigation: Home · Live · History · Settings (Privacy reachable from Settings and Home).

## Wireframes (mobile, 390 px)
```
┌──────────────────────────────┐   ┌──────────────────────────────┐
│ World Out Loud      [EN|FR]  │   │ ◀  Live session      ● LIVE  │
│                              │   │ ┌──────────────────────────┐ │
│ Home                         │   │ │   camera preview (muted) │ │
│ Paired as "Amal's phone"     │   │ │                          │ │
│                              │   │ └──────────────────────────┘ │
│ ┌──────────────────────────┐ │   │ 3 views remembered · 1.2 s   │
│ │                          │ │   │ ┌──────────────────────────┐ │
│ │      START SESSION       │ │   │ │          ASK  🎙         │ │ 88 px+
│ │                          │ │   │ └──────────────────────────┘ │
│ └──────────────────────────┘ │   │ [ Type a question…  ][Send] │
│ Camera ✓  Microphone ✓       │   │ ┌ Answer ────────────────────┐│
│ Retention: 24 h · Privacy ›  │   │ │ The sign says: “EXIT”.     ││
│                              │   │ │ [Replay] [Stop] [Slower]   ││
│ ⌂ Home  ▶ Live  ☰ History ⚙ │   │ └────────────────────────────┘│
└──────────────────────────────┘   └──────────────────────────────┘
```
Dashboard (1440 px): left nav 240 px · content max 1200 px · Live = player (16:9) + status column (stream,
measured delays, stage, queue, kept/rejected) + recent frames strip + notices feed · Timeline = filter bar +
responsive card grid (3–5 columns) + right-side drawer.

## Responsive behaviour
Mobile: single column 320–430 px, landscape layout puts preview left / controls right below 500 px height;
no horizontal scroll at 320 px (asserted in E2E). Dashboard: nav collapses to a menu < 1024 px; card grid
5 → 3 → 1 columns; tables wrapped in focusable scroll regions; usable down to 390 px.

## State inventory (all implemented)
| state | mobile | dashboard |
|---|---|---|
| initial / onboarding | language, consent, pair, permissions | login |
| loading | skeletons, spinners with role=status | skeletons per panel |
| connecting / reconnecting | stream badge + announcement, backoff countdown | connection badge, stream status |
| recording / listening | Ask pressed, pulse, "Listening…" | — |
| transcribing / retrieving / answering / speaking | phase line announced (`answer_stage` events) | live Q&A updates |
| success | answer card, spoken | data |
| uncertain | neutral "Not sure" card + tip | abstained badge + reasons |
| refusal | "Cannot answer this" card | refusal badge |
| no results / empty | "no views yet", empty history | empty timeline / search / analytics |
| model unavailable | ASR 503 → "type your question" | model table status=failed with reason |
| offline / server unreachable | banner, Start disabled, auto-retry | banner, retry |
| permissions denied / expired | explanation + how to re-enable | — |
| slow network | timeouts with retry messages | same |
| validation error | inline field errors (code, text) | retention, filters, time range |
| destructive actions | confirm dialogs (stop, erase, unpair) with counts | typed-confirmation erase, delete frame, revoke |
| session ended | Ended screen with next steps | session status badge |

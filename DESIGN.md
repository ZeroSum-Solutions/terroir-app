---
version: alpha
name: Terroir v3 — Lit Rack
description: Mobile-first wine experiences for service, collection and discovery, with continuous shape transforms and soft spring motion. Tokens record current implementation defaults and may evolve together.
colors:
  primary: "#10121a"
  primary-hover: "#242833"
  accent: "#7a6224"
  canvas: "#f4f5f8"
  surface: "#ffffff"
  surface-raised: "#f7f8fa"
  surface-sunken: "#ebedf2"
  wash: "#edeff3"
  ink: "#10121a"
  ink-soft: "#464b5b"
  grey: "#626879"
  ink-disabled: "#8a8e9e"
  rule: "#e1e3ea"
  rule-strong: "#cbcfd9"
  edge: "#7b8192"
  focus: "#2f55d4"
  seal-ink: "#ffffff"
  ready: "#1f7a48"
  ready-wash: "#e8f3ec"
  ready-ink: "#1f7a48"
  hold: "#3557b0"
  hold-wash: "#e9eefb"
  hold-ink: "#3557b0"
  peak-wash: "#ebedf2"
  peak-ink: "#10121a"
  risk-wash: "#fae8ee"
  risk-ink: "#a8173b"
  glass: "rgba(255, 255, 255, 0.78)"
  glass-edge: "rgba(16, 18, 26, 0.1)"
  shadow-card: "rgba(16, 18, 26, 0.08)"
  dark-primary: "#f2f2f6"
  dark-primary-hover: "#ffffff"
  dark-accent: "#e3cf97"
  dark-champagne: "#e3cf97"
  dark-mark: "#e3cf97"
  dark-canvas: "#0a0c11"
  dark-surface: "#13151c"
  dark-surface-raised: "#1a1d25"
  dark-surface-sunken: "#0e1016"
  dark-wash: "#232631"
  dark-ink: "#f2f2f6"
  dark-ink-soft: "#b3b6c4"
  dark-grey: "#9195a6"
  dark-ink-disabled: "#6e7283"
  dark-rule: "#242833"
  dark-rule-strong: "#343846"
  dark-edge: "#757b8c"
  dark-focus: "#e3cf97"
  dark-ready: "#7fcb9b"
  dark-ready-wash: "#14251d"
  dark-ready-ink: "#7fcb9b"
  dark-hold: "#8da9e4"
  dark-hold-wash: "#142039"
  dark-hold-ink: "#8da9e4"
  dark-peak-wash: "#232631"
  dark-peak-ink: "#f2f2f6"
  dark-risk-wash: "#33121d"
  dark-risk-ink: "#ff8ba6"
  dark-glass: "rgba(14, 16, 22, 0.78)"
  dark-seal-ink: "#0a0c11"
  dark-glass-edge: "rgba(242, 242, 246, 0.14)"
  mark: "#7a6224"
  lit: "#b99a45"
  risk-fill: "#a8173b"
  risk-fill-hover: "#8e1332"
  on-risk: "#ffffff"
  dark-lit: "#e3cf97"
  dark-risk-fill: "#d33358"
  dark-risk-fill-hover: "#d73459"
  dark-on-risk: "#ffffff"
typography:
  display-family: "Newsreader, Iowan Old Style, Palatino Linotype, serif"
  ui-family: "Geist, ui-sans-serif, system-ui, sans-serif"
  mono-family: "Geist Mono, ui-monospace, SFMono-Regular, monospace"
  signature-family: "Newsreader, Iowan Old Style, serif"
  micro: { size: "12px", line: 1.3, tracking: "0.06em", role: "non-essential microcopy only" }
  caption: { size: "12px", line: 1.3, tracking: "0.08em", case: "uppercase", weight: 600 }
  ledger: { size: "14px", line: 1.4, role: "dense metadata, timestamps, secondary figures" }
  body-sm: { size: "14px", line: 1.45}
  control: { size: "16px", line: 1.45, role: "controls and inputs; avoids phone input zoom" }
  body: { size: "16px", line: 1.5}
  body-lg: { size: "17px", line: 1.3, role: "wine name in a row or card; mobile primary" }
  subheading: { size: "20px", line: 1.3}
  heading-sm: { size: "24px", line: 1.15}
  heading: { size: "44px", line: 1.04, tracking: "-0.022em", case: "sentence" }
  display: { size: "64px", line: 1.02, tracking: "-0.022em", case: "sentence" }
  signature: { size: "44px", line: 1.2, case: "sentence" }
rounded:
  sm: "6px"
  md: "10px"
  lg: "14px"
  card: "20px"
  pill: "999px"
spacing:
  3xs: "4px"
  2xs: "2px"
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "24px"
  xl: "32px"
  2xl: "48px"
  3xl: "64px"
density:
  compact: { row: "48px", pad-y: "8px", type: "ledger" }
  standard: { row: "64px", pad-y: "14px", type: "control" }
  relaxed: { row: "84px", pad-y: "18px", type: "body-lg" }
layers:
  base: 0
  sticky: 10
  chrome: 20
  drag: 30
  overlay: 40
  dialog: 50
  toast: 60
motion:
  fast: "120ms"
  normal: "200ms"
  slow: "320ms"
  ease-standard: "cubic-bezier(0.22, 1, 0.36, 1)"
  ease-exit: "cubic-bezier(0.3, 0, 1, 1)"
chrome:
  header: "56px"
  tabbar: "64px"
  fab: "56px"
---

# Terroir design direction

The product owner's October 11 selection makes [the Lit Rack v3 kit](docs/design/reference-kit/v3-20261011/README.md)
the implemented visual baseline for the five pilot flows. It supersedes earlier
visual references where they conflict. Retain the October 4 mobile-first,
three-persona and fluid-motion brief.

The YAML above and CSS now implement the selected v3 kit through the existing semantic API. Neutral primary actions use primary/seal-ink; claret is reserved for risk-fill/on-risk. Champagne mark/accent means selected or location. Daylight lit keeps the supplied #B99A45 graphic fill; its text and thin-indicator counterpart is #7A6224 to meet contrast on every ground. Nocturne grey is slightly lifted to #9195A6 for text on wash, the lightest dark ground. Risk fills use #D33358 / #D73459 on dark grounds, retaining claret while meeting both a 3:1 boundary on the lightest dark wash and 4.5:1 white-label contrast. Local licensed Newsreader, Geist and Geist Mono preserve their supplied Unicode subsets. Historical versions remain in Git.

## Mobile first

Design the smallest useful phone view first, then expand for larger screens.
Start evaluation at 320px and 390px. Prioritize the next useful action, reachable
controls, readable wine identity and clear location. Controls may wrap, expand
into a sheet or use an accessible scroller when the task needs it. Keep ordinary
page content within the viewport. Touch targets stay at least 44px; keyboard
focus and semantics must work without hover, gestures or animation.

## Three starting experiences

- Service: quickly search authorized venue wines, identify the exact bottle and
  location, then open, pour, waste, close or reconcile with explicit receipts.
- Collection: large correctly associated bottle images, easy search, sourced
  prices/rarity/comparisons, and a cellar representation linked to the same
  inventory selection. Retain an accessible 2D view alongside 3D exploration.
- Discovery: meal, occasion and taste lead to understandable candidates and a
  clear seller handoff when real offers are available.

Onboarding asks intent and first task, then selects a reversible starting view.
Presentation preference never grants permission. Switching must retain or
explicitly resolve drafts rather than discard them.

## Motion and components

Favor continuous container transforms, shape morphing, soft spring motion and
subtle squash/stretch, following the owner's Dynamic Island reference. A compact
control can expand into a related panel while preserving context and focus.
Centralize spring and press parameters in the internal component library;
existing parameters are starting values, open to measured refinement.

Reduced motion removes shape travel, spring bounce, perspective and deformation
while preserving content and immediate feedback. Service confirmations must be
immediate and interruptible; animation cannot hide a refusal or lose a draft.

Source useful components from 21st.dev, React Bits and Cult UI. A clickthrough
must actually adopt at least one licensed component or meaningful source mechanism
from a named source, with a source URL, exact revision, source hash, license,
attribution and adaptations recorded. A connection handshake or saved snippet
alone is not adoption. Inspect dependencies, external calls and accessibility
before importing. Grow one internal component system; palette/font/framework
choices are open to this session's direction and scoped dependency review.

## Evidence and consistency

Keep semantic tokens consistent between this YAML and CSS. Contrast checks,
visible focus, touch reachability and reduced-motion behavior remain required.
Color, type scale, density and image proportions may evolve; validate readability
and interaction instead of reinstating old categorical aesthetic bans.

Distinguish missing imagery, unavailable prices, recommendations and synthetic
cellar geometry from real records. Retain rights and source association for
images; do not invent a bottle/vintage photograph or claim a sample shelf is a
scan. Follow the persona and component guides for current behavior and tests.

## Implementation owners

- `src/app/globals.css`: CSS tokens and theme behavior.
- `src/components/terroir-ui/`: shared primitives and motion.
- `docs/design/persona-guidelines.md`: onboarding and experience priorities.
- `docs/design/component-library.md`: reusable interfaces and source intake.
- `docs/research/2026-10-04-component-sources.md`: connection and license evidence.

`check:design` measures contrast and token agreement. Retired palette, typography
and one-row ratchets are no longer design requirements. Engineering, auth, stock,
licensing and honest verification requirements remain in force.

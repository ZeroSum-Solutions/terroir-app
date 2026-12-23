---
version: alpha
name: Terroir v3 — Lit Rack
description: Mobile-first wine experiences for service, collection and discovery, with continuous shape transforms and soft spring motion. Tokens record current implementation defaults and may evolve together.
colors:
  primary: "#151922"
  primary-hover: "#232938"
  accent: "#881532"
  canvas: "#edf0f5"
  surface: "#f9fafc"
  surface-raised: "#f2f4f8"
  surface-sunken: "#e3e7ef"
  wash: "#e7ebf2"
  ink: "#101520"
  ink-soft: "#444e61"
  grey: "#5a6478"
  ink-disabled: "#737d91"
  rule: "#d7dde7"
  rule-strong: "#c3cbd9"
  edge: "#6a7489"
  focus: "#881532"
  seal-ink: "#f9fafc"
  ready: "#007a3d"
  ready-wash: "#e6f5ed"
  ready-ink: "#007a3d"
  hold: "#2a62d4"
  hold-wash: "#e8f0fe"
  hold-ink: "#2a62d4"
  peak-wash: "#e3e7ef"
  peak-ink: "#101520"
  risk-wash: "#feeceb"
  risk-ink: "#c0211c"
  glass: "rgba(249, 250, 252, 0.78)"
  glass-edge: "rgba(16, 21, 32, 0.08)"
  shadow-card: "rgba(15, 20, 32, 0.08)"
  dark-primary: "#f3f5f9"
  dark-primary-hover: "#ffffff"
  dark-accent: "#e87893"
  dark-champagne: "#e87893"
  dark-mark: "#e87893"
  dark-canvas: "#0b0e14"
  dark-surface: "#121620"
  dark-surface-raised: "#191f2d"
  dark-surface-sunken: "#0e121a"
  dark-wash: "#202736"
  dark-ink: "#f1f4f9"
  dark-ink-soft: "#aeb7c7"
  dark-grey: "#919cb0"
  dark-ink-disabled: "#6a7489"
  dark-rule: "#232a3a"
  dark-rule-strong: "#313a4f"
  dark-edge: "#778299"
  dark-focus: "#e87893"
  dark-ready: "#7fcb9b"
  dark-ready-wash: "#14251d"
  dark-ready-ink: "#7fcb9b"
  dark-hold: "#8db8ff"
  dark-hold-wash: "#142038"
  dark-hold-ink: "#8db8ff"
  dark-peak-wash: "#202736"
  dark-peak-ink: "#f1f4f9"
  dark-risk-wash: "#331416"
  dark-risk-ink: "#ff8c88"
  dark-glass: "rgba(18, 22, 32, 0.78)"
  dark-seal-ink: "#0b0e14"
  dark-glass-edge: "rgba(241, 244, 249, 0.12)"
  mark: "#881532"
  lit: "#a31e40"
  risk-fill: "#c0211c"
  risk-fill-hover: "#a11915"
  on-risk: "#ffffff"
  dark-lit: "#e87893"
  dark-risk-fill: "#d6302b"
  dark-risk-fill-hover: "#db3630"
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
  md: "12px"
  lg: "16px"
  card: "24px"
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

The product owner's October 11 selection makes the Lit Rack v3 kit
the implemented visual baseline for the five pilot flows. It supersedes earlier
visual references where they conflict. Retain the October 4 mobile-first,
three-persona and fluid-motion brief.

The YAML above and CSS implement the Prism-inspired Silky Slate Daylight (`#edf0f5`/`#f9fafc`/`#101520`) and Silky Obsidian Slate Nocturne (`#0b0e14`/`#121620`/`#f1f4f9`) palette with Merlot Red as the signature accent through the existing semantic API. Solid obsidian primary actions use primary/seal-ink; crimson is reserved for risk-fill/on-risk. Merlot Red accent/mark/focus (`#881532` Daylight, `#e87893` Nocturne, with `#a31e40` Daylight graphic lit fill) means selected, location, or ambient glow, tuned so every text pair clears 4.5:1 and every UI boundary clears 3:1 across all five grounds. Nocturne risk fills (`#d6302b`/`#db3630`) clear both 3:1 against dark wash and 4.5:1 against white labels. Local licensed Newsreader, Geist and Geist Mono preserve their supplied Unicode subsets. Historical versions remain in Git.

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

## Red Field (trial)

A second look on trial at `/pilot/design/red-field` (sample cellar) and `/pilot/cellar` (live stock). It does not replace the tokens above, which still govern every other screen. Its colours and type live in `src/app/pilot/red-field/red-field.css`, scoped to `[data-look="red-field"]`, and it is always light.

- One red field, one very large number, real bottle photographs. Red is the brand here, so risk is always said in words and never by red alone.
- The red is `#e4290f` and the ink is `#000000`, a shade off the source, so small text on red passes 4.5:1 both ways. `red-field-palette.test.ts` holds that.
- A bottle photograph stands for a wine's colour. Live stock records no colour, so there the bottles are decoration and name no wine. The photographs have a clear ground, so the same bottle keeps its colour on white, red or black.
- When stock records do not settle a count, the screen says so in words. It never shows a guess as a number.
- Sign-in (`/login`) wears this look too: one shelf, one heading, one red button. Its errors are black on white, in a space that is always kept, so nothing moves.
- Ask preview (`/pilot/design/ask`): one bar, and the screen becomes the answer. A question builds one piece from a fixed set (pour, window, count, place, match, rows, words) with one fact and one next move. There is no menu, and ideas appear only while the bar is in use. Every change is shown, confirmed and can be undone until that wine changes again. Focus follows each step, and every sample screen says “Sample wines”.
- Four starting points use the same screen in a different order: serving leads with open bottles, running the program with what is short, collecting with what to open first, and choosing with the dish. Someone serving or choosing never sees cost, and someone choosing changes nothing.
- On Ask and sign-in the calm field covers the screen and red is one accent at a time. The reasoning, from study summaries and not a test of our own: lighter, more relaxing screens feel faster (Gorn et al. 2004); simple, familiar layouts are liked at first sight (Tuch et al. 2012); red reads as exciting (Labrecque and Milne 2012) but as a warning beside a task (Elliot et al. 2007). Check it with real users before treating it as settled.
- Red on the field is 3.6:1, so it is for very large type only.
- The year control replaces the source's pinned scroll: the red fills as the wine ripens.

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

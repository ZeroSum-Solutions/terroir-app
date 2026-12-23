---
version: alpha
name: Terroir — Red Field
description: Mobile-first wine experiences for service, collection and discovery, with continuous shape transforms and soft spring motion. Tokens record current implementation defaults and may evolve together.
colors:
  primary: "#e4290f"
  primary-hover: "#000000"
  accent: "#000000"
  canvas: "#e5e5e2"
  surface: "#ffffff"
  surface-raised: "#f4f4f2"
  surface-sunken: "#dcdcd8"
  wash: "#e5e5e2"
  ink: "#000000"
  ink-soft: "#3d3b3a"
  grey: "#5a5856"
  ink-disabled: "#6b6967"
  rule: "#d2d2ce"
  rule-strong: "#b4b4b0"
  edge: "#737370"
  focus: "#000000"
  seal-ink: "#ffffff"
  ready: "#006b35"
  ready-wash: "#e6f5ed"
  ready-ink: "#006b35"
  hold: "#2457c0"
  hold-wash: "#e8f0fe"
  hold-ink: "#2457c0"
  peak-wash: "#dcdcd8"
  peak-ink: "#000000"
  risk-wash: "#f0a9b4"
  risk-ink: "#000000"
  glass: "rgba(255, 255, 255, 0.82)"
  glass-edge: "rgba(0, 0, 0, 0.06)"
  dark-primary: "#e4290f"
  dark-primary-hover: "#ffffff"
  dark-accent: "#f7f7f4"
  dark-mark: "#f7f7f4"
  dark-canvas: "#0e0d0d"
  dark-surface: "#1a1918"
  dark-surface-raised: "#242321"
  dark-surface-sunken: "#090909"
  dark-wash: "#2a2927"
  dark-ink: "#f7f7f4"
  dark-ink-soft: "#c9c8c4"
  dark-grey: "#a8a6a2"
  dark-ink-disabled: "#8a8884"
  dark-rule: "#2e2d2b"
  dark-rule-strong: "#474541"
  dark-edge: "#8a8884"
  dark-focus: "#ffffff"
  dark-ready: "#7fcb9b"
  dark-ready-wash: "#14251d"
  dark-ready-ink: "#7fcb9b"
  dark-hold: "#8db8ff"
  dark-hold-wash: "#142038"
  dark-hold-ink: "#8db8ff"
  dark-peak-wash: "#2a2927"
  dark-peak-ink: "#f7f7f4"
  dark-risk-wash: "#3a1d22"
  dark-risk-ink: "#f0a9b4"
  dark-glass: "rgba(26, 25, 24, 0.82)"
  dark-seal-ink: "#000000"
  dark-glass-edge: "rgba(247, 247, 244, 0.12)"
  mark: "#000000"
  lit: "#e4290f"
  risk-fill: "#000000"
  risk-fill-hover: "#3d3b3a"
  on-risk: "#ffffff"
  dark-lit: "#e4290f"
  dark-risk-fill: "#f0a9b4"
  dark-risk-fill-hover: "#ffffff"
  dark-on-risk: "#000000"
typography:
  display-family: "Funnel Display, ui-sans-serif, system-ui, sans-serif"
  ui-family: "Host Grotesk, ui-sans-serif, system-ui, sans-serif"
  mono-family: "Host Grotesk, ui-sans-serif, system-ui, sans-serif"
  signature-family: "Funnel Display, ui-sans-serif, system-ui, sans-serif"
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
  tabbar: "72px"
  fab: "56px"
---

# Terroir design direction

Red Field is the look of the whole app. It replaces the earlier look, whose files
are gone; Git keeps them. The source is "Vintry in motion" (Stash House make
`m_e8b2445765fc4bb28c4e54a07cd932ea`, revision 2). Every page names it in
`<meta name="design-source">`.

## The mark

A cellar shelf with a bottle end under it. It also reads as a T. The bar is where
you ask; the red dot is what listens and answers. So the logo and the main control
are one thing: the dot drops in when the app opens, rolls along the shelf while
something is looked up, and settles with one bounce when the answer is there.
`BrandMark` holds these states. The files are raster images. Never redraw the mark
in SVG, CSS shapes or canvas, never recolour the dot, and never move it for
decoration. The name is live text: "Terroir", Funnel Display 800.

## Colour

- The calm field (`#e5e5e2`, dark `#0e0d0d`) covers the screen. White surfaces sit
  on it without shadows. Ink is black.
- Red (`#e4290f`) is one accent at a time: the next move, the dot, or one very
  large figure. Words on red are white in light and black in dark (`seal-ink`),
  both above 4.5:1. Red on the field is 3.6:1, so red text is display size only.
- Red never means a problem. A problem is said in words, black on pink
  (`risk-wash`), with the way out beside it.
- Selected is ink: a black fill with white words (inverted in dark).
- Why: lighter, more relaxing screens feel faster (Gorn et al. 2004); simple,
  familiar layouts are liked at first sight (Tuch et al. 2012); red reads as
  exciting (Labrecque and Milne 2012) but as a warning beside a task (Elliot et al.
  2007). These are study summaries, not a test of our own. Check with real users.

## Type

Funnel Display 800 for titles and figures, set tight. Host Grotesk for the rest,
with tabular figures in lists. A title is six words or fewer.

## One screen, one next move

- The screen answers a question; it is not a menu. Ask builds one piece from a fixed
  set, with one fact and one next move. A piece never invents a number: when records
  do not settle a count, the screen says so in words.
- One red button on a screen. A second choice is quiet. Merge controls rather than
  adding one, and avoid a card inside a card.
- Every change of stock is shown, confirmed and, where the ledger allows it, can be
  undone. Refused, pending and unconfirmed results always stay on the screen.
- Sample screens say "Sample wines". Bottle photographs stand for a wine's colour,
  not for a named bottle. Live stock records no colour, so there they are decoration.

## Mobile first

Design the smallest useful phone view first, then expand. Start at 320px and
390px, and check 320 by 568. Fixed controls never cover the next move. Touch
targets are at least 44px; keyboard focus and semantics work without hover,
gestures or animation. Phones have one floating tab pill; from 1024px it becomes
the sidebar.

## Three people

`docs/design/persona-flows.md` holds each person's needs, flows and taps.

- Service: find the exact bottle and where it is, then open, pour, waste or close.
- Collection: see what I own and where it lies, add a bottle, move a bottle.
- Discovery: a dish, an occasion or a taste leads to a wine that is here now.

A starting view is a preference. It never grants permission. Switching keeps or
explicitly resolves drafts.

## Motion

Things move because something happened: a container grows into its detail, a
bottle fills, the dot rolls while it works. Springs are soft and short, and always
interruptible. Reduced motion removes travel, bounce and deformation and keeps the
feedback. Motion never hides a refusal or loses a draft.

## Evidence and consistency

The YAML above and the CSS stay in step (`check:design` measures contrast and
agreement). Distinguish missing images, unavailable prices, recommendations and
sample data from real records. Record each third-party source in `NOTICE.md`.

## Implementation owners

- `src/app/globals.css`: tokens and themes. `src/app/fonts.css`: the two families.
- `src/app/shell.css`: the app shell and navigation.
- `src/components/terroir-ui/`: shared primitives, motion and the mark.
- `src/app/pilot/red-field/`: large-figure screens and the Ask pieces.
- `src/app/pilot/sample/`: invented wines behind the sample tour.
- `docs/design/persona-guidelines.md`, `docs/design/component-library.md`.

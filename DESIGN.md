---
name: SMART
description: DepEd Junior High School records, grading, attendance, and school-forms system.
colors:
  primary: "oklch(0.696 0.17 162.48)"
  primary-foreground: "oklch(0.985 0 0)"
  secondary: "#34d399"
  accent: "#6ee7b7"
  background: "oklch(0.99 0 0)"
  foreground: "oklch(0.145 0 0)"
  card: "oklch(1 0 0)"
  muted: "oklch(0.97 0 0)"
  muted-foreground: "oklch(0.48 0 0)"
  border: "oklch(0.922 0 0 / 65%)"
  input: "oklch(0.93 0 0)"
  ring: "oklch(0.696 0.17 162.48)"
  destructive: "oklch(0.577 0.245 27.325)"
  sidebar: "oklch(0.99 0 0)"
  ledger-written-work: "#4f46e5"
  ledger-performance-task: "#9333ea"
  ledger-term-assessment: "#d97706"
  ledger-grade: "#059669"
  ledger-aims: "#0e7490"
  dark-background: "oklch(0.145 0 0)"
  dark-card: "oklch(0.205 0 0)"
  dark-muted-foreground: "oklch(0.708 0 0)"
typography:
  display:
    fontFamily: "DM Sans, system-ui, -apple-system, sans-serif"
    fontSize: "clamp(1.875rem, 4vw, 2.5rem)"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "DM Sans, system-ui, -apple-system, sans-serif"
    fontSize: "clamp(1.25rem, 2.5vw, 1.5rem)"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.025em"
  title:
    fontFamily: "DM Sans, system-ui, -apple-system, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.375
    letterSpacing: "-0.025em"
  body:
    fontFamily: "DM Sans, system-ui, -apple-system, sans-serif"
    fontSize: "clamp(16px, 1.25vw - 3.2px, 20.8px)"
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: "-0.011em"
  ui:
    fontFamily: "DM Sans, system-ui, -apple-system, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: "0"
  compact:
    fontFamily: "DM Sans, system-ui, -apple-system, sans-serif"
    fontSize: "0.8rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0"
  micro:
    fontFamily: "DM Sans, system-ui, -apple-system, sans-serif"
    fontSize: "10px"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "0.01em"
  micro-plus:
    fontFamily: "DM Sans, system-ui, -apple-system, sans-serif"
    fontSize: "11px"
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: "0.01em"
  label:
    fontFamily: "DM Sans, system-ui, -apple-system, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0.025em"
  mono:
    fontFamily: "'SF Mono', ui-monospace, Consolas, monospace"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0"
rounded:
  sm: "7.2px"
  md: "9.6px"
  lg: "12px"
  xl: "16.8px"
  "2xl": "21.6px"
  "4xl": "31.2px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  "2xl": "32px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    typography: "{typography.ui}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  button-secondary:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.foreground}"
    typography: "{typography.ui}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  button-outline:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    typography: "{typography.ui}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.foreground}"
    typography: "{typography.ui}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  input:
    backgroundColor: "transparent"
    textColor: "{colors.foreground}"
    typography: "{typography.ui}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.xl}"
    padding: "20px 24px"
  badge:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.muted-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.4xl}"
    height: "20px"
    padding: "0 8px"
---

# Design System: SMART

## Overview

**Creative North Star: "The Green Ledger"**

SMART is a record book that happens to run in a browser. The metaphor is a well-kept school ledger: ruled columns, tabular figures, category inks that never bleed outside their column, and one authoritative accent — the school's own brand colour, emerald by default, synced from EnrollPro — used the way a registrar uses a stamp. It is not a dashboard product. It is an instrument for people who enter the same data every day and are answerable for it.

The system is institutionally understated. Chrome recedes; data holds the contrast. Where a consumer app would add a second accent, a gradient, or an illustration, SMART adds a rule, a tabular column, or a status tint that carries meaning. Density is deliberate: a teacher should see a full section roster without scrolling, and an admin should scan a year's worth of rows without learning a new layout each screen.

Colour is functional before it is decorative. The brand accent marks the primary action, the active navigation item, and positive status — nothing else. The five ledger category inks (Written Work, Performance Task, Term Assessment, Grade, AIMS) are the one sanctioned place where a broader palette appears, because those columns are read positionally, not decoratively. Dark mode is a neutral inversion, not a second brand.

**Key Characteristics:**
- Compact, confident controls: 32px default height, 12px control radius, 1px borders.
- Soft ambient depth: 2–10% black shadows at rest, one emerald glow reserved for a single emphasis surface per view.
- DM Sans throughout, with a fluid base size that scales up on large displays and respects an in-app text-scale preference.
- Category colour confined to the ledger; everything else is brand accent, neutral, or status.
- Dense tabular layouts, semantic tokens only, no raw palette classes.

## Colors

A near-neutral shell with one runtime brand accent and a five-ink ledger palette.

### Primary
- **Ledger Emerald** (`oklch(0.696 0.17 162.48)`): the shipped default of the runtime brand token. Drives primary buttons, active nav, focus rings, positive status, and the single glow shadow. On a branded deployment this value is replaced at boot — treat the hex as a fallback, not an identity.

### Secondary
- **Brand Secondary** (`#34d399`): the second colour in EnrollPro's palette. Used for secondary emphasis, chart series 1–2, and paired accents. Never a standalone background for a large surface.

### Tertiary
- **Brand Accent** (`#6ee7b7`): the third palette colour. The lightest of the three, so it is reserved for tint fills, hover washes, and illustration accents — never for text on a light surface.

### Neutral
- **Paper** (`oklch(0.99 0 0)`): page background in light mode.
- **Pure Card** (`oklch(1 0 0)`): card and popover surfaces, one step above the page.
- **Ledger Ink** (`oklch(0.145 0 0)`): headings and primary text.
- **Quiet Ink** (`oklch(0.48 0 0)`): descriptions, labels, table headers, secondary metadata.
- **Rule Line** (`oklch(0.922 0 0 / 65%)`): borders, dividers, table rules. Deliberately translucent so it settles onto any surface.
- **Muted Fill** (`oklch(0.97 0 0)`): card headers, ghost hover, inset wells, badge backgrounds.

### Ledger Category Inks
- **Written Work — Indigo** (`#4f46e5`): WW column headers, column tint, and WW totals.
- **Performance Task — Violet** (`#9333ea`): PT column headers, tint, and totals.
- **Term Assessment — Amber** (`#d97706`): TA column headers, tint, and totals.
- **Grade — Deep Emerald** (`#059669`): the computed final grade and its column tint. Distinct from brand emerald on purpose — the grade is data, not action.
- **AIMS — Cyan** (`#0e7490`): AIMS-sourced rows and their indicator.

### Named Rules
**The One Ink Rule.** The brand accent covers at most ~10% of any screen. Primary action, active nav, positive status, focus ring. Its rarity is what makes it read as authority.

**The Ledger Tint Rule.** Category colour never escapes its column. WW/PT/TA/Grade/AIMS tints appear only inside ledger tables and their totals — never as a page accent, badge, or card background.

**The Runtime Brand Rule.** EnrollPro owns exactly three brand colours — `primaryColor`, `secondaryColor`, `accentColor`, picked from its `colorScheme.palette`. `ThemeContext` writes them onto `:root` as `--theme-primary`, `--primary`, `--color-primary`, `--primary-foreground`, `--ring`, `--chart-1`, and the `--theme-*-rgb` triplets, then pushes updates over SSE when an admin re-syncs. Every emerald value in this document is the fallback used before that fetch lands. Components must consume `bg-primary` / `text-primary` / `var(--theme-primary)`, never a literal emerald.

**The Three-Token Ceiling.** EnrollPro supplies three colours, not a palette. Do not invent a fourth brand colour, and do not derive a whole tint scale from one of them — derive opacity steps (`color-mix` against `--theme-primary`) instead of new hues.

**The Derived Chrome Rule.** Any tint, wash, or glow is derived from the live brand: `color-mix(in oklab, var(--theme-primary) N%, transparent)`. The fixed emerald tokens that used to exist (`--shadow-emerald`, `--shadow-glow`, `--accent-bg`, `--accent-border`, `--sidebar-*`) were removed in favor of this — do not reintroduce them.

**The Status Is Not Brand Rule.** Success, warning, and error states use their own tokens (`text-emerald-600`, `text-amber-600`, `text-destructive`), never the brand accent. A green button must not double as a "passed" indicator.

## Typography

**Display Font:** DM Sans (with system-ui, -apple-system fallback)
**Body Font:** DM Sans (same stack, variable optical size)
**Label/Mono Font:** SF Mono → ui-monospace → Consolas

**Character:** One humanist-geometric sans carrying the whole product. Tight negative tracking on headings gives it an institutional crispness; the mono face appears only for codes, IDs, and counter readouts, never for prose.

### Hierarchy
- **Display** (700, `clamp(1.875rem, 4vw, 2.5rem)`, 1.25): reserved for auth screens and genuine page heroes. In-app pages override to 24px.
- **Headline** (600, `clamp(1.25rem, 2.5vw, 1.5rem)`, 1.25): section headings and dialog titles.
- **Title** (600, 1rem, 1.375): card titles, table group headers.
- **Body** (400, `clamp(16px, 1.25vw - 3.2px, 20.8px)`, 1.6): all reading text and form values. 15px floor below 640px.
- **UI** (500, 0.875rem, 1.25): button labels, nav items, table cells, input values.
- **Compact** (400, 0.8rem, 1.45): the mobile body step — card metadata, list rows, secondary detail on small screens.
- **Micro** (500, 10px, 1.2): dense ledger cells, mobile stat labels, and the tightest table chrome only.
- **Micro Plus** (500, 11px, 1.3): the ledger's standard cell and column-header step.
- **Label** (500, 0.75rem, 0.025em, uppercase): page subtitles' counterpart in card headers, table column headers, stat labels.
- **Mono** (400, 0.875rem): student IDs, section codes, counters, ledger indices.

### Named Rules
**The Micro Type Rule.** 10px and 11px exist for one job: fitting many columns of tabular data on screen. They are permitted in the class-record ledger, mobile list rows, and stat chrome — never in prose, never in a dialog body, never for a label a user must read cold. Below 10px is a defect, not a step.

**The Two-Size Rule.** Body text renders at the fluid `--base-font-size` multiplied by `--text-scale`. Never hardcode a body `px` size; the accessibility text-scale control must remain effective.

**The Tabular Column Rule.** Every number that sits in a column — grades, totals, counts, ledger cells — uses `font-variant-numeric: tabular-nums`. Proportional figures are a defect in a grade book.

**The Three-Weight Rule.** 400, 500, 600, 700 only. Never `font-black`, never `font-light`. Emphasis in dense UI comes from weight 600 plus colour, not from size jumps.

## Layout

A single full-width shell with no max-width container: the viewport is the page. Content is organised on a 4px base grid, with pages opening at 24px vertical rhythm (`space-y-6`) and tightening to 16px inside card groupings.

The standard page is `PageHeader` → content. `PageHeader` has three variants: `surface` (default, a bordered card with 22px radius), `flat` (a ruled band with bottom border, no fill), and `plain` (no chrome). Use `surface` on landing views, `flat` when the header sits above a full-bleed table, `plain` inside dialogs and drawers.

Density is compact by design. Lists use the `DataTable` system at 10 rows per page by default, with 25/50/100 offered. Tables are full-bleed inside a card with horizontal scroll, never nested in a second card. Touch-only mobile views switch to card-per-row layouts (`MobileClassRecordsView`, `MobileSchedule`) rather than shrinking the desktop table.

Responsive behaviour is breakpoint-light: `sm` (640) for stacking page-header actions, `md` (768) for table density, `lg` (1024) for the sidebar and two-column layouts. Below 1024px, form controls are forced to 16px to prevent iOS zoom.

### Named Rules
**The 6/4 Rule.** Page roots use `space-y-6` (24px). Everything inside a card uses 4px steps (4/8/12/16/20/24). `space-y-8` on a page root is a defect.

**The Compact-by-Default Rule.** A control is 32px tall. A 40px control must earn its height from a touch-only context. Density is a feature, not an oversight.

**The One Scroll Rule.** Long data lives in the table body or the drawer, never in a second nested scroll container.

## Elevation & Depth

Softly lifted. Surfaces sit on the page with a low-opacity ambient shadow and a translucent 1px border; neither alone is enough. Depth increases by one tier only on interaction (hover lift, drag, overlay) or for the single emphasis surface in a view. The system has no hard-edged Material elevation and no flat "border-only" mode — the border and the shadow ship together.

Dark mode does not invert the metaphor: shadows deepen in opacity (20–35% black) while borders drop to 10% white, keeping the same perceptual lift.

### Shadow Vocabulary
- **Hairline** (`0 1px 2px rgba(0,0,0,0.04)`): inputs, chips, inline controls at rest.
- **Resting Card** (`0 2px 8px -3px rgba(0,0,0,0.06), 0 10px 22px -6px rgba(0,0,0,0.04)`): the canonical card shadow.
- **Lifted** (`0 10px 15px -3px rgba(0,0,0,0.06), 0 4px 6px -2px rgba(0,0,0,0.04)`): popovers, dropdowns, sticky headers.
- **Floating** (`0 20px 25px -5px rgba(0,0,0,0.06), 0 10px 10px -5px rgba(0,0,0,0.03)`): dialogs, drawers, command palettes.
- **Overlay** (`0 25px 50px -12px rgba(0,0,0,0.15)`): full-screen modals and the mobile sheet.
- **Emphasis Glow** (`0 0 40px rgba(16,185,129,0.15)`): one surface per view, at most, and only where the brand accent is already present. The literal is the emerald fallback — new code derives it from the live brand instead: `0 0 40px color-mix(in oklab, var(--theme-primary) 15%, transparent)`.

### Named Rules
**The Soft Lift Rule.** Shadows are ambient, never structural. If a surface needs a shadow to be understood, it needs a border instead.

**The One Glow Rule.** The emerald glow may appear exactly once per view. Two glows means neither is an emphasis.

## Shapes

Radius scales with the size of the thing it wraps — a single radius across every surface is the fastest way to make the system read as a template.

Controls (buttons, inputs, small selects) take 12px. Cards take 17px (`--radius-xl` = 1.4 × base). Page-level surfaces and the header card take 22px (`--radius-2xl`). Status pills take full round (31px, `--radius-4xl`). Ledger cells stay square-edged inside the table so columns read as ruled, not boxed.

Borders are 1px and translucent; there is no 2px chrome anywhere. The one exception is functional: a 3px `ring` on `:focus-visible` and on invalid inputs.

### Named Rules
**The Ruled-Not-Boxed Rule.** Data grids are ruled by borders and alignment, not by wrapping each cell in its own rounded card.

**The No-Side-Tab Rule.** A card never carries a thick accent border on one edge. Emphasis comes from the accent inside the card, not a stripe on its perimeter.

## Components

### Buttons
- **Shape:** 12px radius, 32px default height, 14px/500 label, 10px horizontal padding, 24px icon slots.
- **Primary:** `bg-primary` + `text-primary-foreground`. One per view, on the action the page exists for.
- **Hover / Focus:** background drops to 80% opacity on hover; `focus-visible` adds a 3px ring at 50% ring colour; `active` translates 1px down.
- **Secondary:** muted fill, foreground text — for the second action in a pair.
- **Outline:** transparent with a 1px border — for toolbar and filter actions.
- **Ghost:** no chrome until hover — for icon actions and row menus.
- **Destructive:** 10% destructive fill with destructive text — never a solid red button.

### Chips / Badges
- **Style:** 20px tall, full-round, 12px/500 label, muted fill with muted foreground. Program badges use the fixed `--program-*` tokens; unknown programs fall back to a hash on `--program-reg`.
- **State:** status pills carry semantic colour only when the status is the point (locked, finalized, overdue). Otherwise neutral.

### Cards / Containers
- **Corner Style:** 17px.
- **Background:** `bg-card`, one step above the page.
- **Shadow Strategy:** the Resting Card shadow plus a 1px border, always both.
- **Border:** `border-border` (translucent).
- **Internal Padding:** header 24/16, body 24/20, footer 16. `size="sm"` drops to 16/12.

### Inputs / Fields
- **Style:** 32px tall, 12px radius, 1px `border-input`, transparent background, 14px value text.
- **Focus:** border shifts to `ring` plus a 3px ring at 50% — the same treatment as buttons, no glow.
- **Error / Disabled:** invalid adds destructive border and ring; disabled halves opacity and fills with 50% input.
- **Mobile:** 16px text below 1024px, enforced globally.

### Navigation
- **Style:** persistent sidebar, 14px/500 items, 8px vertical padding, 12px radius, muted hover, `bg-sidebar-accent` with emerald text for the active item.
- **Mobile:** bottom tab bar with the same active token; the nav icon pops (180ms) on selection, and is skipped entirely under `prefers-reduced-motion`.

### Ledger Table (signature component)
The class-record ledger is the system's densest surface and the reason the palette exists. Category column groups get their ink on the header, a 15%-opacity tint on the column background, and a matching total cell. Cells are square-edged, tabular-nums, and horizontally scrollable by column group. Read-only states dim the tint rather than the text. No other surface in the product may borrow these colours.

### Data Table
`DataTable` + `TableToolbar` + `TablePagination` + `TableStates`. Header row uses 12px uppercase `tracking-wide` muted labels; cells use 14px foreground. Empty, loading, and error states are mandatory — a table without an empty state is unfinished.

## Do's and Don'ts

### Do:
- **Do** colour with semantic tokens: `bg-primary`, `text-muted-foreground`, `border-border`, `bg-card`.
- **Do** use `var(--ledger-*)` for the class-record ledger and nowhere else.
- **Do** use `tabular-nums` on every column of figures.
- **Do** keep the Micro step (10px) confined to ledger cells and mobile chrome, and treat 11px as its companion.
- **Do** keep page roots at `space-y-6` and card interiors on 4px steps.
- **Do** fill every state: loading, empty, error, disabled, focus, and read-only.
- **Do** use `PageHeader` for every page, and `DataTable` for every standard list.
- **Do** let the accent appear once per view.
- **Do** treat the brand accent as runtime data (`--theme-primary`), never a literal hex in a component.

### Don't:
- **Don't** use raw palette classes for chrome — `text-gray-*`, `text-slate-*`, `text-zinc-*`, `bg-blue-600`.
- **Don't** put a thick accent border on one edge of a rounded card (`border-l-4`) or a 2px accent underline on a rounded header (`border-b-2`).
- **Don't** use gradient text, gradient borders, or neon glows.
- **Don't** introduce purple or violet as a UI accent. Violet exists only as the PT ledger ink.
- **Don't** hardcode emerald for brand chrome. `bg-emerald-500` is correct for a success status and wrong for a primary action, an active tab, or a selected row.
- **Don't** add a fixed emerald token. Derive tints and glows from `var(--theme-primary)` so a rebrand reaches them.
- **Don't** use `font-black` or `font-light`; use 600/700 for emphasis.
- **Don't** apply `tracking-wider` to body copy — uppercase table headers only.
- **Don't** set type below 10px. 9px and 8px labels are defects, not a scale step.
- **Don't** use inline colour styles (`style={{ color }}`), except inside `ThemeContext` where dynamic brand colours require them.
- **Don't** use emoji as interface icons, or decorative icons that carry no state.
- **Don't** nest cards, nest scroll containers, or place a card inside a card inside a dialog.
- **Don't** apply `space-y-8` to page roots.
- **Don't** ship an AI-slop dashboard: no purple gradients, no side-tab accent borders, no generic serif eyebrow, no oversized rounded everything.

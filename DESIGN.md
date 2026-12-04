---
name: Tars
description: Editorial control room for running many AI coding-agent CLIs side by side (direction B). Electron desktop, dark by default.
default-theme: dark
colors:
  dark:
    bg: "#0E0E0D"
    surface: "#161615"
    surface-raised: "#1F1E1C"
    surface-elevated: "#1F1E1C"
    term-bg: "#0A0A09"
    border: "#2A2926"
    border-strong: "#3B3935"
    text-primary: "#F4F2EE"
    text-secondary: "#ABA79F"
    text-muted: "#8A857D"
    accent: "#FF9E42"
    accent-tint: "#2A1C0F"
    accent-ink: "#FFB066"
    on-accent: "#141210"
    scrim: "#000000B3"
    knob: "#141210"
    status-running: "#4CC38A"
    status-waiting: "#E8C547"
    status-error: "#EC625A"
    status-idle: "#8A857D"
  light:
    bg: "#FBFAF7"
    surface: "#F3F0EA"
    surface-raised: "#EAE6DE"
    surface-elevated: "#F3F0EA"
    term-bg: "#F3F0EA"
    border: "#E3DED5"
    border-strong: "#CBC4B8"
    text-primary: "#171614"
    text-secondary: "#55514A"
    text-muted: "#6B665E"
    accent: "#C76A0E"
    accent-tint: "#F8EBDC"
    accent-ink: "#8F4C06"
    on-accent: "#171614"
    scrim: "#17161466"
    knob: "#171614"
    status-running: "#187734"
    status-waiting: "#8D5E00"
    status-error: "#C9212D"
    status-idle: "#6B665E"
typography:
  families:
    ui: Geist
    mono: Geist Mono
    term-mono: JetBrains Mono, Menlo, Monaco, Courier New, monospace
    display: Instrument Serif
  scale: [11.5, 12, 12.5, 13, 13.5, 14.5, 15, 16, 17, 18, 20, 26, 28, 32, 36, 44]
  roles:
    page-title:     { family: ui,      size: 44,   weight: 600, leading: 1.1, tracking: -3% }
    dialog-title:   { family: ui,      size: 32,   weight: 600, leading: 1.1, tracking: -3% }
    page-subtitle:  { family: ui,      size: 17,   weight: 400, leading: 1.4 }
    wordmark:       { family: display, size: 28 }
    splash-wordmark:{ family: display, size: 36 }
    body:           { family: ui,      size: 15,   weight: 400, leading: 1.45 }
    control:        { family: ui,      size: 13.5, weight: 500 }
    label:          { family: ui,      size: 13.5, weight: 500 }
    section-label:  { family: ui,      size: 13,   weight: 500 }
    meta:           { family: mono,    size: 11.5 }
    terminal:       { family: term-mono, size: 13,  weight: 400 }
    value-mono:     { family: mono,    size: 12,   weight: 400 }
rounded:
  control: 0
spacing:
  step: 8
  scale: [2, 4, 6, 8, 10, 12, 14, 16, 20, 24]
  gutters: [16, 24]
layout:
  sidebar-width: 264
  header-padding: [0, 0, 32, 0]   # no fixed height since B
  content-padding: [52, 64, 40, 56]
  pane-gap: 8
  control-height-small: 32
  control-height-standard: 40
  control-height-ask: 44
components:
  button-primary:
    height: 40
    background: "{accent}"
    text: "{on-accent}"
    border: "1px solid {accent}"
  button-secondary:
    height: 40
    background: transparent
    text: "{text-primary}"
    border: "1px solid {border-strong}"
  button-ghost:
    height: 40
    background: transparent
    text: "{text-secondary}"
    border: 1px solid transparent
  button-danger:
    height: 40
    background: transparent
    text: "{status-error}"
    border: "1px solid {status-error}"
  field:
    height: 40
    background: "{bg}"
    border: "1px solid {border-strong}"
    focus-border: "{accent}"
    text: 15
  field-read-only:
    background: "{surface}"
    border: "1px solid {border-strong}"
    focus-border: "{accent}"
    text: "{text-secondary}"
    cursor: default
  chip:
    height: 40
    border: "1px solid {border}"
    active-background: "{accent-tint}"
    active-text: "{accent-ink}"
  nav-item-active:
    background: "{accent} @ 20%"
    text: "{accent}"
  tab-active:
    background: "{surface}"
    text: "{text-primary}"
  segmented-active:
    height: 36
    background: "{surface-raised}"
  toggle:
    track: 46x26
    knob: 18x18
    on-track: "{accent}"
    on-knob: "{on-accent}"
    off-track: "{surface-raised}"
    off-border: "1px solid {border-strong}"
    off-knob: "{text-muted}"
  card:
    background: "{surface}"
    border: "1px solid {border}"
    rounded: 0
    shadow: none
  terminal-pane:
    header: "{surface}"
    body: "{term-bg}"
    border: "1px solid {border}"
  status-dot:
    size: 7
    shape: square
  agent-mark:
    grid: 4x4, the left half drawn from the agent's name, the right half mirrored
    sizes: [16, 24]
    square: "3 at 16, 5 at 24, gaps of 1"
    lit: "{text-secondary}"
    lit-orchestrator: "{accent}"
    unlit: "{surface-raised}"
  brand-mark:
    size: 10
    shape: square
    color: "{accent}"
  modal:
    scrim: "{scrim}"
    panel: "{surface}"
    border: "1px solid {border-strong}"
    padding: [36, 40, 32, 40]
    top: 70
---

## Overview

Tars runs twenty agents at once. The screen is a wall of live terminals, agents,
costs and diffs, and the interface's whole job is to get out of the way of that
data. Direction B, editorial (JeanBrasse's choice of 2026-12-04, drawn as the
`B · …` frames of `design/modern-a.pen`, its variables `b-*`): square
corners everywhere, no shadows, no gradients, large type, air between blocks,
and colour reserved for what means something: an agent's state, the current
item, the one control you are meant to press.

Depth is done with value, not elevation. Three warm greys stack in dark
(`bg` → `surface` → `surface-raised`), and a list separates its items with a
hairline above each rather than a box around it. A box is kept for what you act
on: an ask, a board card, a code to scan, a field, a dialog.

Three families, three jobs. **Geist** is the interface. **Geist Mono** is for
anything the machine wrote: branch names, paths, model ids, versions, times,
token counts, and an agent's state. **Instrument Serif** carries the wordmark and
nothing else. The terminal is the one exception: xterm is handed its own
monospace stack directly.

Dark is the launch default (`<html class="dark">` in `src/app/layout.tsx`, with
an inline script that reads `localStorage['tars-theme']` before first paint so a
cold start never flashes white). Light is a full peer, not a tint: every token
has a light value, and both are checked against the same contrast floor.

## Colors

The tokens live in `src/app/globals.css`: light on `:root`, dark on `.dark`,
re-exported to Tailwind through `@theme inline`.

| Token | Dark | Light | CSS variable(s) | Used for |
|---|---|---|---|---|
| `bg` | `#0E0E0D` | `#FBFAF7` | `--background`, `--bg-primary`, `--input` | The page, a field's fill |
| `surface` | `#161615` | `#F3F0EA` | `--card`, `--popover`, `--bg-secondary`, `--bg-elevated` | Cards, menus, dialogs, the composer, a terminal's head |
| `surface-raised` | `#1F1E1C` | `#EAE6DE` | `--secondary`, `--muted`, `--bg-tertiary` | The chosen segment, an off toggle, hover |
| `term-bg` | `#0A0A09` | `#F3F0EA` | `--term-bg` | The terminal, a command to approve |
| `border` | `#2A2926` | `#E3DED5` | `--border`, `--border-primary` | Hairlines |
| `border-strong` | `#3B3935` | `#CBC4B8` | `--border-accent` | Outline buttons, fields, dialogs, the scrollbar thumb |
| `text-primary` | `#F4F2EE` | `#171614` | `--foreground`, `--text-primary` | Titles, values, active labels |
| `text-secondary` | `#ABA79F` | `#55514A` | `--muted-foreground`, `--text-secondary` | The sentence under a title, inactive labels |
| `text-muted` | `#8A857D` | `#6B665E` | `--text-muted` | Meta, times, section labels |
| `accent` | `#FF9E42` | `#C76A0E` | `--primary`, `--accent`, `--ring`, `--info` | The mark, the primary button, the focus ring |
| `accent-tint` | `#2A1C0F` | `#F8EBDC` | `--accent-dim` | The current page or chat, an ask, a chosen chip: opaque |
| `accent-ink` | `#FFB066` | `#8F4C06` | `--accent-ink` | Text and icons on the tint |
| `on-accent` | `#141210` | `#171614` | `--primary-foreground`, `--knob` | Text on an accent fill, the toggle's knob when on |
| `scrim` | `#000000` @ 70% | `#171614` @ 40% | `--scrim` | Behind a dialog or a card of More |
| `status-running` | `#4CC38A` | `#187734` | `--success` | Agent working |
| `status-waiting` | `#E8C547` | `#8D5E00` | `--warning` | Agent asking, waiting |
| `status-error` | `#EC625A` | `#C9212D` | `--danger`, `--destructive` | Agent failed, destructive action |
| `status-idle` | `#8A857D` | `#6B665E` | `--color-status-idle` → `--text-muted` | Agent spawned, doing nothing, or stopped |

The accent does not change in dark. The tint is opaque, so text on it measures
the same over any background.

### Contrast, measured

Every ratio below is computed from the shipped hex values. AA (4.5:1) is the
floor for body and control text.

**Dark**: text on `bg` / `surface` / `surface-raised` / `term-bg`:

| Colour | `#0E0E0D` | `#161615` | `#1F1E1C` | `#0A0A09` |
|---|---|---|---|---|
| `text-primary` | 17.27 | 16.20 | 14.90 | 17.71 |
| `text-secondary` | 8.06 | 7.55 | 6.95 | 8.26 |
| `text-muted` | 5.27 | 4.94 | 4.55 | 5.41 |
| `accent` | 9.40 | 8.81 | 8.11 | 9.64 |
| `status-running` | 8.72 | 8.17 | 7.52 | 8.94 |
| `status-waiting` | 11.50 | 10.79 | 9.92 | 11.80 |
| `status-error` | 5.94 | 5.57 | 5.12 | 6.09 |

**Light**: text on `bg` / `surface` / `surface-raised`:

| Colour | `#FBFAF7` | `#F3F0EA` | `#EAE6DE` |
|---|---|---|---|
| `text-primary` | 17.32 | 15.90 | 14.53 |
| `text-secondary` | 7.56 | 6.94 | 6.34 |
| `text-muted` | 5.46 | 5.01 | 4.58 |
| `accent` | 3.66 | 3.36 | 3.07 |
| `status-running` | 5.40 | 4.95 | 4.53 |
| `status-waiting` | 5.39 | 4.95 | 4.52 |
| `status-error` | 5.38 | 4.94 | 4.51 |

Fills, and what the light theme has to respect:

- `on-accent` on `accent`: **9.10:1** dark, **4.73:1** light.
- `accent-ink` on `accent-tint`: **9.17:1** dark, **5.59:1** light;
  `text-primary` on the tint 14.77 and 15.42.
- **Light `accent` never carries body text.** 3.66:1 on `bg` clears the 3:1
  large-text threshold and nothing else. In light it is a fill, a border, and a
  figure of 24px or more; text on the tint is `accent-ink`.
- **A state word clears AA wherever it sits.** `StatusBadge` paints the word
  alone, on a card (`surface`) or a raised row, so the light states are a little
  darker than B's first values: `#1A7F37`, `#9A6700` and `#CF222E` measured 4.08,
  3.91 and 4.30 on `surface-raised`; `#187734`, `#8D5E00` and `#C9212D` measure
  4.53, 4.52 and 4.51 there (the Audit of #755, M1).
- **The chosen segment is told apart by its fill and its ink, not by a line.**
  B draws it on `surface-raised` with no stroke (`B · The pieces`, segmented):
  raised against `bg` is 1.19:1 light and 1.16 dark, where the same fill with the
  strong line measured 1.84 and 1.65. Its label turns from `text-secondary` to
  `text-primary`, which carries the state with it. Neither reaches 3:1; it is
  written down so it is known, not found.
- **The strong line is not a boundary by contrast**: `border-strong` is 1.68:1 on
  `bg` dark and 1.66 light, as the line it replaced was. A field is told apart by
  its label above it, never by its outline alone.
- Light `text-muted` was `#736E66` in the first sketch of B: 4.45:1 on
  `surface`, under AA, so it is `#6B665E`.

## Typography

The scale, in px: **11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15, 16, 17, 18, 20, 26,
28, 32, 34, 36, 44**, the one `design/modern-a.pen` (#746) draws, and no other. The older steps (9 to 11, 24, 40) stay in `@theme` while the
screens still using them move to B, screen by screen; nothing new goes under 11.5.

| Size | Family | Where |
|---|---|---|
| 44 | ui 600, -3% | Page title (`PageHeader`) |
| 36 | ui 600, -3% | A thread's title |
| 36 | display | Splash wordmark |
| 34 | ui 600, -3% | A phone screen's title (the mobile app) |
| 32 | ui 600, -3% | Dialog title (`DialogShell`) |
| 28 | display | Sidebar wordmark |
| 18 | ui 500 or 600 | A title inside a page: 600 for an ask, 500 for a setting |
| 17 | ui | The sentence under a page title, in `text-secondary` |
| 16 | ui | The sentence under a dialog title |
| 15 | ui | Body default (`body { font-size: 15px; line-height: 1.45 }`), a field's value |
| 14.5 | ui | A chip, a segmented option, a chat's title in the sidebar |
| 14 | ui | Snoozed and Settled, at the sidebar's foot |
| 13.5 | ui 500 | A standard or ask button, a field's label |
| 13 | ui 500 | A small button, a section label in `text-muted`, sentence case |
| 13 | term-mono | Terminal (`xterm` `fontSize: 13`) |
| 11.5 to 12.5 | mono | Meta: times, paths, models, an agent's state |

`Geist`, `Geist Mono` and `Instrument Serif` are pulled through
`next/font/google` in `src/app/layout.tsx` and self-hosted at build time, so
there is no runtime request to Google and the app types correctly offline, on
macOS, Windows and Linux alike. They bind to `--font-sans-loaded` /
`--font-mono-loaded` / `--font-serif-loaded`, which `@theme inline` maps to
`--font-sans` / `--font-mono` / `--font-serif`.

Serif is applied only through `.font-serif`: headings default to the UI family.
Body copy runs no extra tracking. `td`, `th`, `code` and `pre` get
`font-variant-numeric: tabular-nums`, so a column of costs or token counts never
jitters as it updates.

## Layout & Spacing

The shell is NewShell, the only one since 2.1.0 (JeanBrasse, 26/11), and it is
identical on every page. Since direction B it is the `Sidebar` of every `B · …`
frame in `design/modern-a.pen`, #719's navigation: the chats on top, the pages as
icons at the foot. `Shell · <page> card` still draws a page of More. The classic
shell (a 216 sidebar listing every page) is gone; its frames wait in the retired
area of `tars-redesign.pen`.

- **Sidebar: 264px, fixed, no collapse** (`NewShell/NewSidebar.tsx`). `bg`
  fill, no edge: the main column's gutter separates them. Padded `24` on top and
  `12` on the sides, its parts `16` apart. From the top: the brand row, 36 tall
  (the 15px mark, the wordmark in Instrument Serif 28, then Add a project and New
  chat, two 32 icon buttons), which is also a window drag region; Search chats, a
  40 field on `surface` with its `/` hint, which `/` focuses from anywhere but a
  field or a terminal; the chats, which take the height left and scroll in it:
  Pinned, Tars first, then each project under a 36 head (folder icon, its name
  13.5/600, a link to the project's page, and its count), each chat a 54 row (a
  7px state square, the title at 14.5, its state word or its age on the right, a
  mono line under it, indented 17, naming its CLI, model and branch); Snoozed and
  Settled fold at the foot, 32 rows. The update row while there is one to
  install. Then the foot, 60 tall over a `border` hairline: Home, Workspace (the
  terminals grid), Kanban, Schedules and More, a spacer, then Settings, each a 36
  icon named by a tooltip on hover (28 tall, `raised`, `border-accent` edge, 13
  text). The current page is a box: the tint under its `accent-ink` icon. More
  carries a small accent square while What's New has an entry not yet read, and
  its menu opens above it, Projects first. Settings stays a card.
- **The drag strip**: 28 tall across the sidebar's width (`window-drag`, the macOS
  traffic lights' column). On Windows, `WindowsCaption` adds its band up to the
  native buttons (32 tall, `Shell · Windows caption`) and makes the page header a
  drag region, its controls excepted.
- **Header.** `ui/PageHeader`: the title in Geist 44/600 at -3%, the sentence at
  17 in `text-secondary` 10 below it saying what the screen is for, and the
  page's actions aligned to its foot on the right, ending `pb-8` (32). It has no
  fixed height; the top gutter is the main column's.
- **Main column: margin-left 264, padding 52 top, 64 right, 40 bottom, 56 left**
  (`ml-[264px] pt-[52px] pr-16 pb-10 pl-14`, `NewShell.tsx`). So the left edge
  of content is x=320: 264 + 56. The window's minimum width is 1200, so the
  column is never under 816 and there is no mobile layout. A page that fills the
  window (a chat, the terminals grid) takes its height as `100vh - 92`, the two
  vertical gutters.
- **A page of More is a card** above the app (`NewShell/PageCard.tsx`): over the
  `scrim`, `min(1080, viewport - 64)` wide and `viewport - 128` tall, `surface`
  fill, `border-accent` edge. Its head, padded `22` on the left and `14` on the
  right, top and bottom, carries the page's icon, its name in 22px serif, `esc`
  and a 26px close square; its body scrolls, padded `18` on top, `26` on the
  sides, `22` at the bottom, and its page drops the title the head repeats
  (`ui/CardTitle`), keeping its subtitle and actions.
- **Status bar** at the foot of the terminal grid, not the content column
  (`TerminalsView/components/StatusBar.tsx`): the agent count and the per-state
  counts (running, waiting, idle, error) on the left, the total output-line
  count on the right. No branch, no spend, no tokens, no gateway.

The spacing step is **8**: the terminal grid's gap is 8, and card grids and
section stacks are multiples of it. Inside a component the steps are 2, 4, 6, 8,
10, 12, 14, 16, 20, 24. The shell's gutters, 52, 64, 40 and 56, are B's, the same
on every page. The header has no fixed height since B: a 44 title, 10, a 17
sentence, then 32.

Control heights are **32 (small)**, **40 (standard)** and **44 (the answer to
an ask)**; a segmented option is 36, or 40 beside a 40 control. A padding-driven
height drifts with its content (an icon makes a button taller than the word
beside it) so `ui/Button` and `ui/Field` both hard-code `h-8` / `h-10` / `h-11`
and a field sits flush with the button next to it. Controls still sized by hand
at 26 outside `ui/` move to these heights with their screens.

## Components

Everything that defines raw appearance is meant to live in `src/components/ui/`.
That is the rule `scripts/design-lint.mjs` protects: it reads the `.ts`, `.tsx`
and `.css` files under `src/` for banned styling and excludes two paths,
`src/components/ui/` and `src/app/icon.tsx`. The hex rule excludes one more,
`src/app/globals.css`, where the colours are named.

The migration behind the rule has moved since this paragraph said two files
imported a primitive. Measured on 2026-09-18: 83 files outside `ui/` import from
it, `Button` in 52 of them, `BrandSpinner` in 19, `Dropdown` in 17, `PageHeader`
in 12, and `MetaChip`, `LoadingState` and `StatusBadge` in the rest. The
`Toggle` primitive still lives at `src/components/Settings/Toggle.tsx`, outside
`ui/`. Read this section as the target it still is, not as an inventory of what
every screen does today.

### Buttons: `ui/Button`
Four variants, four sizes, nothing else: `sm` 32px tall, `md` 40px, `lg` 44px
for the answer to an ask (Allow once, Decline), and `icon`, the small height
made square (32 by 32, no padding) for a glyph or a figure alone. `primary` is
an accent fill with `on-accent` text; `secondary` is an outline in
`border-strong` on no fill; `ghost` is `text-secondary` with a transparent
border; `danger` is red text in a red outline, no fill. Every variant carries a
border (transparent or of its own fill where it should not show) because a fill
with no border renders 2px shorter than the outlined button beside it. Labels
are 13 (`sm`) or 13.5, weight 500. Frame: `B · pieces`, its buttons.

### Fields: `ui/Field`
`Label`, `Input`, `PasswordInput`, `Select`, `Textarea` and `FieldError`. 40px
tall (32 `compact`, in dense tables), the page's own `bg` as fill, a 1px
`border-strong` outline, the value at 15, `border-strong` → `accent` on focus.
The label sits 8 above, 13.5/500 in `text-secondary`. Pass `error` and the
border goes `danger`; pair it with a `FieldError` caption (one short 12.5px line
of red text under the field), never a tooltip. Disabled is the browser's own
state at 40% opacity. Read-only (`readOnly` on `Input`, `PasswordInput` or
`Textarea`) reads as read-only: the `surface` fill, the value in
`text-secondary` and the default cursor; the text stays selectable, and on focus
it takes the accent border like any field. `Select` never takes it, since the
browser matches `:read-only` on it. Frame: `B · pieces`, its fields.

### Chips: `ui/Chip`
A 40px box in the hairline, its label at 14.5 in `text-secondary`; the chosen
one is the tint, its label in `accent-ink` at 500, a box and never a rule.
`MetaChip`, the read-only provider, model and branch under a card, stays a
label on the raised fill in 11.5 mono. Frame: `B · New agent`, the CLI chips.

### Dropdown: `ui/Dropdown`
The themed replacement for `<select>`. A native select renders its popup through
the OS and ignores the palette entirely, so every model picker looked like a
stock macOS menu; this draws the list itself on `surface` with a `border`, a
lucide `check` on the selected row, and an optional right-aligned hint (price
per million, model id). Closes on outside mousedown and on Escape. The panel is
as wide as its own content, at least as wide as the trigger and at most 24rem:
sized to the trigger alone it left the model picker in a team's member grid too
narrow to read a model name in, and uncapped a long label would widen the page.
Its trigger is the same box as `ui/Field` (`B · New agent`): 40 tall, or 32 in a
dense row (`size="sm"`), on `bg` in the strong line, the primary edge while open,
its chevron 16 (14 when small).

### Pager: `ui/Pager`
Under a table that holds more rows than a page: the rows a page (a small
`Dropdown`, 32px, the height of its page buttons), which rows show and of how many (`6 to 10 of 23`, `all 7` when one page
holds them), and the pages, `icon` buttons, the one shown a box (`active`:
`surface-raised` and `border-strong`), never an underline. Past seven pages, the
first, the last, the one shown and its neighbours, a gap between. Narrower than
520px (a container query on the pager itself), previous, `2 / 5` and next. The
words and the pages come from `src/lib/pager.ts`; the pager only draws them.
Frames `Usage · pages · five rows a card`, `· states`, `· narrowest window`.

### Tabs and the segmented control
Project tabs on the Dashboard: the active tab is a `surface` box against the
`bg` strip. `ui/Button`'s `active` prop is the segmented cell: the cell lifts to
`surface-raised` on a transparent border, never an accent fill.
`ui/SegmentedControl` draws the options as words 2px apart at 14.5, 36 tall (40
beside a 40 control), the chosen one on `surface-raised` in `text-primary`, the
others in `text-secondary` (`segmented` in `B · pieces`). The seven layout presets (`single 2-col 2-row 2x2 3x2 3x3 focus`, in
`TerminalsView/constants.ts`) are offered nowhere: `LayoutPresetSelector.tsx`,
their chevron dropdown, is rendered by no page. A project's board follows its
agent count, a custom tab its own preset, and a project's board with its
orchestrator and another agent opens in the orchestrator layout, its header's
`Orchestrator | Equal grid` switch the app's `ui/SegmentedControl`
(`Dashboard · orchestrator layout`). And there is no
`Dark Light System` picker anywhere: Settings, Preferences opens on Appearance,
a `Dark | Light` segmented control for the window (`Shell · Settings card ·
Preferences, appearance`), and `Settings/TerminalSection.tsx` offers two cards for
the *terminal* theme, dark and light. Where state is shown, it is the box. There is no
underline and no bar.

### Sortable table headers
`ui/SortHeader`, on the Usage page's agent table (`Usage · cost per agent`, its
`col header states`): the column's name in the header's 10px capitals on a
26px button that overhangs its column by its own 6px padding, so the name stays
in line with the values under it. Sorted, it is the selected cell's box,
`surface-raised` and `border-strong`, with a 12px lucide `arrow-down` (figures
highest first, words Z to A) or `arrow-up` (figures lowest first, words A to Z,
which a word column's first click gives), before the name over a column of
figures and after it over a column of words. Not sorted, no box, and the name lifts to
`text-primary` on hover. The `th` says `aria-sort`; the focus ring is the
global one.

### Toggle
A 46×26 track with an 18×18 square knob 4px in. On: `accent` track and border,
an `on-accent` knob, knob right. Off: `surface-raised` track in a
`border-strong` outline, a `text-muted` knob, knob left. Square, like
everything else. It lives at `src/components/Settings/Toggle.tsx`, outside
`ui/`. Frame: `B · pieces`, its toggles.

### Cards and panels
`surface` fill, 1px `border`, square, no shadow. An agent card
(`AgentList/AgentManagementCard`) is: the agent's mark at 16, its name, and the
status as a word in its tone, right-aligned; one line of task text, or the error
reason in red, or for a stopped agent who stopped it, when and why in
`text-secondary`; provider, model and branch as plain mono words, `claude · opus 5 ·
main`; then the four word buttons, open, stop or start, edit, delete. Frames:
`Agents · dark`, `Agent stopped · who and why`.

### Terminal panes
A 32px `surface` header (`TerminalsView/components/TerminalPanelHeader`): the
agent's mark at 16, its name, its branch (or, in error, the reason in red, and
stopped, who stopped it, when and why in `text-secondary`), then
right of the gap the status as a word in its tone and `provider · model` in
mono, start or stop, a 26px fullscreen button (lucide `maximize-2`, and
`minimize-2` while the pane fills the window), and the `···` menu with clear,
and remove outside fullscreen. No word names the pane's view: it has one, its
session (JeanBrasse, 13/10). Frames: `Dashboard · dark`, `Agent error · reason`,
`Panel header · fullscreen`, `Agent stopped · who and why`. xterm gets its palette
as a JS object rather than from CSS variables, and there are two of them:
`src/components/Terminal.tsx` draws on `#0D0B08`, while `TERMINAL_THEME` in
`src/components/AgentWorld/constants.ts` (re-exported by `TerminalsView`) draws
on `#1a1a2e` and `TERMINAL_THEME_LIGHT` on `#FFFFFF`. It is the one surface the
tokens don't reach, and the one place the pre-fork teal (`#3D9B94`) survives.

### Status dots and badges: `ui/StatusBadge`
A state is a 7px **square** in its colour, `StatusSquare`, or the word itself in
that colour in 11.5 mono, `StatusBadge`: no fill, no border, no pill. Four tones, running,
waiting, error and idle, with the older five names folded onto them. The square
marks rooms, notices and the menus that pick an agent as a target (the room's
recipients, Add agent), where the state decides the pick. A row about an agent
itself leads with its agent mark instead and writes the state as the word.
`StatusDot`, a 6px circle, is deprecated and the only round shape left.

### Agent mark: `ui/AgentMark`
Every agent has a mark: a 4×4 grid of squares, the Tars mark one size down,
drawn from its name by `src/lib/agent-mark.ts`. The left two columns take 8
bits of a hash of the name, stirred until 3 to 6 are lit, and the right two
mirror them, so the same name draws the same mark on every screen and every
machine, and a renamed agent gets a new one. Lit squares are `text-secondary`,
or the `accent` for the orchestrator (the role, never the name); unlit ones
are `surface-raised`. Two sizes, in whole pixels: 16 (squares of 3, gaps of 1)
in cards, panel headers, the Chat's team and fleet and each New team member; 24
(squares of 5) in the agent window's header and beside New agent's name field,
where it redraws as the name is typed. It is hidden from assistive tech: the
name beside it is what is read.

It replaced the emoji faces and the character picker (JeanBrasse's choice, 2026-09-23,
option C of the identity board). The `character` field stays in an agent's
data and nothing draws it. With it went the coloured provider badges: where a
provider is a fact about an agent, it is a plain mono word in `text-muted`,
`claude · opus 5 · main`. Its 8 free squares allow 210 marks, so two agents of
a large fleet can share one; the name beside it is what tells them apart.
Frame: `Agent mark`.

### Modals
`ui/DialogShell`: the full-bleed `scrim`, then a square `surface` panel in a
`border-strong` outline, 70 from the top of the window and as tall as its
content. Padding 36 on top, 40 on the sides, 32 at the foot, and 26 of air
between the head, the body and the foot, with no rule between them. Head: the
title in Geist 32/600 at -3%, the sentence at 16 in `text-secondary`. Foot:
the secondary action on the left, cancel then the forward action on the right,
the primary last, 10 apart. Frame: `B · New agent`.

### Loading: `ui/Loading`
Three stages, because a spinner that shows for 200ms is a flash and one that
spins for eight seconds says nothing:

1. **Under 400ms: nothing.** No spinner, no flash.
2. **400ms-3s: the mark filling.** `BrandSpinner`, the 4×4 grid whose squares
   light one by one, 30px, over one line saying what is loading. Grey skeleton
   rows are gone: in a centring container they collapsed into a column of small
   grey squares that did not read as Tars. A wait inside a row takes the mark at
   26px, where the row's control would sit.
3. **Past 3s: name what is slow.** The mark at 24px, one line saying what is
   being waited on (`Still reading the Hermes gateway…`), the endpoint and
   elapsed seconds in 10.5px mono, and a Cancel button.

Every wait goes through this: `LoadingState` for the ladder, `LoadingPanel` for
a panel given over to waiting at once. None is a bare `Loading…` line, and no
list says it is empty before its first read has answered. Frame: `Loading states`.

The launch sequence uses the same vocabulary: the 4×4 `SquareGrid` fills through
three steps (reading your projects, detecting providers, connecting to Hermes),
then the wordmark fades in. The steps advance on fixed `setTimeout` timers
260ms apart (the main process reports nothing) so it is reassurance, not
progress.

## Do's and Don'ts

- **Don't use an accent rule.** Never a 2px orange bar to the left of, or under,
  an active item. Active state is carried by the *box*: an `accent-dim` fill for
  nav and menu rows, or `surface` + `border` for tabs and segmented cells. The
  label of an active nav item should stay `text-primary`: measured off the frames,
  the active and inactive rows differ only by fill and by `text-primary` vs
  `text-secondary`. `NewShell/NewSidebar.tsx` reads right: its current page is an
  `accent-dim` box under an `accent-ink` icon, its current chat the same tint
  under an `accent-ink` title, and
  `Dropdown` marks its row at `bg-primary/10` with `bg-primary/5` on hover. Never
  an orange label on an accent fill: in light it fails contrast. Orange rules and
  orange labels are AI design slop.
- **Don't use `>_` as a mark.** The mark is an orange **square**. Loaders and the
  app icon are a 4×4 grid of them that fills. `src/components/Brand.tsx` is the
  single source of the identity: rebranding is editing that file and the OS icon,
  nothing else.
- **Don't add a shadow.** `scripts/design-lint.mjs` fails on `shadow-sm|md|lg|xl|2xl`,
  and `globals.css` neutralises anything matching `[class*="shadow-"]` with
  `box-shadow: none !important`. The pre-fork Dorothy utilities `.card-hover`,
  `.card-accent`, `.hover-lift` and `.shadow-elevated`, with its teal and its warm
  brown shadow, left `globals.css` on 2026-08-23 (a337e7a). Not to be revived.
- **Don't use a gradient.** Lint fails on `bg-gradient`.
- **Don't set a radius inline.** Lint fails on `style={{ borderRadius`. Radius
  comes from the theme: 2px on buttons, inputs, selects, and every `.rounded-*`
  class the app still carries. `rounded-full` is meant to survive only on dots and
  avatars under 12px, and it has not held: the agent card's status pill
  (`AgentCard.tsx:118`), the sidebar's 20px badge counters and the New-agent step
  circles are all round today. Each is a bug, not a precedent.
- **Don't write a hex colour out.** Lint fails on `#` followed by 3, 4, 6 or 8
  hex digits anywhere but `src/app/globals.css`, where the tokens are defined,
  and `src/components/ui/`. The tree has none left: `src/lib/terminal-theme.ts`
  reads xterm's palette off the tokens through a probe element, and the vendor
  marks, whose white glyph is knocked out of a coloured square, live in
  `src/components/ui/ProviderBadge.tsx`.
- **Don't use a raw Tailwind palette colour.** Lint fails on
  `(text|bg|border)-(red|green|blue|amber|purple|cyan|yellow|orange|zinc|slate|gray)-[0-9]`.
  Use the tokens. Tailwind's `cyan-*` scale is remapped to the tangerine ramp in
  `@theme inline` precisely so old teal classes degrade into the brand instead of
  into a wrong colour.
- **Don't animate for decoration.** Lint fails on `animate-ping`. The intended vocabulary is
  `fade-in`, `slide-up`, `square-pulse`, and 150ms colour transitions on
  interactive elements, and the tree does not keep to it: `animate-spin` occurs
  100 times and `animate-pulse` 13, against one `animate-fade-in` and one
  `animate-slide-up`, and `globals.css` carries a `pulse-subtle` keyframe nothing
  uses.
- **Do define appearance only in `src/components/ui/`.** Everything else should
  compose those primitives; today two files do, and closing that gap is the
  standing job. Run `npm run lint:design` before you push.
- **Do give every data surface all five states**: loading (the three-stage
  ladder), empty, error, needs-sign-in, permission-denied.
- **Do keep the focus ring.** `*:focus-visible` is `2px solid var(--primary)` at
  `outline-offset: 2px`, on both themes. Removing an outline without replacing it
  is not a style choice.
- **Do check both themes.** A token has two values or it isn't a token. The theme
  class is toggled on `<html>`; nothing reads a media query.

## Iconography

[lucide](https://lucide.dev) (`lucide-react`), at 12px (`w-3 h-3`) in dense
controls and 16px (`w-4 h-4`) at standard size: 204 and 267 occurrences, the two
that carry the app. The sidebar's rows take 14px (`w-3.5 h-3.5`); a third size
leaked in and stayed, 20px (`w-5 h-5`), the agent-card status glyphs. Default
stroke, coloured with `text-secondary` or `text-muted` and lifting to
`text-primary` on hover. Used in the frames: `chevron-down` (dropdowns), `check`
(selected row), `x` (a card's close), `download` / `external-link` /
`rotate-cw` (updater), `loader-2`, which is meant to be updater-only, the app's
own waiting state being the square pulse, but is imported by 49 files today,
including `AgentList/AgentCard.tsx`, where it is the running-agent spinner.

**The grey squares in the Pencil exports are placeholders, not a specification.**
Every sidebar entry, settings group, menu row and provider row in
`design/exports/` shows a flat grey square where an icon belongs. They stand for
"an icon goes here"; they are not squares-as-icons and they are not the brand
mark. Pick the lucide glyph that names the thing.

Provider marks are the exception: Claude, Codex, Gemini, Grok and the rest keep
their own logos where a provider is chosen, New agent's provider cards, Settings
and Usage. Where a provider is a fact about an agent, it is a plain word (see
Agent mark). `src/components/ui/ProviderBadge.tsx` renders the logos from one
registry (`src/lib/providers.ts`) at 14px (`w-3.5 h-3.5`): most as inline SVG
on `currentColor` so they inherit the row's text colour, a few as bitmap assets
from `public/` where the vendor mark is not reducible to a single path.

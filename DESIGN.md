---
name: Tars
description: Editorial control room for running many AI coding-agent CLIs side by side (direction B). Electron desktop, dark by default.
default-theme: dark
colors:
  dark:
    bg: "#0E0E0D"
    surface: "#161615"
    surface-raised: "#1F1E1C"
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
    status-running: "#4CC38A"
    status-waiting: "#E8C547"
    status-error: "#EC625A"
    status-idle: "#8A857D"
  light:
    bg: "#FBFAF7"
    surface: "#F3F0EA"
    surface-raised: "#EAE6DE"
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
    status-running: "#187734"
    status-waiting: "#8D5E00"
    status-error: "#C9212D"
    status-idle: "#6B665E"
typography:
  families:
    ui: Geist
    mono: Geist Mono
    display: Instrument Serif
  scale: [11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15, 16, 17, 18, 20, 22, 26, 28, 32, 34, 36, 44]
  roles:
    page-title:      { family: ui,      size: 44,   weight: 600, leading: 1.1, tracking: -3% }
    thread-title:    { family: ui,      size: 36,   weight: 600, leading: 1.1, tracking: -3% }
    phone-title:     { family: ui,      size: 34,   weight: 600, leading: 1.1, tracking: -3% }
    dialog-title:    { family: ui,      size: 32,   weight: 600, leading: 1.1, tracking: -3% }
    splash-wordmark: { family: ui,      size: 36,   weight: 600, tracking: -0.3px }
    wordmark:        { family: ui,      size: 22,   weight: 600, tracking: -0.3px }
    section-title:   { family: ui,      size: 22,   weight: 600, leading: 1.25 }
    card-name:       { family: display, size: 22,   leading: 1.15 }
    ask-title:       { family: ui,      size: 18,   weight: 600, leading: 1.45 }
    thread-ask-title: { family: ui,     size: 17,   weight: 600, leading: 1.45 }
    setting-title:   { family: ui,      size: 18,   weight: 500, leading: 1.45 }
    page-subtitle:   { family: ui,      size: 17,   weight: 400, leading: 1.4 }
    dialog-subtitle: { family: ui,      size: 16,   weight: 400, leading: 1.4 }
    thread-text:     { family: ui,      size: 16,   weight: 400, leading: 1.5 }
    body:            { family: ui,      size: 15,   weight: 400, leading: 1.45 }
    row-title:       { family: ui,      size: 14.5, weight: 400, leading: 1.45 }
    sidebar-foot:    { family: ui,      size: 14,   weight: 400 }
    control:         { family: ui,      size: 13.5, weight: 500 }
    control-small:   { family: ui,      size: 13,   weight: 500 }
    section-label:   { family: ui,      size: 13,   weight: 500 }
    call:            { family: mono,    size: 13.5, leading: 1.45 }
    terminal:        { family: mono,    size: 12.5, leading: 1.6 }
    meta:            { family: mono,    size: 11.5, leading: 1.45 }
rounded:
  everything: 0
spacing:
  step: 8
  inside-a-component: [2, 4, 6, 8, 10, 12, 14, 16, 20, 24]
layout:
  window-minimum: 1200x800
  sidebar-width: 264
  sidebar-padding: [24, 12, 0, 12]
  sidebar-foot-height: 60
  content-padding: [52, 64, 40, 56]
  full-height-page: "100vh - 92"
  reading-column: 760
  reading-column-gap: 48
  pane-gap: 8
  control-height-small: 32
  control-height-standard: 40
  control-height-ask: 44
  segmented-option: 36
  status-square: 7
  page-icon: 36
components:
  button:
    sizes: { sm: 32, md: 40, lg: 44, icon: 32x32 }
    primary:   { background: "{accent}", text: "{on-accent}", border: "1px solid {accent}" }
    secondary: { background: transparent, text: "{text-primary}", border: "1px solid {border-strong}" }
    ghost:     { background: transparent, text: "{text-secondary}", border: 1px solid transparent }
    danger:    { background: transparent, text: "{status-error}", border: "1px solid {status-error}" }
    active:    { background: "{surface-raised}", text: "{text-primary}", border: 1px solid transparent }
    disabled:  { opacity: 40% }
  field:
    height: "{control-height-standard}"
    height-compact: "{control-height-small}"
    background: "{bg}"
    border: "1px solid {border-strong}"
    focus-border: "{accent}"
    error-border: "{status-error}"
    text: "{body}"
    read-only: { background: "{surface}", text: "{text-secondary}", cursor: default }
  current-item:
    background: "{accent-tint}"
    text: "{accent-ink}"
  chip:
    height: "{control-height-standard}"
    border: "1px solid {border}"
    text: "{row-title} in {text-secondary}"
    active: "{current-item}, weight 500"
  segmented:
    gap: 2
    chosen: { background: "{surface-raised}", text: "{text-primary}", border: none }
    other: { text: "{text-secondary}" }
  toggle:
    track: 46x26
    knob: 18x18
    on: { track: "{accent}", knob: "{on-accent}" }
    off: { track: "{surface-raised}", border: "1px solid {border-strong}", knob: "{text-muted}" }
  card:
    background: "{surface}"
    border: "1px solid {border}"
    padding: 12
  ask:
    background: "{accent-tint}"
    padding-home: [24, 28]
    padding-thread: [22, 24]
    title-home: "{ask-title} in {accent-ink}"
    title-thread: "{thread-ask-title} in {accent-ink}"
    call: "{call}, at most 160 tall, scrolls"
    answers: "button lg: Allow once (primary), Decline (secondary)"
  terminal-pane:
    header-grid: 32
    header-home: 44
    header: "{surface}"
    body: "{term-bg}"
  composer-row:
    background: "{surface}"
    min-height: 64
    padding: [10, 10, 10, 20]
    text: 15
    send: "button lg, primary"
  composer-card:
    background: "{surface}"
    text: 14
    send: "32 square, primary"
  agent-mark:
    grid: 4x4
    sizes: { 16: "squares of 3, gaps of 1", 24: "squares of 5, gaps of 1" }
    lit: "{text-secondary}"
    lit-orchestrator: "{accent}"
    unlit: "{surface-raised}"
  menu:
    background: "{surface}"
    border: "1px solid {border}"
    row: 32
  modal:
    scrim: "{scrim}"
    panel: "{surface}"
    border: "1px solid {border-strong}"
    top: 70
    padding: [36, 40, 32, 40]
    gap: 26
  page-card:
    width: "min(1080, viewport - 64)"
    height: "viewport - 128"
    background: "{surface}"
    border: "1px solid {border-strong}"
---

## Overview

Tars runs twenty agents at once. The screen is a wall of live terminals, agents,
costs and diffs, and the interface's whole job is to get out of the way of that
data. Direction B, editorial (JeanBrasse's choice of 2026-12-04), is drawn as the
`B · …` frames of `design/modern-a.pen`, whose variables are the `b-*` names.
Its rules:

- **Square corners everywhere**, no shadows, no gradients.
- **Large type and air between blocks.** A page says what it is in a 44 title and
  one sentence; a thread reads in one column.
- **Colour only where it means something**: an agent's state, the current item,
  an ask, and the one control you are meant to press.
- **Depth by value, not elevation.** Three warm greys stack in dark (`bg`, then
  `surface`, then `surface-raised`). A list separates its items with a hairline
  above each, not a box around each. A box is kept for what you act on: an ask, a
  board card, a field, a dialog, a terminal.
- **Active is a box, never a rule**: the tint under its ink, or the raised fill.
- **Words over figures the user must decode.** A tool call reads "Ran npm test",
  a state reads "working", a time reads "2m 14s".

Three families, three jobs. **Geist** is the interface. **Geist Mono** is what the
machine wrote: branches, paths, model ids, versions, times, token counts, an
agent's state, a command. **Instrument Serif** carries a card of More's name
(`card-name`) and the few large titles set with `.font-serif`, never Tars's name:
the wordmark is Geist semibold, the owner's decision of 07/12.

Dark is the launch default (`<html class="dark">` in `src/app/layout.tsx`, with an
inline script that reads `localStorage['tars-theme']` before first paint, so a
cold start never flashes white). Light is a full peer, not a tint: every token
has a light value, and both are held to the same contrast floor.

**Where each value lives.** This file's front matter is the one list of values:
colours, type roles, measures and the components' own numbers. The prose below
says what each is for and names it, rather than repeating it. In code, the
colours are in `src/app/globals.css` and the measures in `src/components/ui/`; in
the design, the `b-*` variables of `design/modern-a.pen`. The three must agree.
A pull request that changes a token, a component or a measure changes this file
and the frame in the same pull request (see "Keeping this file true").

## Colors

`src/app/globals.css` defines them: light on `:root`, dark on `.dark`, exported
to Tailwind through `@theme inline`. The `b-*` variable is the name the frames
use. The table repeats the front matter's values so it reads on its own, and the
colours are the one place a value is written twice: `scripts/design-coherence.mjs`
(`npm run lint:design`) fails when the front matter, this table, `globals.css` and
the `.pen` differ in any name or value, in either theme.

Every colour `globals.css` defines is a row's CSS variable, and nothing else. An
older name kept for the screens that still use it reads its token through `var()`
(`--bg-elevated` is the surface, `--accent-green`, `--accent-amber` and `--accent-red`
are the three states), so it cannot drift. A new colour is a new row, a new `b-*`
variable drawn in the `.pen` first, and named in the row's `.pen` cell, which is
the check's only pairing.

| Token | Dark | Light | `.pen` | CSS variable(s) | Tailwind | Used for |
|---|---|---|---|---|---|---|
| `bg` | `#0E0E0D` | `#FBFAF7` | `b-bg` | `--background`, `--bg-primary`, `--input` | `bg-background` | The page, a field's fill |
| `surface` | `#161615` | `#F3F0EA` | `b-surface` | `--card`, `--popover`, `--bg-secondary`, `--bg-elevated` | `bg-card` | Cards, menus, dialogs, the composer, a terminal's head |
| `surface-raised` | `#1F1E1C` | `#EAE6DE` | `b-raised` | `--secondary`, `--muted`, `--bg-tertiary` | `bg-secondary` | The chosen segment, an off toggle, hover |
| `term-bg` | `#0A0A09` | `#F3F0EA` | `b-term` | `--term-bg` | `bg-term-bg` | A terminal, a command to approve |
| `border` | `#2A2926` | `#E3DED5` | `b-line` | `--border`, `--border-primary` | `border-border` | Hairlines |
| `border-strong` | `#3B3935` | `#CBC4B8` | `b-line-strong` | `--border-accent` | `border-border-accent` | Outline buttons, fields, dialogs, the scrollbar thumb |
| `text-primary` | `#F4F2EE` | `#171614` | `b-text` | `--foreground`, `--text-primary` | `text-foreground` | Titles, values, active labels |
| `text-secondary` | `#ABA79F` | `#55514A` | `b-text-2` | `--muted-foreground`, `--text-secondary` | `text-text-secondary` | The sentence under a title, inactive labels, a step |
| `text-muted` | `#8A857D` | `#6B665E` | `b-text-3` | `--text-muted` | `text-text-muted` | Meta, times, section labels |
| `accent` | `#FF9E42` | `#C76A0E` | `b-accent` | `--primary`, `--accent`, `--ring`, `--info` | `bg-primary` | The mark, the primary button, the focus ring |
| `accent-tint` | `#2A1C0F` | `#F8EBDC` | `b-accent-tint` | `--accent-dim` | `bg-accent-dim` | The current page or chat, an ask, a chosen chip: opaque |
| `accent-ink` | `#FFB066` | `#8F4C06` | `b-accent-ink` | `--accent-ink` | `text-accent-ink` | Text and icons on the tint, a link in a block |
| `on-accent` | `#141210` | `#171614` | `b-on-accent` | `--primary-foreground`, `--knob` | `text-primary-foreground` | Text on an accent fill, the on toggle's knob |
| `scrim` | `#000000` @ 70% | `#171614` @ 40% | `b-scrim` | `--scrim` | `bg-scrim` | Behind a dialog or a card of More |
| `status-running` | `#4CC38A` | `#187734` | `b-ok` | `--success`, `--accent-green` | `text-success` | Agent working |
| `status-waiting` | `#E8C547` | `#8D5E00` | `b-wait` | `--warning`, `--accent-amber` | `text-warning` | Agent asking, waiting |
| `status-error` | `#EC625A` | `#C9212D` | `b-err` | `--danger`, `--destructive`, `--accent-red` | `text-danger` | Agent failed, a destructive action |
| `status-idle` | `#8A857D` | `#6B665E` | `b-text-3` | `--status-idle` | `text-text-muted` | Agent spawned, idle or stopped |

The accent is the same orange in both themes' roles; the tint is opaque, so text
on it measures the same over any background.

### Contrast, measured

Computed from the values above. AA (4.5:1) is the floor for body and control text.

**Dark**, text on each surface:

| Colour | `bg` | `surface` | `surface-raised` | `term-bg` |
|---|---|---|---|---|
| `text-primary` | 17.27 | 16.20 | 14.90 | 17.71 |
| `text-secondary` | 8.06 | 7.55 | 6.95 | 8.26 |
| `text-muted` | 5.27 | 4.94 | 4.55 | 5.41 |
| `accent` | 9.40 | 8.81 | 8.11 | 9.64 |
| `status-running` | 8.72 | 8.17 | 7.52 | 8.94 |
| `status-waiting` | 11.50 | 10.79 | 9.92 | 11.80 |
| `status-error` | 5.94 | 5.57 | 5.12 | 6.09 |

**Light**, text on each surface (`term-bg` is `surface` in light):

| Colour | `bg` | `surface` | `surface-raised` |
|---|---|---|---|
| `text-primary` | 17.32 | 15.90 | 14.53 |
| `text-secondary` | 7.56 | 6.94 | 6.34 |
| `text-muted` | 5.46 | 5.01 | 4.58 |
| `accent` | 3.66 | 3.36 | 3.07 |
| `status-running` | 5.40 | 4.95 | 4.53 |
| `status-waiting` | 5.39 | 4.95 | 4.52 |
| `status-error` | 5.38 | 4.94 | 4.51 |

Fills, and what each theme has to respect:

- `on-accent` on `accent`: **9.10:1** dark, **4.73:1** light.
- `accent-ink` on `accent-tint`: **9.17:1** dark, **5.59:1** light; `text-primary`
  on the tint, 14.77 and 15.42.
- **Light `accent` never carries body text.** 3.66:1 on `bg` clears the 3:1
  large-text threshold and nothing else. In light it is a fill, a border, and a
  figure of 24 or more; text on the tint is `accent-ink`.
- **A state word clears AA wherever it sits**, on a card or a raised row: the
  light states were darkened for it (the Audit of #755, M1).
- **The chosen segment is told apart by its fill and its ink, not by a line.**
  `surface-raised` against `bg` is 1.19:1 light and 1.16 dark; its label turning
  from `text-secondary` to `text-primary` carries the state. Neither fill reaches
  3:1; it is written down so it is known, not found.
- **The strong line is not a boundary by contrast**: `border-strong` is 1.68:1 on
  `bg` dark and 1.66 light. A field is told apart by its label above it, never by
  its outline alone.

## Typography

The scale in the front matter is the one the `B · …` frames of
`design/modern-a.pen` draw, and no other. The `B Editorial · …` frames beside them
are the direction's study, from before it was chosen, not its specification: their
15.5 and 16.5 are not steps. `@theme` and a few screens not yet in B still carry
older steps (9 to 11, 24, 30, 40), which move to B with their screens; nothing new
goes under 11.5 or off the scale. Each role:

| Role | Where |
|---|---|
| `page-title` | A page's title (`ui/PageHeader`, Home) |
| `thread-title` | A chat's title, its runner's name |
| `phone-title` | A phone screen's title (the mobile app's frames) |
| `dialog-title` | A dialog's title (`ui/DialogShell`) |
| `splash-wordmark`, `wordmark` | The splash, the sidebar's brand row (`BrandWordmark` in `Brand.tsx`) |
| `section-title` | A heading inside a page's column: a new chat's "Its conversation starts with your first message" |
| `card-name` | A card of More's name, in its head (`NewShell/PageCard.tsx`) |
| `ask-title` | Home's ask, its agent named in it: "Frontend asks to run a command" |
| `thread-ask-title` | An ask at the end of a thread, its agent named above it: "Asks to run a command" |
| `setting-title` | A setting's title inside a page |
| `page-subtitle` | The sentence under a page title, in `text-secondary` |
| `dialog-subtitle` | The sentence under a dialog title |
| `thread-text` | What an agent or you wrote, in a thread |
| `body` | Body default (`body` in `globals.css`), a field's value, an agent's line on Home |
| `row-title` | A chip, a segmented option, a chat's title in the sidebar, a step in a thread |
| `sidebar-foot` | Snoozed and Settled |
| `control`, `control-small` | A `md` or `lg` button and a field's label; a `sm` button |
| `section-label` | A section label in `text-muted`, sentence case |
| `call` | The command an ask shows |
| `terminal` | A terminal drawn in a frame; xterm itself takes 13 and the terminal font (`TERMINAL_CONFIG`, `AgentWorld/constants.ts`) |
| `meta` | Times, paths, models, branches, an agent's state word |

`Geist`, `Geist Mono` and `Instrument Serif` come through `next/font/google` in
`src/app/layout.tsx` and are self-hosted at build time: no runtime request, and
the app types correctly offline on macOS, Windows and Linux. They bind to
`--font-sans-loaded`, `--font-mono-loaded` and `--font-serif-loaded`, which
`@theme inline` maps to `--font-sans`, `--font-mono` and `--font-serif`. Serif is
applied only through `.font-serif`. `td`, `th`, `code` and `pre` get
`font-variant-numeric: tabular-nums`, so a column of costs never jitters.

## Layout & Spacing

The shell is NewShell, the only one since 2.1.0, and it is identical on every
page: the `Sidebar` of every `B · …` frame, #719's navigation, the chats on top
and the pages as icons at the foot. The classic shell's frames wait in the
retired area of `tars-redesign.pen`; never draw on them.

- **Sidebar** (`NewShell/NewSidebar.tsx`): `sidebar-width`, fixed, never
  collapsed, on `bg` with no edge. Padded `sidebar-padding`, its parts 16 apart.
  From the top:
  - the brand row, 36 tall: the mark, the `wordmark`, then Add a project and New
    chat as `icon` buttons; it is also the window's drag region;
  - Search chats, a standard field on `surface` with its `/` hint; `/` focuses it
    from anywhere but a field, a terminal or an open card;
  - the chats, which take the height left and scroll: Pinned with Tars first,
    then each project under a 36 head (folder icon, its name, a link to its page,
    its count), each chat a 54 row: a `status-square`, the title in `row-title`,
    its state word or age at the right, and a `meta` line under it naming its
    CLI, model and branch;
  - Snoozed and Settled, folded, 32 rows; the update row while there is one;
  - the foot, `sidebar-foot-height` over a `border` hairline: Home, Workspace,
    Kanban, Schedules and More, a spacer, then Settings, each a `page-icon` named
    by a tooltip on hover (28 tall, `surface-raised`, `border-strong` edge,
    13 text). The current page is `current-item`. More carries a small accent
    square while What's New has an entry not yet read; its menu opens above it,
    Projects first. Settings opens as a card.
- **Drag strip**: 28 tall across the sidebar's width, where the macOS traffic
  lights sit. On Windows, `WindowsCaption` adds its 32 band up to the native
  buttons and makes the page header a drag region, its controls excepted.
- **Main column**: `content-padding`, beside the sidebar. The window's minimum is
  `window-minimum`, so the column is never under 816 wide and there is no mobile
  layout. A page that fills the window (a chat, Home, the terminals grid) is
  `full-height-page` tall.
- **Header**: `ui/PageHeader`, the `page-title`, the `page-subtitle` 10 under it
  saying what the screen is for, and the page's actions at its foot on the
  right; 32 below it before the content. It has no fixed height.
- **A page of More is a card** above the app (`NewShell/PageCard.tsx`): over the
  `scrim`, sized and drawn as `page-card`. Its head, padded 22 on the left and 14
  elsewhere, carries the page's icon, its name in `card-name`, `esc` and a 26 close
  square; its body scrolls, padded 18, 26, 22, and its page drops the title the
  head repeats (`ui/CardTitle`).
- **Status bar** at the foot of the terminals grid
  (`TerminalsView/components/StatusBar.tsx`): the agent count and the counts per
  state on the left, the output-line count on the right.

The spacing step is 8: the terminal grid's gap is `pane-gap`, and card grids and
section stacks are multiples of it. Inside a component the steps are the
`inside-a-component` list.

Control heights are `control-height-small`, `control-height-standard` and
`control-height-ask` (the answer to an ask); a segmented option is
`segmented-option`, or standard beside a standard control. Nothing else. A
padding-driven height drifts with its content, so `ui/Button`, `ui/Field` and
`ui/Dropdown` fix the height and a field sits flush with the button beside it.

## Pages in B

What each page built in B holds, in the order of the frames. A page not listed
here still wears the tokens but not yet its `B · …` layout.

- **Home** (`/home`, `Home/HomePage.tsx`, frames `B · Home` and its states). The
  project and the day in `meta`, the `page-title` saying how many agents work,
  the `page-subtitle`, New chat at the right. Then the ask waiting longest, if
  any. Then a row: the orchestrator's terminal live (640 wide, header
  `header-home`, never squeezed under 8 rows), and beside it "The others", each
  agent a block under a hairline: its mark at 16, its name at 16/500, its CLI in
  `meta`, its state word at the right, and one line in `body` and
  `text-secondary`. With no project, two actions and one sentence.
- **A chat** (`/chats?chat=…`, `NewShell/ChatPage.tsx`, frames `B · Chats, …`).
  - The head: `meta` naming the project, CLI, model and branch; the runner's name
    as `thread-title`; the chat's title under it as `page-subtitle`; at the right,
    the terminal button and `…` (Pin, Settle, Open the room).
  - Then a row, `reading-column-gap` apart: the thread, `reading-column` wide,
    and "In this chat" beside it (the runner, its state, its model and its mode
    in words; what it delegated).
  - The thread: one head per speaker (its mark, its name, the time in `meta`),
    its lines in `thread-text`. A tool call is a step in words in `row-title` and
    `text-secondary`, its icon before it and its time after it in `meta`; Tars's
    own line is its title. A question it asks is an ask at the end of the thread.
  - Under the thread: "X is working · 2m 14s" with its mark, the limit block, and
    the composer row.
- **The sidebar and its six page icons** (frames: every `B · …` frame's
  `Sidebar`).

## Components

Everything that defines raw appearance lives in `src/components/ui/`, and the
rule is enforced by `scripts/design-lint.mjs`, which reads the `.ts`, `.tsx` and
`.css` files under `src/` and excludes `src/components/ui/` and
`src/app/icon.tsx` (and, for hex values, `src/app/globals.css`). 127 files
outside `ui/` import from it (measured 2026-12-06). A screen composes these; it
does not restyle them with `h-*`, a fill or a border of its own.

| Component | Use it for | Not for |
|---|---|---|
| `Button` | Every pressable word or glyph | A link that navigates: use `next/link` styled as text |
| `Label`, `Input`, `PasswordInput`, `Select`, `Textarea`, `FieldError` (`Field`) | Every form value | A value you only show: plain text |
| `Dropdown` | Picking one of a list, in a form | A picker inside a row of controls: `MenuPicker` |
| `MenuPicker` | A picker in a row of controls, borderless at rest (the composer's) | A form field |
| `Chip`, `MetaChip` | A choice among a few visible options; a read-only fact under a card | A state: `StatusBadge` |
| `SegmentedControl` | Two to five exclusive views or values | Navigation between pages |
| `StatusBadge`, `StatusSquare` | An agent's state, as a word or a square | Anything that is not a state |
| `AgentMark` | An agent's identity beside its name | Decoration |
| `PageHeader`, `CardTitle` | A page's head; a card of More's head | A section inside a page |
| `Panel` | A bordered region: a board column, a review column | A list item: use a hairline |
| `DialogShell` | Every dialog | A page of More: `PageCard` |
| `ComposerCard` | Writing to an agent: `card` (the room, the bus) or `row` (a chat's page) | Any other text field |
| `Loading` (`LoadingState`, `LoadingPanel`, `BrandSpinner`, `SlowOperation`) | Every wait | A spinner of your own |
| `ErrorState` | A page that could not load what it needs, with Retry | A field's error: `FieldError` |
| `Pager`, `SortHeader` | A table longer than a page; a sortable column | Lists that scroll |
| `ProviderBadge` | Where a provider is chosen: its logo | Where a provider is a fact: a `meta` word |

Every control has the same states, and a new one has them all before it ships:
rest, hover, focus (the global ring), pressed, disabled (`opacity 40%`, the
not-allowed cursor), and where it applies, active (chosen, current) and busy.

### Buttons: `ui/Button`
The front matter's `button`: four variants, four sizes. `lg` is for the answer to
an ask, Allow once and Decline. `icon` is the small height made square, for a
glyph or a figure alone. Every variant carries a border (transparent or of its
own fill) because a fill with no border renders 2 shorter than the outlined
button beside it. `active` is the segmented cell, and says `aria-pressed`. A
height override in `className` is refused: pick a size. Frame: `B · pieces`.

### Fields: `ui/Field`
The front matter's `field`; `compact` in dense tables. The label sits 8 above, in
`control` and `text-secondary`. `error` turns the border to `status-error`; pair
it with a `FieldError`, one short 12.5 line of red text under the field, never a
tooltip. Read-only (`readOnly` on `Input`, `PasswordInput` or `Textarea`) keeps
the text selectable and takes the accent border on focus like any field;
`Select` never takes it, since the browser matches `:read-only` on it. Frame:
`B · pieces`.

### Chips: `ui/Chip`
The front matter's `chip`: the chosen one a box, never a rule. `MetaChip`, the
read-only provider, model and branch under a card, is a `meta` label on the
raised fill. Frame: `B · New agent`, the CLI chips.

### Dropdown and menus: `ui/Dropdown`, `ui/MenuPicker`
`Dropdown` replaces `<select>`, whose popup the OS draws outside the palette. Its
trigger is a field (standard, or small with `size="sm"`), the strong line, the
primary edge while open. Its panel is a `menu`: as wide as its content, at least
the trigger, at most 24rem; a `check` on the chosen row, an optional hint at the
right. It closes on an outside press and on Escape. `MenuPicker` is the same
menu under a borderless trigger, for a row of controls.

### Segmented control: `ui/SegmentedControl`
The front matter's `segmented`, a `radiogroup`: the chosen option on the raised
fill, no stroke. Used for the window's theme (Settings, Preferences, Appearance)
and the orchestrator layout's switch.

### Toggle
The front matter's `toggle`, square like everything else, its knob 4 in. It
lives at `src/components/Settings/Toggle.tsx`, outside `ui/`. Frame: `B · pieces`.

### Cards and panels: `ui/Panel`
The front matter's `card`: square, no shadow. A board column is a `Panel` that
fills its track. An agent's row in a list is not a card: it sits under a
hairline.

### The ask
An agent's held question, on Home (`Home/HomeAsk.tsx`) and at the end of a chat's
thread (`NewShell/ChatAsk.tsx`), drawn as the front matter's `ask`: the asking
agent's mark, "Asks to run a command" or "Asks to use <tool>", how long it has
been open on a chat's page, the call whole in its block, then Allow once and
Decline. A call longer than its block scrolls in it and says so; a call whose
content Tars was not given can only be declined, and says why; a question Tars no
longer holds says so. Both share `useAskAnswer` and `useOverflows`
(`src/hooks/`). Frames: `B · Home`, `B · Chats, a thread at work`.

### Composer: `ui/ComposerCard`
Two variants of one component. `card`, the room's: a box with the attachments,
the text, `+` and send. `row`, a chat's page: the front matter's `composer-row`,
no `+`. Both keep the strip above them (a notice and its actions) and the same
sending behaviour. Frames: `B · Chats, a thread at work`, and the room's in
`chat-redesign-a.pen`.

### Terminal panes
A pane's head (`TerminalsView/components/TerminalPanelHeader`) is `surface`, its
body `term-bg`: the agent's mark at 16, its name, its branch (or the error's
reason in red, or who stopped it, when and why), then the state word, `provider ·
model` in `meta`, start or stop, fullscreen, and `···`. The grid's head is
`header-grid` today; `B · Workspace` draws it at `header-home`, as Home's is.
xterm needs literal colours: `src/lib/terminal-theme.ts` reads them off the
tokens at call time (`createXtermTheme`), the one place a terminal's palette is
made. Frames: `B · Workspace`, `B · Home`.

### State: `ui/StatusBadge`
A state is a `status-square` in its colour (`StatusSquare`), or the word in that
colour in `meta` (`StatusBadge`): no fill, no border, no pill. Four tones,
running, waiting, error and idle. The square marks the rows that pick a target
(a room's recipients, Add agent) and a chat's row in the sidebar; a row about an
agent itself leads with its mark and writes the state as the word.
`StatusDot`, a 6 circle, is deprecated.

### Agent mark: `ui/AgentMark`
Every agent has a mark: the front matter's `agent-mark`, the Tars grid one size
down, drawn from its name by `src/lib/agent-mark.ts`. The left two columns take 8
bits of a hash of the name, stirred until 3 to 6 are lit, and the right two
mirror them: the same name draws the same mark on every machine, and a renamed
agent gets a new one. The orchestrator's lit squares are the accent (the role,
never the name). 16 in rows, cards and heads; 24 in the agent window's head and
beside New agent's name field, where it redraws as the name is typed. Hidden
from assistive tech: the name beside it is what is read. Where a provider is a
fact about an agent, it is a `meta` word, `claude · opus 5 · main`. Frame:
`Agent mark`.

### Dialogs: `ui/DialogShell`
The front matter's `modal`: the `dialog-title` and `dialog-subtitle`, the body,
the foot, `gap` apart with no rule between them. Foot: the secondary action on
the left, cancel then the forward action on the right, the primary last, 10
apart. Frame: `B · New agent`.

### Pager and sortable headers: `ui/Pager`, `ui/SortHeader`
`Pager` under a table longer than a page: the rows a page (a small `Dropdown`),
which rows show of how many (`6 to 10 of 23`), and the pages as `icon` buttons,
the shown one `active`. Past seven pages, the first, the last, the shown one and
its neighbours. Narrower than 520 (a container query), previous, `2 / 5`, next.
Its words come from `src/lib/pager.ts`. `SortHeader`, on Usage's agent table: a
sorted column is the `active` box with its arrow, before the name over figures
and after it over words; the `th` says `aria-sort`. Frames: `Usage · pages · …`,
`Usage · cost per agent`.

### Loading: `ui/Loading`
Three stages, because a spinner for 200 ms is a flash and one for 8 s says
nothing:

1. **Under 400 ms: nothing.**
2. **400 ms to 3 s: the mark filling.** `BrandSpinner`, the 4x4 grid whose
   squares light one by one, 30, over one line saying what is loading. A wait
   inside a row takes it at 26, where the row's control would sit.
3. **Past 3 s: name what is slow** (`SlowOperation`): the mark at 24, what is
   being waited on, the endpoint and the seconds, and Cancel.

No list says it is empty before its first read has answered. The splash uses the
same grid, through three steps, then the wordmark fades in. Frame: `Loading
states`.

## Every state, every edge

A surface is not done until it has been drawn and built for each of these, dark
and light:

- **Data**: loading (the three stages), empty, error with Retry, needs sign-in,
  permission denied, and the full one.
- **Text**: a name, a title, a path or a command ten times longer than the
  example, in every place it shows: it truncates with its whole value in the
  title, wraps, or scrolls in its block, by choice.
- **Count**: one item, and a thousand (a list scrolls, a grid pages, a count
  stays in `meta`).
- **Time**: just now (no "0s"), seconds, minutes, hours, days, and a clock that
  ticks without moving the layout.
- **Keyboard**: every control reached by Tab in reading order, the ring visible,
  Enter and Space on buttons, Escape closing what opened, arrow keys inside
  menus, segmented controls and lists, focus returned to the trigger.
- **Window**: the minimum, `window-minimum`, and a large screen; nothing clipped,
  nothing overlapping.
- **Contrast**: AA for every text against what it sits on, measured, both themes.

## Do's and Don'ts

- **Don't use an accent rule.** Never a 2 orange bar beside or under an active
  item. Active is the box: `current-item` for nav and menu rows, the raised fill
  for segmented cells and tabs. Never an orange label on an accent fill: in light
  it fails contrast.
- **Don't use `>_` as a mark.** The mark is an orange square; loaders and the app
  icon are the 4x4 grid of them. `src/components/Brand.tsx` is the single source
  of the identity.
- **Don't add a shadow.** Lint fails on `shadow-sm|md|lg|xl|2xl`, and
  `globals.css` neutralises any `[class*="shadow-"]`.
- **Don't use a gradient.** Lint fails on `bg-gradient`.
- **Don't round a corner.** Every radius in `@theme` is 0; lint fails on an inline
  `borderRadius`. A `rounded-full` left outside `ui/` (ten today: dots in the old
  terminal sidebar, pills in `AgentDetailPanel` and `GitPanel`) is a bug, not a
  precedent.
- **Don't write a hex colour out** anywhere but `globals.css` and `ui/`. Lint
  fails on it.
- **Don't use a raw Tailwind palette colour.** Lint fails on
  `(text|bg|border)-(red|green|blue|amber|purple|cyan|yellow|orange|zinc|slate|gray)-[0-9]`.
- **Don't animate for decoration.** Lint fails on `animate-ping`. The vocabulary
  is `fade-in`, `slide-up`, the square pulse, and 150 ms colour transitions on
  interactive elements.
- **Don't invent a size.** A control height, a type size or a gap off the lists
  above is a finding, not a variant.
- **Do keep the focus ring.** `*:focus-visible` is `2px solid var(--primary)` at
  `outline-offset: 2px`, on both themes.
- **Do check both themes.** A token has two values or it isn't a token; the theme
  class is on `<html>`, and nothing reads a media query.
- **Do run `npm run lint:design`** before you push.

## Iconography

[lucide](https://lucide.dev) (`lucide-react`), default stroke, in `text-secondary`
or `text-muted`, lifting to `text-primary` on hover. Sizes: 12 in dense controls,
14 in the sidebar's rows and menus, 15 in a standard button, 16 at standard
size, 18 for the sidebar's page icons and its brand row's buttons. `loader-2`
lives only inside `ui/Loading`; the app's own wait is the square pulse.

**The grey squares in the Pencil exports are placeholders**, "an icon goes here",
not squares-as-icons and not the brand mark. Pick the lucide glyph that names the
thing.

Provider marks are the exception: Claude, Codex, Gemini, Grok and the rest keep
their logos where a provider is chosen (New agent, Settings, Usage), from one
registry (`src/lib/providers.ts`) through `ui/ProviderBadge` at 14, on
`currentColor` where the mark is a single path.

## Keeping this file true

This file, `src/app/globals.css`, `src/components/ui/` and the `b-*` variables
and `B · …` frames of `design/modern-a.pen` describe one system. They change
together:

- A pull request that changes a token, adds or changes a component in `ui/`, or
  changes a measure (a height, a gutter, a type role) updates this file and the
  frame in the same pull request. A value lives once, in the front matter; the
  prose names it.
- A new surface is drawn first (Pencil, `design/modern-a.pen`), added to
  `design/UI-INVENTORY.md` and `e2e/surfaces.mjs`, then built.
- When this file and the code disagree, that is a bug in one of them: find which,
  and fix it in the pull request that found it, or say so in its body.
- The project skill `.claude/skills/tars-design-system/SKILL.md` states these
  rules for every agent touching the interface, and points here for the values.

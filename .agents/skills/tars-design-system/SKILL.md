---
name: tars-design-system
description: Tars's design system, direction B. Load it before touching anything a user sees in Tars, in src/app, src/components, src/hooks that shape a screen, src/lib that writes interface words, landing/, or a .pen in design/, and before reviewing such a change. It says where every value lives (DESIGN.md, globals.css, the b-* variables of design/modern-a.pen), which component to use for what, the states and edge cases a screen must cover, and that DESIGN.md and the frame change in the same pull request as the code.
---

# Tars design system

Tars is an Electron app that runs many coding-agent CLIs side by side. Its look is
**direction B, editorial** (JeanBrasse, 2026-12-04): drawn as the `B · …` frames
of `design/modern-a.pen`.

**`DESIGN.md` at the repository's root is the single source.** Its front matter is
the one list of values: colours, type roles, measures, and each component's
numbers. This skill states the rules and tells you where to look. It never
repeats a value: when you need a number, read it in `DESIGN.md`, and when the
two seem to disagree, `DESIGN.md` wins and this skill is the one to fix.

## Before you start

1. Read `DESIGN.md`: the front matter, then the section for what you touch.
2. Find the frame. B's frames are in `design/modern-a.pen` (`B · …`); the Chat's
   older direction A is in `design/chat-redesign-a.pen`, the landing in
   `design/landing.pen`, the rest of the app in `design/tars-redesign.pen`.
   `design/UI-INVENTORY.md` says which frame draws which surface.
3. **Pencil first.** No frame, no code: draw it first, through the `pen` CLI,
   never the `pencil` MCP tools (CLAUDE.md, Workflow Rule 1, says how and lists
   the traps). Then build exactly what the frame draws.

## The principles

`DESIGN.md`, Overview, says them in full. In one line each:

- Square corners, no shadow, no gradient.
- Large type and air; a page says what it is in its title and one sentence.
- Colour only where it means something: a state, the current item, an ask, the
  one control to press.
- Depth by value (`bg`, `surface`, `surface-raised`), lists by hairlines, a box
  only for what you act on.
- Active is a box (the tint under its ink, or the raised fill), never a rule.
- Words over figures to decode: "Ran npm test", "working", "2m 14s".
- Geist for the interface, Geist Mono for what the machine wrote, Instrument
  Serif for the wordmark only.

## Where the values live

| What | In code | In the design | Named in |
|---|---|---|---|
| Colours, both themes | `src/app/globals.css` (`:root` light, `.dark` dark, `@theme inline`) | `b-*` variables of `design/modern-a.pen` | `DESIGN.md` front matter `colors`, and the Colors table (token, `.pen` name, CSS variable, Tailwind class) |
| Type scale and roles | `@theme` `--text-*` in `globals.css`; fonts in `src/app/layout.tsx` | the frames' text styles | front matter `typography` |
| Shell, gutters, control heights | `src/components/NewShell/`, `src/components/ui/` | every `B · …` frame's `Sidebar` and `Main` | front matter `layout` |
| A component's own numbers | its file in `src/components/ui/` | `B · pieces` and the page frames | front matter `components` |

Use the Tailwind class of a token (`bg-card`, `text-text-muted`, `bg-accent-dim`,
`text-accent-ink`, `border-border-accent`), never a hex, never a raw palette
class, never an arbitrary colour.

## Which component

Everything with raw appearance lives in `src/components/ui/`. A screen composes
it and does not restyle it (no `h-*`, fill or border of its own on a primitive).
`DESIGN.md`, Components, has the table and each one's section. In short:

- **Button**: every pressable thing. Pick a variant (primary, secondary, ghost,
  danger) and a size (sm, md, lg for the answer to an ask, icon); `active` for a
  segmented cell.
- **Field** (`Label`, `Input`, `PasswordInput`, `Select`, `Textarea`,
  `FieldError`): every form value; an error is a `FieldError` line, never a
  tooltip.
- **Dropdown**: one of a list in a form. **MenuPicker**: the same in a row of
  controls.
- **Chip**: a choice among a few visible options. **MetaChip**: a read-only fact.
- **SegmentedControl**: two to five exclusive views or values.
- **StatusBadge**, **StatusSquare**: an agent's state, word or square. Nothing
  else.
- **AgentMark**: an agent's identity beside its name.
- **PageHeader**, **CardTitle**: a page's head, a card of More's head.
- **Panel**: a bordered region (a board column). A list item is a hairline row.
- **DialogShell**: every dialog. A page of More is a `PageCard`.
- **ComposerCard**: writing to an agent, `card` or `row`.
- **Loading** (`LoadingState`, `LoadingPanel`, `BrandSpinner`, `SlowOperation`):
  every wait, in three stages. **ErrorState**: a page that could not load, with
  Retry.
- **Pager**, **SortHeader**: long tables. **ProviderBadge**: a provider's logo
  where one is chosen; elsewhere a provider is a mono word.

If none fits, the answer is a new primitive in `ui/`, drawn in `B · pieces`
first, and a row in `DESIGN.md`'s table: never a one-off in a screen.

## Sizes and measures

- Control heights: the three of the front matter (`control-height-small`,
  `control-height-standard`, `control-height-ask`) and `segmented-option`.
  Nothing else; an ask's answers are the ask height and nothing else is.
- Type: a role of the front matter, on its scale. Nothing new under the smallest
  step, nothing off the scale.
- The shell is identical on every page: `sidebar-width`, `content-padding`, a
  full-height page `full-height-page` tall, a thread `reading-column` wide.
- Spacing: steps of the front matter's `spacing`.

A size off these lists is a finding to fix, not a variant to add.

## Every control's states

Rest, hover, focus (the global ring, never removed), pressed, disabled (the
front matter's opacity and the not-allowed cursor), and where it applies, active
(chosen or current) and busy. Draw them in the frame and build them all.

## The edge-case checklist

For every screen you draw or build, dark and light (`DESIGN.md`, "Every state,
every edge", is the reference):

- [ ] Data: loading (three stages), empty, error with Retry, needs sign-in,
  permission denied, full.
- [ ] Long text: a name, title, path or command ten times the example, in every
  place it shows: truncated with its whole value in `title`, wrapped, or
  scrolling in its block, chosen on purpose.
- [ ] Counts: one item, and 1,000.
- [ ] Time: just now (never "0s"), seconds, minutes, hours, days; a ticking clock
  never moves the layout.
- [ ] Keyboard: Tab order, the visible ring, Enter and Space, Escape closes and
  returns focus to the trigger, arrow keys in menus, segmented controls and
  lists.
- [ ] Contrast: AA for every text against what it sits on, measured, in both
  themes (`DESIGN.md`, "Contrast, measured").
- [ ] The minimum window (`window-minimum` in the front matter) and a large one:
  nothing clipped, nothing overlapping.
- [ ] Words: what Tars actually knows. Never a figure or a word the data does not
  carry.
- [ ] The three platforms, macOS, Windows and Linux: the window controls and the
  drag region (the traffic lights, `WindowsCaption`), the scrollbars, a long path
  with either separator, and the self-hosted fonts, which must render the same on
  each.

## The same pull request

- A pull request that changes a token, adds or changes a component in `ui/`, or
  changes a measure updates `DESIGN.md` (its front matter for the value, its
  prose for the rule) and the frame in `design/modern-a.pen`, in the same pull
  request.
- A new surface: drawn first, then a row in `design/UI-INVENTORY.md` and an entry
  in `e2e/surfaces.mjs`, then built.
- Every user-visible change also carries, in the same pull request (CLAUDE.md,
  Workflow Rule 1): its changelog line (`src/data/changelog.ts`) with the version
  bump in `package.json`, the docs it falsified, and new `screenshots/` when a
  surface changed, taken from the real app, never by hand.
- No em or en dash in anything a user reads, this repository's documents
  included (`node scripts/check-dashes.mjs`).

## Before you push

```bash
npx tsc --noEmit
npm run lint            # eslint
npm run lint:design     # radius, shadow, gradient, raw palette, hex
npm run check:names     # no private name
node scripts/check-dashes.mjs
npm run e2e:guard       # when a surface was added
```

And look at the pixels: export the frame, photograph the screen, both themes.

**Every picture you push is read, pixel by pixel, before the push**: a frame's
export, a screenshot, a board. A grep never sees what an image shows. Read each
one against the confidentiality list and the names of the seed it was taken on,
and push none that shows a real name, a private project, a path of this machine
or anything else on that list.

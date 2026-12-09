---
name: tars-design-review
description: The checklist an agent runs on a Tars frame (a .pen in design/) or a pull request that changes what a user sees, before calling it done or giving a verdict. Every screen, every control, every state, both themes, every size, the keyboard and the screen reader, the three systems and Tars's own cases, each a short check, and how to report a gap. Load it with tars-design-system, which says where the values are; this skill says what to check against them.
---

# Tars design review

Use it on a **frame** (before any code is written from it) and on a **UI pull request**
(before it is called done, and before a verdict on it). It holds checks, not values:

- **Values** (colours, type, heights, gutters, opacities, a component's numbers) are in
  `DESIGN.md`, its front matter first. Never take one from this skill or from memory.
- **Rules and components** (which primitive for what, Pencil first, the same pull
  request) are in the `tars-design-system` skill. Load it first.
- **The frame** is the specification where one exists (`design/UI-INVENTORY.md` says which
  frame draws which surface). Where none exists, that is the first gap.

A check passes only when it is **drawn** (a frame, with its id), **built** (a file and
line), and **tested** (a spec, or a unit test for a primitive), or says why one of the
three does not apply. "Looks fine" is not a pass: name the frame, the line, the spec.

## 0. Scope: list what you review

- [ ] Every screen the change touches, and every screen a touched primitive of
  `src/components/ui/` appears on (a primitive changed is every caller changed).
- [ ] What opens from them: dialogs, menus, popovers, tooltips, notices, banners,
  toasts, the agent's window, the tray panel, OS notifications and native boxes.
- [ ] For each screen, every control on it, one by one. Search the files for
  `<Button`, `<button`, `<a`, `<Link`, `<Input`, `<Select`, `<Textarea`, `<Toggle`,
  `<Chip`, `<SegmentedControl`, `<Dropdown`, `<MenuPicker`, `onClick`, `onKeyDown`.
  Write the count down: a review that does not know how many controls it covered
  has not covered them.

## 1. The specification

- [ ] The surface has a frame in the current direction, dark **and** its `· light` twin.
- [ ] A new surface has its row in `design/UI-INVENTORY.md` and its entry in
  `e2e/surfaces.mjs` in the same pull request.
- [ ] The frame came before the code (commit order), and the code draws what the frame
  draws: the same words, the same order, the same sizes. Every difference is either
  fixed or written in the pull request as the frame's to change.
- [ ] The frame promises nothing the data does not carry (a count, a diff, an outcome,
  a name Tars does not know).
- [ ] Every size used is on `DESIGN.md`'s lists (type scale, control heights, spacing).
  Read the sizes from the `.pen`'s JSON, not from a picture.
- [ ] Square, flat, tokens only: no radius, shadow, gradient, hex or raw palette class
  outside `ui/` (`npm run lint:design`), no round dot where a state square is meant.
- [ ] Nothing real in a frame or a picture: invented projects, agents, paths, hosts.

## 2. Every control, every state

For each control in scope, each state drawn, built and tested, or `n/a` with why:

- [ ] **Rest.**
- [ ] **Hover**: present on everything that takes a click, a Toggle included.
- [ ] **Focus visible**: the global ring reaches it (no `outline-none` without a
  replacement); a field's focus is visible enough to find.
- [ ] **Pressed.**
- [ ] **Selected / current**: a box, never a rule; told to a screen reader too
  (`aria-pressed`, `aria-selected`, `aria-checked`, `aria-current`), not by a class alone.
- [ ] **Disabled, with its reason** the user can read without a mouse (a line beside it,
  not only a native `title`). A disabled control with no reason is a gap.
- [ ] **Loading / busy**: the control says it works and cannot be pressed twice.
- [ ] **Error**: a field takes its `error` state and a `FieldError` line; an action that
  failed says so where it was pressed.
- [ ] **Success**, when the result is not visible otherwise.
- [ ] Text in every state: the longest label it can hold, in both themes.

## 3. Every screen, every state

Each drawn, built and tested, dark and light:

- [ ] **Empty**, and **first launch** (no project, no agent, no CLI signed in).
- [ ] **Loading**, in its stages; a slow one says so.
- [ ] **Error**, with a way out (Retry, the setting to fix), and **needs sign-in**.
- [ ] **Offline / service down** (Hermes, a gateway, the local API, the network).
- [ ] **Permission refused** (a folder, a key, a declined ask).
- [ ] **One** item, **a hundred**, **a thousand**: what scrolls, what pages, what stays.
- [ ] **Very long text**: a name, a title, a path, a command ten times the example.
  Truncated with its whole value reachable, wrapped, or scrolling in its block, chosen.
- [ ] **Emoji, invisible characters, right-to-left text, line breaks** in a name.
- [ ] **Big numbers**: tokens, costs, counts in the millions, aligned and formatted.
- [ ] **Dates and times**: just now (never "0s"), minutes, hours, yesterday, a year ago,
  another time zone; a ticking clock never moves the layout.

## 4. Sizes

- [ ] The minimum window (`window-minimum` in `DESIGN.md`'s front matter): nothing clipped, overlapping or scrolling
  sideways (the sidebar does not collapse in B: the page gets what is left).
- [ ] A **large** window (1920 by 1080 and up): the page does not stretch into lines
  too long to read.
- [ ] **200 % zoom**: still usable, nothing lost.
- [ ] Dialogs at the minimum window, with their longest content.
- [ ] Phone frames: a small and a large phone.

## 5. Themes and contrast

- [ ] Dark and light, both drawn and both photographed.
- [ ] **AA measured** for every text against what it actually sits on, hover and
  selected rows and tints included, against the floor `DESIGN.md` sets ("Contrast,
  measured"). Compute it from
  the hex values; do not judge it by eye.
- [ ] **3:1 for what is not text** and carries meaning: the focus ring, a control's edge,
  a state square, a chart's series.
- [ ] No state told by colour alone: a word, a shape or a position says it too.
- [ ] A picture (a QR code, a logo) keeps what it needs in both themes.

## 6. Keyboard and screen reader

- [ ] Everything a mouse can do, Tab can reach, in reading order; nothing clickable is a
  bare `div`.
- [ ] Enter and Space act; **Escape** closes the top layer only and returns focus to
  what opened it.
- [ ] **Dialogs**: focus moves in, stays in, comes back; the title names the dialog
  (`aria-labelledby`); a scrim click never drops an unsaved draft silently.
- [ ] **Menus and lists**: arrow keys, Home and End, focus on open.
- [ ] Every control has a **name**: visible text, `aria-label`, or a `<label htmlFor>`.
  A placeholder is not a name; an icon alone needs one.
- [ ] Tooltips show on keyboard focus too, not only on hover.
- [ ] Live changes that matter (a state, an ask, an error) are announced
  (`role="status"` or `role="alert"`), and only those.
- [ ] **Reduced motion**: nothing pulses, slides or spins for someone who asked not to.

## 7. The three systems

- [ ] macOS: the window's traffic lights and the drag strip leave the content alone.
- [ ] Windows: the caption buttons drawn over the shell, over a page and over a card.
- [ ] Linux: the same screen, with no macOS-only path (CLAUDE.md, the code stays Linux
  compatible).
- [ ] Native surfaces read as Tars: OS notifications, the tray menu, the application menu,
  file pickers and message boxes, their words checked like any other.
- [ ] The first frame before the page paints matches the theme.

## 8. Tars's own cases

Wherever an agent shows (Home, a chat, the sidebar, the Workspace, the agent's window,
the tray, Agents, Usage, Resources):

- [ ] an agent that **asks** (a permission, a question, a call withheld), and a long ask;
- [ ] **asleep**, **stopped** (who and why), **in error** (its reason), **blocked**;
- [ ] **quota or limit reached**, and no terminal left;
- [ ] **a CLI missing** or not signed in;
- [ ] **a project with no orchestrator**, and a project with no agent;
- [ ] the words fit every provider Tars runs, not one CLI's name.

## 9. Tests

- [ ] Each surface has its E2E spec and its baseline, and the spec was seen red on the
  old build or a mutant (CLAUDE.md, Workflow Rule 3).
- [ ] The states of sections 2 and 3 that a user meets are driven by a spec, not only
  drawn.
- [ ] Light is photographed, not only dark; Windows and Linux baselines exist or the
  pull request says why not.
- [ ] A visual diff is a finding, never a reason to re-record.

## Reporting a gap

One line per gap, every field filled, in a table or a list the next agent can act on:

| Field | What to write |
|---|---|
| **Id** | `<screen>.<control or "screen">.<state>`, e.g. `settings-hermes.ssh-host.name` |
| **Where** | the frame (`modern-a.pen:<node id>`) and the code (`src/…:<line>`), or `none` |
| **Dimension** | spec, control state, screen state, size, contrast, keyboard, screen reader, motion, system, Tars case, test |
| **Expected** | what the frame or `DESIGN.md` says, by its section or node id, never a value retyped from memory |
| **Found** | what is there, measured (a ratio, a size read from the JSON, a key that did nothing) |
| **Missing** | `drawn`, `built`, `tested`, or several |
| **Severity** | **blocks**: a user cannot do it or cannot perceive it (no name, no focus, under AA, a state with no design that a user meets, a draft lost); **should**: built but not drawn or not tested, off the scale, inconsistent with its frame; **nit**: wording, alignment, a pixel |
| **Owner** | who acts: draw (Pencil first), build, or test |

Then the verdict, on its own line:

- **Done**: no `blocks`, every `should` either fixed or accepted by the owner in writing.
- **Not done**: the count of `blocks` and `should`, and the first one to fix.

Say what was not checked (a dimension not run, a picture not exported, a system not
available) as plainly as what was. A check you skipped is reported as skipped, never
as passed.

## Measuring without breaking anything

- A `.pen` is JSON: read sizes, texts, fills and themes with a script, read only. Export
  pictures from a **copy** in `pen interactive`, with Geist installed (without it the
  export falls back to other glyphs), and never `save()` a document you review.
- Contrast: resolve each text's fill and its nearest filled parent from the document's
  variables, in the frame's theme, and compute the WCAG ratio; tints with an alpha are
  composited over what is under them.
- In the app: `npm run e2e` photographs the surfaces; a review that needs another state
  writes the spec that reaches it.

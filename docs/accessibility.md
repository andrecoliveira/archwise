# Accessibility

Archwise targets **WCAG 2.2 level AA** for the Studio. This is the release-candidate review (Phase 10c). It separates what is checked automatically, what was checked by hand, and what still needs the owner's assistive technology.

## Automated checks (every browser-smoke run)

- **axe-core 4.14.1.** It runs on six Studio surfaces with the WCAG 2.0, 2.1 and 2.2 A and AA rules. **Any violation**, at any impact, fails the smoke.

  | Surface | State |
  |---|---|
  | Explore | A project with components |
  | Sandbox | Three proposed components and two connections |
  | Scenario model | Open, with its results table |
  | Interview review | The rubric table, after an interview |
  | System view | Dark theme |
  | System view | Light theme |

  On 2026-12-01 the release candidate had **no violations** on these surfaces, and the smoke keeps it that way. The review fixed three issues; the third, keyboard moves, is under 2.5.7 below.
  - The component catalog's button names now start with their visible text, "Add App Server" (2.5.3 Label in Name).
  - Every disclosure summary is now at least a 24 px target (2.5.8 Target Size).
- **Names.** Every interactive element has an accessible name, in both themes.
- **Focus.** Focus is visible on the canvas and in the panels.
- **Drawers.** Below 1,100 px, a drawer moves focus to its Close button, makes the page behind it inert, closes on Esc and returns focus.
- **Reduced motion.** With reduced motion on, nothing animates.
- **Relation styles.** Relations read by line style as well as colour, in both themes.
- **Sessions panel.** It works from the keyboard and returns focus on Esc.

axe is installed beside Playwright in the smoke workflow, so it is never a project dependency. It is evaluated through the DevTools protocol, so the Studio's Content Security Policy stays on during the check.

## Manual review (2026-12-01)

| WCAG 2.2 criterion | Result |
|---|---|
| 1.1.1 Non-text content | **Pass.** Pieces and symbols are `aria-hidden`, and each component's text names it. |
| 1.3.1 Info and relationships | **Pass.** Every Studio table has a caption and column-header scopes (the review added them to the two simulation tables). Panels are labelled regions. Forms use labels. |
| 1.4.3 / 1.4.11 Contrast (text, non-text) | **Pass** in both themes (axe colour-contrast). Relation lines are dashed or solid, not only coloured. |
| 1.4.10 Reflow | **Pass** at 1,024 px and below: drawers, a wrapping top bar and no horizontal page scroll. The canvas itself pans, which 1.4.10 allows for two-dimensional content. |
| 1.4.13 Content on hover or focus | **Pass.** Titles only; no custom hover pop-ups. |
| 2.1.1 Keyboard / 2.1.2 No keyboard trap | **Pass.** Canvas keys, the component list, panels and drawers; Esc always leaves. |
| 2.4.3 Focus order / 2.4.7 Focus visible / 2.4.11 Focus not obscured | **Pass.** Focus is visible and drawers manage focus. |
| 2.5.3 Label in name | **Pass** after the catalog fix. |
| 2.5.7 Dragging movements | **Pass** after the review added keyboard moves. Shift and an arrow key move the selected proposed component 20 px, one undoable step per press (a held key does not repeat); the browser smoke checks it. Connections can be made by clicking instead of dragging. |
| 2.5.8 Target size (minimum) | **Pass** after the review: every disclosure summary is at least 24 px tall (the inline source note is now an inline-block). |
| 3.3.1 Error identification | **Pass.** Refusals are `role="alert"` text that says what to change. |
| 4.1.3 Status messages | **Pass.** Save, scan and empty-result states are live statuses. |

## Supported browsers and assistive technology

| Browser | Status |
|---|---|
| Chrome and Chromium-based browsers, current | **Tested** on every browser-smoke run |
| Firefox, current | Expected to work (standard web platform only); **not yet tested**, owner action |
| Safari, current | Expected to work; **not yet tested**, owner action |

| Assistive technology | Status |
|---|---|
| VoiceOver (macOS) with Safari | **Owner action:** a manual pass through Explore, Sandbox, the scenario model and the interview |
| NVDA (Windows) with Firefox or Chrome | **Owner action:** the same pass |
| Keyboard only | **Tested** (the smoke keyboard routes), plus the walkthrough in [alpha testing](alpha-testing.md) step 14 |
| Screen magnification at 200–400 % | **Owner action** |

An owner action is recorded in the roadmap and is not counted as done until the owner reports it.

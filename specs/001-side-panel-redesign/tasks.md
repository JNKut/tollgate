---
description: "Task list for the Side Panel Redesign"
---

# Tasks: Side Panel Redesign

**Input**: Design documents from `specs/001-side-panel-redesign/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: SC-006 asks for the existing suite to stay green. Unit tests are added only for the new pure helper `dockBounds` (contracts/window-placement.md).

**Organization**: Grouped by user story. US1, US2 and US4 are P1; US3 and US5 are P2. Most page work lands in one file (`packages/sessions/popup.html`), so tasks in that file run in sequence.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [X] T001 Run `npm test` in the project root to record the baseline pass count before any change

## Phase 2: Foundational (blocks all page stories)

- [X] T002 Replace the `<style>` block in packages/sessions/popup.html with the new token set: light and dark palettes (graphite neutrals, ok/warn/bad/idle plus one accent), type scale 11/12/13/15/22px, spacing scale, focus ring, `prefers-reduced-motion` guard, themed selection and scrollbars, tabular numerals (research.md R4)
- [X] T003 Add an inline SVG icon sprite (`<svg><symbol>`) to packages/sessions/popup.html with bell, bell-off, check, clock, alert-triangle, pause, chevron, activity and external-link in one 1.5px stroke style, plus an `icon(name)` JS helper; status levels map to icons per data-model.md "Status level"

## Phase 3: User Story 2 - Panel docks to the side (P1)

**Goal**: The window opens 340px wide, flush right, full usable height.
**Independent test**: quickstart.md step 1.

- [X] T004 [P] [US2] Add exported pure `dockBounds({frame, visible}, width = 340)` to packages/sessions/popup.mjs per data-model.md "Dock bounds" (all fields, null on invalid input)
- [X] T005 [P] [US2] Add `dockBounds` type to packages/sessions/popup.d.mts
- [X] T006 [P] [US2] Add `dockBounds` unit tests in packages/sessions/test/sessions.test.ts (measured Mac case 1512×982 / visible y=73 h=876 → {x:1172,y:33,w:340,h:876}; narrow screen clamps width; invalid → null)
- [X] T007 [US2] Add `screenBounds()` (osascript JXA NSScreen.screens[0] frame and visibleFrame, 1.5s timeout, null on failure) and use it in `openWindow` in packages/sessions/popup.mjs to pass `--window-size` and `--window-position`; fallback `340,860` on all platforms (contracts/window-placement.md)
- [X] T008 [US2] Add one-time in-page docking to packages/sessions/popup.html using `sessionStorage["tg-docked"]` (data-model.md "Dock flag") and the app-window check from contracts/window-placement.md

## Phase 4: User Story 1 - Glance at the panel (P1) 🎯 MVP

**Goal**: The top of the panel answers "am I OK right now?" at 340×800.
**Independent test**: quickstart.md step 2.

- [X] T009 [US1] Rebuild the header in packages/sessions/popup.html as a sticky top bar: mark, `#pick` select, `#bell` icon button with `aria-pressed` and an accessible label, drawing bell/bell-off from the sprite in `paintBell()`
- [X] T010 [US1] Restyle the verdict and drift banners in `renderLive()` in packages/sessions/popup.html: status icon plus title plus body, a tinted full block (no one-sided border), `role=status` / `role=alert` kept
- [X] T011 [US1] Replace the 6-tile grid in `renderLive()` with a readout: the Cache countdown as the single large figure next to Next turn, then a compact label/value grid (Context with meter, This prompt, Session, Model), 2 columns at 340px and 3 at ≥480px, keeping every value and sub-line from `tile()` calls in packages/sessions/popup.html
- [X] T012 [US1] Move Plan limits directly under the readout, always shown, with compact meters (status icon at ≥75%/≥90%) and all pace/usual-pace/source notes in `limitsSection()` in packages/sessions/popup.html; render it from `renderDetail()` into a new `#limits` slot so it sits above the collapsible sections
- [X] T013 [US1] Replace the "Reading your Claude sessions…" text with a skeleton loading state, and restyle the empty and "can't reach Tollgate" states in packages/sessions/popup.html

## Phase 5: User Story 4 - Every control still works (P1)

**Goal**: All 12 controls behave as before.
**Independent test**: quickstart.md step 4.

- [X] T014 [US4] Restyle buttons, link-buttons, inputs and selects in packages/sessions/popup.html with hover/focus-visible/active/disabled states; keep every `data-act`, id, confirm text and API call unchanged
- [X] T015 [US4] Restyle the setup form in `renderSetup()` in packages/sessions/popup.html for a narrow width (stacked labels, full-width submit, inline error with icon); keep the `setupSig` no-wipe behavior
- [X] T016 [US4] Restyle the footer (location, local-only note, updated time, feedback link with icon, login/quit line) in `renderDetail()` in packages/sessions/popup.html

## Phase 6: User Story 3 - Dig into details on demand (P2)

**Goal**: Secondary sections collapse with summaries and remember their state.
**Independent test**: quickstart.md step 3.

- [X] T017 [US3] Add a `section(id, title, summary, body, {defaultOpen, forced})` helper and the remembered map `localStorage["tg-open"]` (data-model.md "Panel section" id/title/summary/open/forced and "Remembered open map"; unknown ids ignored), plus a delegated `toggle` listener that persists user toggles, in packages/sessions/popup.html
- [X] T018 [US3] Convert Model health, Model fit, Money, Cache rebuilds, Compaction and Priciest prompts to `section()` with the summaries and defaults from contracts/panel-layout.md; force health open on drift; `.finding` becomes a tinted block in packages/sessions/popup.html
- [X] T019 [US3] Make the "change" setup action and first-time setup open and scroll to the setup section (`forced`) in packages/sessions/popup.html

## Phase 7: User Story 5 - Light and dark (P2)

**Goal**: Both appearances are legible, with no emoji icons.
**Independent test**: quickstart.md step 5.

- [X] T020 [US5] Verify contrast of text tokens in both palettes (≥4.5:1 body/muted, ≥3:1 meters and large text) with a small node script in the scratchpad; adjust tokens in packages/sessions/popup.html
- [X] T021 [US5] Remove every emoji and unicode-symbol icon from packages/sessions/popup.html (grep for 🔔🔕⚠ etc.); keep the `⚠` in `document.title` only (a title can't hold SVG)

## Phase 8: Polish & Cross-Cutting

- [X] T022 Serve the page with mock state (`npm run popup -- --no-open`) and capture headless Chrome screenshots at 300/340/480/900px in light and dark into the scratchpad; fix clipping and overflow in packages/sessions/popup.html
- [X] T023 Run `npm test` and `npm run typecheck`; all pass
- [X] T024 Run `npm run bundle` and check that dist/tollgate.mjs embeds the new page
- [X] T025 Mark the tasks done in specs/001-side-panel-redesign/tasks.md

## Dependencies

- T002 and T003 block all page tasks (T008–T021).
- US2 (T004–T008) is independent of the page redesign except T008. T004–T006 can run in parallel.
- US1 → US4 → US3 → US5 run in sequence because they share popup.html.
- Polish runs after all stories.

## Parallel Example: US2

```text
T004 dockBounds in popup.mjs  |  T005 type in popup.d.mts  |  T006 tests in sessions.test.ts
```

## Implementation Strategy

MVP is Phase 2 + US2 + US1: a docked panel whose top answers the glance question. Then US4 (no regressions), US3 (collapse) and US5 (theme check), then polish.

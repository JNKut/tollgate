# Implementation Plan: Side Panel Redesign

**Branch**: `001-side-panel-redesign` | **Date**: 2026-12-15 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/001-side-panel-redesign/spec.md`

## Summary

Turn the Tollgate window into a narrow side panel docked to the right edge of the screen. Two changes:

1. **Placement.** `openWindow` in `packages/sessions/popup.mjs` asks macOS for the main screen's usable area, then opens the Chromium app-mode window at 340px wide, full usable height, flush right. The page also docks itself once on first load, which covers non-Mac systems and browsers that ignore the launch flags.
2. **Page.** `packages/sessions/popup.html` gets a new visual design and layout for 300–900px widths. It has a sticky top bar (session picker and alerts toggle), a status block (verdict, countdown, key numbers and plan limits), and collapsible `<details>` sections whose open/closed state is remembered. It uses inline SVG icons, restrained tokens for light and dark, and full interaction states. All data, endpoints and control behavior stay the same.

## Technical Context

**Language/Version**: JavaScript (ES2022) in the browser page; Node.js ≥ 20 ESM for `popup.mjs`

**Primary Dependencies**: None (plain HTML/CSS/JS; the page is embedded into `dist/tollgate.mjs` by `scripts/bundle.mjs`)

**Storage**: `localStorage` for per-viewer section state, wrapped in try/catch like the existing `store` helper; `sessionStorage` for the one-time dock flag

**Testing**: vitest (`npm test`). The new pure helper `dockBounds` gets unit tests. The page is checked manually and with headless Chrome screenshots at 300/340/480/900px in light and dark

**Target Platform**: macOS first (Chrome/Edge/Brave/Chromium app window); Windows and Linux get the in-page docking fallback

**Project Type**: Local desktop tool (local Node server plus a page shown in a browser app window)

**Performance Goals**: The 1 s countdown tick and 3 s refresh stay smooth. Re-rendering must not reset open `<details>` or the setup form's input

**Constraints**: Offline and self-contained (no external fonts, scripts or images). No changes to server endpoints or state shape. Screen query ≤ 300 ms with a fallback

**Scale/Scope**: One page (~570 lines today) and one function in `popup.mjs`, plus one exported helper and its tests

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` is still the unfilled template, so there are no ratified principles. The plan is instead checked against the project's documented conventions (README and source comments):

| Gate | Status |
|------|--------|
| Plain Node, no new dependencies | ✅ Pass: no packages added |
| Local only, nothing sent anywhere | ✅ Pass: no external resources; the screen query is a local `osascript` call |
| Single-file bundle keeps working | ✅ Pass: the page is still one HTML string embedded via `__TOLLGATE_PAGE__` |
| Existing tests pass | ✅ Planned: `npm test` stays green, and a test is added for `dockBounds` |

Re-check after design: still passing, no violations.

## Project Structure

### Documentation (this feature)

```text
specs/001-side-panel-redesign/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── window-placement.md
│   └── panel-layout.md
├── checklists/requirements.md
└── tasks.md             # /speckit-tasks
```

### Source Code (repository root)

```text
packages/sessions/
├── popup.html           # redesigned page (layout, tokens, icons, collapsible sections)
├── popup.mjs            # openWindow(): docked placement; export dockBounds()
├── popup.d.mts          # type for dockBounds
└── test/
    └── sessions.test.ts # dockBounds unit tests
dist/tollgate.mjs        # rebuilt via npm run bundle (gitignored output)
```

**Structure Decision**: Changes are confined to the existing `packages/sessions` popup files. No new modules.

## Complexity Tracking

No violations to justify.

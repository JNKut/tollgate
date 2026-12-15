# Feature Specification: Side Panel Redesign

**Feature Branch**: `001-side-panel-redesign` (no git repository; spec folder only)

**Created**: 2026-12-15

**Status**: Draft

**Input**: User description: "Revamp the Tollgate window into a narrow side panel that docks to the edge of the screen for at-a-glance use while coding. Keep every piece of information and every control it has today. New visual design applied with the Impeccable design skill (Operate mode: dense, calm, restrained color, system type, real icons instead of emoji, full interaction states, light and dark). The panel opens as a tall narrow window (~340px) placed against the right edge of the screen at full usable height; the most urgent, glanceable information sits at the top and secondary detail is collapsible."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Glance at the panel while coding (Priority: P1)

A developer keeps Tollgate open beside their editor or terminal while working with Claude Code. Without stopping work, they glance at the narrow panel and immediately see what to do next (keep going, reply before the cache expires, compact, start fresh), how long the cache stays warm, what the next turn will cost, and how close they are to their plan limits.

**Why this priority**: This is the reason the panel exists. If the top of the panel doesn't answer "am I OK right now?" at a glance, the redesign has failed regardless of anything else.

**Independent Test**: Open the panel with an active Claude Code session and confirm that the verdict, cache countdown, next-turn cost, context size and plan-limit usage are all readable without scrolling, at about 340px wide.

**Acceptance Scenarios**:

1. **Given** an active session with a warm cache, **When** the user looks at the panel, **Then** the verdict ("Keep going" or equivalent), the live cache countdown, the next-turn cost and the context size are visible in the top part of the panel without scrolling.
2. **Given** the cache will expire within two minutes on a large context, **When** the countdown passes that threshold, **Then** the top of the panel switches to a warning state that is distinguishable by more than color alone (wording and icon change too).
3. **Given** plan-limit data is available, **When** the user looks at the panel, **Then** the 5-hour and weekly usage percentages and reset times are visible without opening anything.
4. **Given** the user's current model has drifted, **When** the panel refreshes, **Then** a drift alert appears at the top alongside the verdict.

---

### User Story 2 - Panel docks to the side of the screen (Priority: P1)

When the user opens Tollgate (from the Mac app, the command line, or by opening it again while it's running), it appears as a tall, narrow window against the right edge of the screen, filling the usable height (below the menu bar, above the Dock), so it sits beside the user's other work instead of over it.

**Why this priority**: The narrow side-panel form is the explicit ask; without the placement the redesign is just a restyle.

**Independent Test**: Quit Tollgate, open it, and check the new window's position and size against the screen's usable area.

**Acceptance Scenarios**:

1. **Given** Tollgate is not running, **When** the user opens it, **Then** the window appears about 340px wide, flush with the right edge of the main screen's usable area, top to bottom.
2. **Given** Tollgate is already running, **When** the user opens it again, **Then** another docked window opens the same way.
3. **Given** the placement can't be determined (non-Mac system or the screen query fails), **When** Tollgate opens, **Then** it still opens a narrow window at a sensible default size instead of failing.
4. **Given** the user resizes the window wider, **When** the content reflows, **Then** the layout still works with nothing clipped or overlapping, at any width from 300px to 900px.

---

### User Story 3 - Dig into details on demand (Priority: P2)

Below the glanceable summary, the user can open secondary sections (where the session's money went, cache rebuilds, whether compacting would have helped, priciest prompts, model fit, model health) when they want to investigate, and collapse them again to keep the panel short. The panel remembers which sections they left open.

**Why this priority**: Keeps all of today's information available while letting the narrow panel stay calm and scannable.

**Independent Test**: Collapse and expand each secondary section, reload the panel, and confirm each section's open/closed state is kept and that each collapsed section still shows a one-line summary.

**Acceptance Scenarios**:

1. **Given** a collapsed section, **When** the user clicks or presses Enter/Space on its header, **Then** it expands, and its header shows a one-line summary while collapsed (for example the session total, the rebuild count, or "no change").
2. **Given** the user collapsed some sections, **When** the panel reloads or reopens, **Then** the same sections are still collapsed.
3. **Given** model health shows drift for the model in use, **When** the panel renders, **Then** that section is opened automatically regardless of the remembered state, so a real problem is never hidden.

---

### User Story 4 - Every existing control still works (Priority: P1)

All of today's controls keep working in the new design: choosing a session or "Following latest", turning desktop alerts on and off, setting up model health checks (API key and model), changing or stopping automatic checks, switching the model hint (tip / ask first / off) and the switch guard, turning start-at-login on and off, quitting Tollgate, and sending feedback.

**Why this priority**: A redesign that drops or breaks a control is a regression.

**Independent Test**: Exercise each control once in the redesigned panel and confirm the same outcome as before (same server call, same confirmation wording, same resulting state).

**Acceptance Scenarios**:

1. **Given** the redesigned panel, **When** the user operates each listed control, **Then** it produces the same effect as in the previous version, including the existing confirmation prompts.
2. **Given** keyboard-only use, **When** the user tabs through the panel, **Then** every control is reachable and shows a visible focus indicator.

---

### User Story 5 - Looks right in light and dark (Priority: P2)

The panel follows the system appearance and is equally legible in light and dark mode, with a calm, restrained look: one neutral family, color reserved for status (ok, warning, problem), system typography, and real drawn icons instead of emoji.

**Why this priority**: The panel will sit on screen for hours next to an editor; it must be quiet and legible in both appearances.

**Independent Test**: View the panel in both system appearances and check contrast of body and secondary text, and that no emoji are used as icons.

**Acceptance Scenarios**:

1. **Given** the system is in dark mode, **When** the panel is open, **Then** all text meets contrast requirements (4.5:1 body, 3:1 large text) and status colors are distinguishable.
2. **Given** either appearance, **When** the panel shows the alerts toggle or status states, **Then** they use consistent drawn icons, not emoji characters.

### Edge Cases

- No Claude Code or Cowork sessions in the last week: the panel shows a helpful empty state (what to do to make it fill in), plus limits, model fit and model health if available.
- A session with no turns yet: the verdict reads "No turns yet" and the numbers area is not shown.
- Tollgate server stops while the panel is open: the panel says it can't reach Tollgate and how to restart, without losing its layout.
- Very long session labels, project paths and prompt texts: they truncate with an ellipsis and remain readable in full on hover; nothing pushes the panel wider than its window.
- Large numbers (e.g., $100+ session cost, 1M-token context): they fit in their slot without clipping at 340px.
- The setup form is being typed into while data refreshes every few seconds: typing is never wiped (existing behavior kept).
- User quits Tollgate from the panel: the panel shows the stopped message.
- Health checks running or failed: the running and failed states remain visible as today.

## Requirements *(mandatory)*

### Functional Requirements

**Placement and size**

- **FR-001**: When Tollgate opens its window, the window MUST be about 340px wide and placed against the right edge of the main screen's usable area, spanning its full usable height.
- **FR-002**: If the usable screen area cannot be determined, the window MUST still open as a narrow window at a default size.
- **FR-003**: The layout MUST work at any window width from 300px to 900px without horizontal scrolling, clipping or overlapping content.

**Information hierarchy**

- **FR-004**: The top of the panel MUST show, without scrolling at 340×800: the verdict (title and one-line explanation), the cache countdown, next-turn cost, context size relative to the warning threshold, and plan-limit usage (5-hour and weekly) when available.
- **FR-005**: The drift alert for the model in use MUST appear in the top area when present.
- **FR-006**: The remaining live numbers (this prompt's cost, session cost and turns/prompts or subagent cost, model and compaction count) MUST remain visible near the top, in a compact form.
- **FR-007**: The session picker and alerts toggle MUST stay reachable at the top of the panel at all times, including while scrolled.

**Collapsible detail**

- **FR-008**: Secondary sections (money breakdown, cache rebuilds, compaction what-if, priciest prompts, model fit, model health) MUST be collapsible, each showing a one-line summary in its header when collapsed.
- **FR-009**: The open/closed state of each section MUST be remembered for this viewer across reloads, and the panel MUST work if that memory is unavailable.
- **FR-010**: Model health MUST open automatically when it reports drift, and the setup form MUST open when shown for the first time or when the user chooses to change checks.

**Preserved content and controls**

- **FR-011**: Every piece of information shown today MUST still be shown (same facts, same wording except where layout requires shortening a label), including notes such as "API-equivalent prices" and "nothing leaves this machine".
- **FR-012**: Every control listed in User Story 4 MUST keep its current behavior, confirmations and error messages.
- **FR-013**: Desktop notifications, the window title updates, the one-second countdown tick and the three-second refresh MUST keep working as today.

**Visual design**

- **FR-014**: The panel MUST follow the system light/dark appearance with both palettes meeting WCAG AA contrast for text.
- **FR-015**: Status MUST be conveyed by wording and icon as well as color.
- **FR-016**: Icons MUST be drawn (one consistent stroke style), not emoji or unicode symbols.
- **FR-017**: Every interactive element MUST have visible hover, focus, active and disabled states where applicable.
- **FR-018**: Numbers MUST use tabular figures so values don't jitter as they tick.
- **FR-019**: Motion MUST be limited to short state transitions (expand/collapse, status change) and MUST be disabled when the user asks the system for reduced motion.

**Constraints**

- **FR-020**: The panel MUST keep working offline with no external resources (no web fonts, scripts or images from the internet), since it's served locally and bundled into a single file.
- **FR-021**: The server's data and endpoints MUST be unchanged; the redesign is limited to the page and the window placement.

### Key Entities

- **Panel section**: A titled group of information (e.g., Plan limits, Cache rebuilds) with a collapsed one-line summary, an expanded body, and a remembered open/closed state.
- **Status level**: ok, warning, problem or idle, which drives the wording, icon and color of the verdict, numbers and tags.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: At 340×800, the verdict, cache countdown, next-turn cost, context size and both plan-limit percentages are all visible without scrolling, in each of these states: warm cache, cache expiring soon, cache expired, no turns yet.
- **SC-002**: The window opens docked to the right edge at full usable height in 100% of launches on a Mac with a supported browser; on other systems it opens as a narrow window.
- **SC-003**: Every control from User Story 4 (12 actions) completes with the same outcome as the previous version.
- **SC-004**: At widths 300, 340, 480 and 900px, in light and dark, there is no horizontal scrolling and no clipped or overlapping text.
- **SC-005**: All text meets WCAG AA contrast in both appearances; zero emoji used as icons.
- **SC-006**: The existing automated test suite still passes, and the single-file bundle still builds.

## Assumptions

- "Docked" means placed and sized at launch; the window is a normal window (it can be covered or moved), as the user chose over an always-on-top native panel.
- The right edge of the main screen is the default side; a left-edge option is out of scope.
- The ChatGPT edits the user mentioned weren't found on disk; the user chose to redesign the version currently on disk.
- The window continues to open as a Chrome/Edge/Brave/Chromium app-mode window, falling back to the default browser as today.
- Section open/closed state is a per-viewer convenience and may be lost (e.g., cleared site data) without harm.
- The design is driven by the Impeccable skill's Operate-mode guidance; its helper scripts (which download a prebuilt binary) were deliberately not installed, so its visual-roll and screenshot tooling is not used.

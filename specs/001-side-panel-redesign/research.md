# Research: Side Panel Redesign

## R1. Finding the screen's usable area on macOS

- **Decision**: Run `osascript -l JavaScript` with `ObjC.import("AppKit")` and read `NSScreen.screens[0]`'s `frame` and `visibleFrame`. Convert from Cocoa's bottom-left origin to top-left with `top = frame.h − (visible.y + visible.h)`.
- **Rationale**: `NSScreen.screens[0]` is always the screen with the menu bar (the "main" display). `visibleFrame` already excludes the menu bar and Dock. Measured on this Mac it took 0.19 s and returned `frame 1512×982`, `visible y=73 h=876`, so top = 33 (the menu bar) and the Dock is 73 px.
- **Alternatives considered**: `system_profiler SPDisplaysDataType` is slow (seconds) and has no Dock info. The Finder desktop bounds from AppleScript span every display and ignore the Dock. A Swift helper would need a compiler.

## R2. Positioning a Chromium app-mode window

- **Decision**: Pass `--window-position=X,Y` alongside the existing `--window-size=W,H`. Also dock from inside the page: on the first load of each window (flagged in `sessionStorage`), call `window.resizeTo` and `window.moveTo` using `screen.availLeft/availTop/availWidth/availHeight`.
- **Rationale**: Chrome usually honors the flags, but it can ignore them when a running browser instance takes over the launch. Chrome lets `--app` windows (popup-type windows) be moved and resized by script, so the in-page step covers that case plus Windows and Linux, where there's no screen query. Because the `sessionStorage` flag is set once per window, a width the user picks afterwards survives reloads.
- **Alternatives considered**: An always-on-top native panel was rejected by the user. Persisting bounds server-side is unnecessary.

## R3. Collapsible sections that survive re-renders

- **Decision**: Use native `<details>`/`<summary>` per section, with stable `data-sec` ids. The detail area is still rebuilt every 3 s, but each section's `open` attribute is written from a remembered map (`tg-open` in localStorage). A `toggle` listener updates the map when the user opens or closes a section. Model health is forced open when it reports drift.
- **Rationale**: Native elements give keyboard support and accessibility for free. Rebuilding the HTML would otherwise reset `open`, so the state must come from the map.
- **Alternatives considered**: Diffing the DOM to keep nodes is too heavy for a dependency-free page. A custom accordion means reinventing affordances, which Impeccable's Operate rules argue against.

## R4. Visual direction (Impeccable, Operate mode)

Impeccable's helper scripts weren't installed, so its concept-seed roll is unavailable. Following the skill's fallback, the direction comes from the Operate guidance and the craft floor.

- **Scene**: A developer has a narrow strip beside the editor or terminal for hours, glancing at it between turns, in a lit room or late at night. So the panel follows the system appearance in both modes, and neither mode is styled as the "real" one.
- **Color strategy**: Restrained. Neutrals are tinted slightly toward a cool graphite. Color has jobs only: green for ok, amber for warning, red for problem, and one accent (a quiet ink blue) for focus, links and the selection. Status is also carried by an icon and wording (FR-015).
- **Type**: The system UI stack. A tight 1.125–1.2 scale with only a few steps (11/12/13/15/22 px). Tabular numerals everywhere numbers appear. The countdown is the single largest element, because it's the number that changes and the one people glance for.
- **Structure**: A sticky top bar (product mark, session picker, alerts icon button). The status block is a full-width verdict line with an icon, then a compact "readout" grid of label/value pairs in 2 columns at 340 px (3 at ≥ 480 px), then plan-limit meters. Secondary sections are `<details>` rows with a chevron, title and right-aligned summary.
- **Refusals from the craft floor**: No emoji icons (the 🔕/🔔 alerts icons are replaced with SVG). No one-sided border bars (`.finding` loses its left border and becomes a tinted block). No nested cards, no eyebrow labels and no gradient text. No hero-metric tile grid: the readout grid is a plain label/value list, not decorated tiles.
- **States**: hover, focus-visible ring (accent, 2 px offset), active, disabled, loading (the existing "Reading your Claude sessions…" becomes a skeleton), error and empty.
- **Motion**: The `<details>` chevron rotates in 150 ms. Status color transitions take 200 ms. Everything is disabled under `prefers-reduced-motion`.

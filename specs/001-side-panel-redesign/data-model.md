# Data Model: Side Panel Redesign

The server's `/api/state` payload is unchanged. This feature adds only client-side view state.

## Panel section

| Field | Type | Notes |
|-------|------|-------|
| `id` | string | Stable: `limits`, `fit`, `health`, `money`, `rebuilds`, `compact`, `prompts`, `setup` |
| `title` | string | Shown in the summary row |
| `summary` | string | One-line collapsed summary (see `contracts/panel-layout.md`) |
| `open` | boolean | From the remembered map. Defaults to the value in the layout contract |
| `forced` | boolean | True when state forces it open (health with drift; setup when it is first needed or "change" is clicked) |

**Validation**: An unknown id in the stored map is ignored. A stored value that isn't JSON falls back to the defaults.

**State transitions**: closed ⇄ open on user toggle (persisted). `forced` overrides open while true and isn't persisted.

## Remembered open map (`localStorage["tg-open"]`)

A JSON object `{ [sectionId]: boolean }`. Each read and write is wrapped in try/catch. If storage is unavailable, the defaults are used.

## Dock flag (`sessionStorage["tg-docked"]`)

Set to `"1"` after the page has docked its window once. This stops the page from re-docking on reload, so a width the user chose is kept.

## Status level

`ok | warn | bad | idle`, derived as today from `verdict()` and tile classes. It maps to an icon (check, clock-alert, alert-triangle, pause) and color tokens.

## Dock bounds (server, `dockBounds()`)

Input is `{ frame: {x,y,w,h}, visible: {x,y,w,h} }` in Cocoa coordinates and a `width` (default 340). Output is `{ x, y, w, h }` in top-left screen coordinates:

- `w = min(width, visible.w)`
- `x = visible.x + visible.w − w`
- `y = frame.h − (visible.y + visible.h)`
- `h = visible.h`

Invalid or missing input returns `null`, and the caller uses the fallback size `340×860` with no position.

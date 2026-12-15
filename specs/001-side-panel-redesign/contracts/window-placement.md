# Contract: Window placement

## `openWindow(url)` (packages/sessions/popup.mjs)

- **macOS**: compute bounds with `screenBounds()` (osascript JXA, 1.5 s timeout, `null` on any failure) passed through `dockBounds()`.
  - With bounds: `open -na <browser> --args --app=<url> --window-size=W,H --window-position=X,Y`
  - Without bounds: `--window-size=340,860`
  - Browser order and the default-browser fallback are unchanged.
- **Windows/Linux**: `--window-size=340,860` (was 480,860). The page docks itself (below).

## `dockBounds({ frame, visible }, width = 340)` (exported, pure)

See `data-model.md`. It returns integers and never returns a width larger than the visible width. It returns `null` for non-finite or non-positive sizes.

## In-page docking (popup.html)

Runs on first load only when `sessionStorage["tg-docked"]` is unset and the window looks like an app window (`window.toolbar.visible === false` or `window.menubar.visible === false`):

```
w = min(340, screen.availWidth)
resizeTo(w, screen.availHeight); moveTo(screen.availLeft + screen.availWidth - w, screen.availTop)
```

Errors are ignored, and the flag is set either way. A normal browser tab never moves.

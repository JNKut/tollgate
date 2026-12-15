# Quickstart: validate the side panel

## Prerequisites

- Node ≥ 20, `npm install` done in the project root
- Google Chrome (or Edge/Brave/Chromium) installed
- At least one Claude Code session in the last week, which shows the live state

## Run

```bash
npm test                       # all existing tests plus dockBounds tests pass
npm run popup                  # opens the docked panel
npm run popup -- --no-open     # serve only; open http://127.0.0.1:7457 yourself
```

## Check

1. **Docking (US2)**: The window opens about 340 px wide, flush right, from under the menu bar to above the Dock. Run `npm run popup` again: a second window docks the same way.
2. **Glance (US1, SC-001)**: Without scrolling, the verdict, cache countdown, next-turn cost, context and both plan-limit meters are visible.
3. **Collapse (US3)**: Toggle each section, reload, and check the state is kept. Each closed section shows its summary.
4. **Controls (US4, SC-003)**: Session picker, alerts, setup submit/cancel/change/stop, hint tip/ask/off, guard on/off, login on/off, quit, feedback.
5. **Widths and themes (SC-004/005)**: Screenshot at 300/340/480/900 px in light and dark using headless Chrome against `--no-open`:
   `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --window-size=340,900 --screenshot=out.png --force-dark-mode http://127.0.0.1:7457`
6. **Bundle (SC-006)**: Run `npm run bundle`. `dist/tollgate.mjs` rebuilds, and `node dist/tollgate.mjs app` serves the new page.

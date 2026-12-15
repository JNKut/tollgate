# Contract: Panel layout (top to bottom)

| # | Region | Always visible? | Contents (unchanged facts) | Collapsed summary | Default |
|---|--------|-----------------|----------------------------|-------------------|---------|
| 1 | Top bar (sticky) | yes | Mark, session picker (`#pick`), alerts icon button (`#bell`, `aria-pressed`) | – | – |
| 2 | Verdict | yes | `verdict()` title and body with a status icon; drift banner from `yourDrift()` beneath it | – | – |
| 3 | Readout | yes (when the session has turns) | Cache (countdown, large), Next turn, Context with meter, This prompt, Session, Model, plus their sub-lines | – | – |
| 4 | Plan limits | yes (not collapsible) | 5-hour and Weekly meters, % used, resets, pace and usual-pace lines, source note | – | – |
| 5 | Setup (`#setup`) | when needed | Existing form, unchanged fields and ids | – | open when shown |
| 6 | Model health | collapsible | Per-model tags, suite rows, findings, causes, stale note, checks line | worst status ("no change" / "learning normal" / "DRIFT") | closed, **forced open on drift** |
| 7 | Model fit | collapsible | Rows, notes, hint/guard links | "n of m quick" or hint mode | closed |
| 8 | Where the money went | collapsible | Stack bar, legend, subagents row, recorded tally, notes | session total | open |
| 9 | Cache rebuilds | collapsible | Rows and note | "none" or "n · +$x" | closed |
| 10 | Would compacting help? | collapsible | What-if rows or note | best saving, or "nothing to gain" | closed |
| 11 | Priciest prompts | collapsible | Prompt rows with hover titles | top prompt cost | closed |
| 12 | Footer | yes | cwd · app, local-only note, updated time, feedback link, login/quit line | – | – |

Element ids that the scripts and handlers use (`#pick`, `#bell`, `#live`, `#setup`, `#detail`, `#foot`, `#setup-form`, `#setup-msg`, `[data-act=…]`) are kept.

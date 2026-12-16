---
description: Open the optional Tollgate dashboard, a window with agent costs and grades, session costs, cache countdown and plan limits
argument-hint: "[stop | statusline]"
allowed-tools: Bash(node *)
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/dashboard.mjs" "$ARGUMENTS"`

Show the output above to the user as printed. If it printed a `statusLine` setting and the user wants it, check whether `~/.claude/settings.json` already has a `statusLine` and ask before replacing it.

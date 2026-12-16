---
description: Show which subagents ran in this project, with duration and API-equivalent cost
allowed-tools: Bash(node *)
---

Tollgate's run summary for this project (last 6 hours):

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/run-summary.mjs"`

Show the summary above to the user exactly as printed. Do not add analysis. If they ask for a different window, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/run-summary.mjs" --hours N` with a number for N.

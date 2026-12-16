---
description: Before fanning out, ask Tollgate how to group tasks into agents and how many to run at once
argument-hint: "[what you're about to split into agents]"
allowed-tools: Bash(node *)
---

The user (or you) is about to split work across subagents: $ARGUMENTS

1. Break the work into tasks. For each one, list the files or folders it will touch (best guess from the codebase) and whether it edits code.
2. Pipe them to Tollgate as JSON on stdin, for example:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/split.mjs" <<'JSON'
{"tasks":[{"name":"Map the auth flow","paths":["src/auth/"],"edits":false},{"name":"Fix login redirect","paths":["src/auth/login.ts"],"edits":true}]}
JSON
```

3. Show the user Tollgate's plan as printed, then follow it when launching agents: tasks it groups go to one agent, groups marked Haiku get `model: "haiku"`, and launch only as many at once as it says (queue the rest until earlier ones finish).

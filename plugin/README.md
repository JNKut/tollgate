# Tollgate plugin for Claude Code

Helps you control multi-agent runs: it tells you when to queue or skip another agent, then shows which agents drove usage.

## What it does

- **Before an agent launches** (PreToolUse on the `Agent` tool): if at least one agent is already running in this project and your 5-hour plan limit is at 80% or more, or on pace to run out before it resets, Claude Code asks you first, with a one-line reason such as "3 agents already running here · 5-hour limit 82%, on pace to run out at 4:10 PM (resets 5:00 PM). Launch another anyway?". With no plan-limit data it asks at 3 running agents. Otherwise it says nothing and your normal permission settings apply. It never auto-approves anything.
- **After it launches** (PostToolUse): records that the launch went ahead. A warning with no launch within 10 minutes counts as "held".
- **SubagentStart / SubagentStop**: tracks which agents are running (agent id and type only).
- **`/tollgate:tollgate-run`**: prints which agents ran in this project (last 6 hours), each one's type, duration and API-equivalent cost, parent / subagent / combined totals, warnings shown and launches held, and where the limit data came from and how fresh it is.

Dollar figures are **API-equivalent** (token usage at API prices), not what your plan is billed.

Hooks are fail-open: on any error, or after about 1.5 seconds, they exit with no decision, so a broken Tollgate never blocks an agent. In `dontAsk` mode and `claude -p` runs nobody can answer a prompt (Claude Code turns "ask" into a denial there), so the check is logged but no prompt is raised.

## Install

Needs Node 20 or later on your PATH (hooks run `node`). From a clone of this repo, run `npm run plugin` first if you changed the sources; the built scripts in `plugin/scripts/` are committed.

Try it for one session, from a local folder:

```bash
claude --plugin-dir ./plugin
```

Or install from the local marketplace in this repo:

```bash
claude plugin marketplace add .
claude plugin install tollgate@tollgate-plugins
```

(Inside a session: `/plugin marketplace add .` then `/plugin install tollgate@tollgate-plugins`.) Run `/reload-plugins` after edits.

From GitHub: `claude plugin marketplace add JNKut/tollgate`, then `claude plugin install tollgate@tollgate-plugins`. (Inside a session: `/plugin marketplace add JNKut/tollgate` then `/plugin install tollgate@tollgate-plugins`.)

Check the plugin with `claude plugin validate ./plugin`.

## Live limit data (status line)

A plugin can't install a status line. Plan-limit data comes from Tollgate's status line, which saves a snapshot to `~/.tollgate/limits.jsonl`. Without it the plugin still works but falls back to counting running agents. Set it up as described under "Live status line" in the repo's top-level README:

```json
"statusLine": { "type": "command", "command": "node /path/to/tollgate/packages/sessions/statusline.mjs" }
```

Limit data older than 30 minutes is ignored.

## Where data goes and privacy

Everything is local. No network calls. Files live in `~/.tollgate/runs/` (`TOLLGATE_HOME` overrides `~/.tollgate`), folder mode 0700, files 0600:

- `agents.jsonl`: time, start/stop, project path, session id, agent id, agent type.
- `decisions.jsonl`: time, tool use id, project path, running count, limit percent and times, whether it warned, the reason line.

No prompt text, tool input, agent output or transcript content is stored. The summary command reads your own transcripts on disk to price them, and prints only totals. Both files are append-only and trim themselves: past 1 MB they are rewritten keeping the last 3 days (and at most 512 KB).

Known limits: an agent that dies without a stop event is counted as running for up to 2 hours; "held" is inferred, not observed.

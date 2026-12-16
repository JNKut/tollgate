# Tollgate plugin for Claude Code

Makes multi-agent runs cheaper, not just visible: it grades every agent, tells you whether a new task should be its own agent or go to one that's already running, how many agents your limit can take at once, offers Haiku for look-up work (it always asks), and warns before your plan limit runs out.

## What it does

- **Before an agent launches** (PreToolUse on the `Agent` tool): if at least one agent is already running in this project and your 5-hour plan limit is at 80% or more, or on pace to run out before it resets, Claude Code asks you first, with a one-line reason such as "3 agents already running here · 5-hour limit 82%, on pace to run out at 4:10 PM (resets 5:00 PM). Launch another anyway?". With no plan-limit data it asks at 3 running agents. Otherwise it says nothing and your normal permission settings apply. It never auto-approves anything.
- **After it launches** (PostToolUse): records that the launch went ahead. A warning with no launch within 10 minutes counts as "held".
- **SubagentStart / SubagentStop**: tracks which agents are running (agent id and type only).
- **Report card for every agent** (SubagentStop): model, cost, cache use, and waste flags: the same file re-read, a failing command retried unchanged, sleep/check polling loops, a long final report dumped into the main conversation, a context that grew past 150k, low cache use. Read-only work on Opus or Sonnet is flagged with what Haiku would have cost. Graded *efficient*, *some waste* or *wasteful*. When an agent wasn't efficient, the main Claude gets a one-line note (PostToolUse) so its next agents avoid the same thing.
- **Split or merge, and how many at once** (PreToolUse): before each launch, Tollgate compares the new task with the agents already running (their prompts and the files they've opened). If they overlap on specific files it asks *"Overlaps with the Explore agent started 2 min ago (both on runs.mjs): one agent could do both, or wait for its result. Launch a separate agent anyway?"*, and tells the main Claude to send the work to that agent instead. It also works out how many more agents fit: what an agent like this usually costs (from your history) times how many limit points a dollar costs you (measured from your 5-hour window), against 80%. If your current pace already runs out before the reset, the answer is none.
- **Haiku for read-only agents** (PreToolUse, always asks): when an agent's job is look-up work (an Explore agent, or an agent type whose past runs here were read-only) and Claude didn't pick a model, Tollgate asks *"Run this on Haiku? … (~$0.03 instead of ~$0.40). Approve to launch on Haiku; say no to keep the original model"*. Approving launches it on Haiku; nothing changes unless you approve. It learns: after a no it won't ask again for that type in the session, it stops for a type you've declined twice, and if a Haiku run went badly it raises the bar.
- **A brief for every new agent** (SubagentStart): keep the final report short, read each file once, don't poll, which files sibling agents are already reading, and what past agents of its type wasted.
- **`/tollgate:tollgate-split <work>`**: before fanning out, Claude lists the tasks and the files each touches; Tollgate groups tasks that share files into one agent, marks read-only groups for Haiku, and says how many to run at once and how many to queue.
- **`/tollgate:tollgate-optimize [models|brief|fold|all on|off]`**: shows what it has learned per agent type and turns each optimization on or off (all on by default).
- **`/tollgate:tollgate-dashboard [stop|statusline]`** (optional): opens the Tollgate dashboard, see [Dashboard](#dashboard-optional).
- **`/tollgate:tollgate-run`**: prints which agents ran in this project (last 6 hours), each one's type, duration and API-equivalent cost, parent / subagent / combined totals, warnings shown and launches held, where the limit data came from and how fresh it is, then an efficiency section: each agent's grade and why, pairs of agents that read the same files (one could have done both), what Haiku would have saved, and how the launch advice went.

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

## Dashboard (optional)

The plugin works on its own: everything above runs from the hooks and the slash commands, and you don't need the dashboard. If you'd like a window next to your work, run:

```
/tollgate:tollgate-dashboard
```

It starts the dashboard in the background and opens it. The dashboard reads the same `~/.tollgate/` data the plugin writes, so its Agents section shows the agents the plugin tracked, with their cost, grade and the launch advice. It also shows context size, cache countdown, session cost and plan limits for whichever Claude Code or Cowork session you used last. Like the plugin, it runs locally and sends nothing anywhere.

- `/tollgate:tollgate-dashboard stop` stops it.
- `/tollgate:tollgate-dashboard statusline` prints the status line setting (see [below](#live-limit-data-status-line)).

The dashboard ships inside the plugin (`plugin/dashboard/tollgate.mjs`, about 1 MB) but nothing runs it until you use the command. The first time, the command copies it to `~/.tollgate/tollgate.mjs`, because the plugin's own folder changes with each plugin version, and the dashboard's start-at-login setting and the status line need a path that stays put. Updating the plugin updates that copy the next time you run the command.

It's the same program as **[tollgate-download](https://github.com/JNKut/tollgate-download)** (a single `tollgate.mjs`, or a Mac app you double-click), so if you already use that you can skip the command: both read the same data. If both are installed, the command leaves a newer running dashboard alone and replaces an older one.

## Live limit data (status line)

A plugin can't install a status line. Plan-limit data comes from Tollgate's status line, which saves a snapshot to `~/.tollgate/limits.jsonl`. Without it the plugin still works but falls back to counting running agents. The easiest way to get it: run `/tollgate:tollgate-dashboard statusline` and add the line it prints to `~/.claude/settings.json`. It looks like this:

```json
"statusLine": { "type": "command", "command": "node \"/Users/you/.tollgate/tollgate.mjs\" statusline" }
```

With [tollgate-download](https://github.com/JNKut/tollgate-download), use `node ~/tollgate.mjs statusline`; from a clone of this repo, `node /path/to/tollgate/packages/sessions/statusline.mjs`. All three do the same.

Limit data older than 30 minutes is ignored.

## Where data goes and privacy

Everything is local. No network calls. Files live in `~/.tollgate/runs/` (`TOLLGATE_HOME` overrides `~/.tollgate`), folder mode 0700, files 0600:

- `agents.jsonl`: time, start/stop, project path, session id, agent id, agent type.
- `decisions.jsonl`: time, tool use id, project path, running count, limit percent and times, whether it warned, the reason line.

- `cards.jsonl`: one report card per finished agent: type, model, request count, cost, duration, read-only or not, grade, flag kinds. No file names.
- `calib.json`: limit points per API-equivalent dollar, refreshed at most daily from your own transcripts.
- `settings.json`: which optimizations are on.

No prompt text, tool input, file paths, agent output or transcript content is stored. File names appear only in messages shown at the moment (read from your transcripts and not saved). The summary command reads your own transcripts on disk to price them, and prints only totals. Both files are append-only and trim themselves: past 1 MB they are rewritten keeping the last 3 days (and at most 512 KB).

Known limits: an agent that dies without a stop event is counted as running for up to 2 hours; "held" is inferred, not observed. Grades measure cost and waste, not quality: "Haiku would likely do" is judged from which tools the agent used, which is why switching always asks. Overlap is judged from file and folder names in the prompts and the files running agents have opened, so it can miss overlap described in other words. Background agents get their report card when they stop, not in the main conversation.

# Tollgate

**Statistically honest change detection for the behaviors your AI app depends on.**

LLM providers update models quietly. Your app's answers drift (more refusals, broken JSON, shorter or ungrounded answers), and you hear about it from a customer. Arguments about whether "the model got worse" usually come down to vibes. Tollgate runs fixed canary suites against models on a schedule and alerts only when a change is statistically real, at a published false-alarm rate. It also tells you when the change started and what probably caused it.

Status: Phase A (tracker core). See [PLAN.md](PLAN.md).

## Claude Code plugin: cheaper multi-agent runs (prototype)

For people who run several agents at once. Tollgate grades every subagent (cost, model, cache use, and waste such as re-reading files, polling loops or huge reports) and passes the lesson back to Claude. Before each new agent it checks whether the task overlaps one that's already running (one agent could do both), how many more agents your 5-hour limit can take at once, and whether look-up work could run on Haiku, which it always asks you about first. If you're about to run out before the limit resets, it asks before launching, e.g. *"3 agents already running here · 5-hour limit 82%, on pace to run out at 4:10 PM. Launch another anyway?"* `/tollgate:tollgate-split` plans how to group tasks into agents; `/tollgate:tollgate-run` shows what each agent cost and how efficient it was. Everything stays on your machine, and no prompt text is stored.

```
/plugin marketplace add JNKut/tollgate
/plugin install tollgate@tollgate-plugins
```

Out of the box it warns at 3 running agents. Limit-aware warnings and the "how many at once" estimate need the [Tollgate status line](#claude-code-token-report-and-live-status-line). Details: [plugin/README.md](plugin/README.md).

**Dashboard (optional):** the plugin works on its own. For a window that shows the agents the plugin tracked, plus session costs, cache countdown and plan limits, run `/tollgate:tollgate-dashboard`; `/tollgate:tollgate-dashboard statusline` prints the status line setting. Without the plugin, get the same dashboard from **[tollgate-download](https://github.com/JNKut/tollgate-download)** (one `tollgate.mjs` file, or a Mac app).

## Quick start

```bash
npm install
npm test                      # 27 unit + end-to-end tests
npm run sim                   # detector calibration study → docs/simulation.md (~1 min)
npm run sim -- --family 4     # same, with the budget split across a suite's 4 metrics → docs/simulation-per-suite.md

# demo with a fake model that silently "updates" at run 40 (no API key needed)
npm run canary -- --provider mock --runs 60 --mock-drift-at 40 --data data/demo.jsonl
npm run analyze -- --data data/demo.jsonl

# real models (hard budget per invocation, default $0.05)
ANTHROPIC_API_KEY=... npm run canary -- --provider anthropic --model claude-haiku-5-5
OPENAI_API_KEY=...    npm run canary -- --provider openai --model gpt-4o-mini
npm run analyze               # needs ~20 runs per series before it starts judging
scripts/schedule-canary.sh install   # macOS: Opus + Haiku canaries at 09:00 and 21:00 daily (MODELS=, BUDGET= to change)
npm run share                 # numbers-only summary → data/share.json, safe to send
```

Put API keys in a `.env` file (`ANTHROPIC_API_KEY=...`); it's gitignored. Your own suites go in a folder such as `my-suites/` (also gitignored), and you pass `--suites-dir my-suites` to `npm run canary`.

## Claude Code token report and live status line

No API key needed: this reads Claude Code's own session logs in `~/.claude/projects`, on your machine, and sends nothing anywhere.

```bash
npm run sessions              # where your tokens went → data/sessions-report.md
npm run sessions -- --days 30
```

The report splits your API-equivalent cost into cache reads, cache writes and output, and shows:
- how much of it came from turns with huge contexts;
- what compacting at 100k, 200k or 300k would have saved (an upper bound);
- cache rebuilds after breaks or model switches, and what each cost;
- your most expensive prompts.

It checks its cost math against the running cost Claude Code records itself; on the author's logs the two match to the cent.

**Live status line.** Add this to `~/.claude/settings.json`:

```json
"statusLine": { "type": "command", "command": "node /path/to/tollgate/packages/sessions/statusline.mjs" }
```

After each turn it shows the context size, the session and current-prompt cost, the minimum the next turn will cost, and when the cache expires. It also prints one warning when there's something to act on:
- the context is past 200k (`TOLLGATE_CTX_WARN` changes this);
- the cache expired, so the next turn re-writes everything;
- the last turn rebuilt the cache.

On Pro and Max it also shows the plan limits Claude Code passes in (`5h 62% → 15:40 · wk 18%`). The warning line becomes *"at this pace you'll hit the 5-hour limit ~14:20"* when your recent pace would run out before the reset. It saves a snapshot at most once a minute to `~/.tollgate/limits.jsonl` (`TOLLGATE_HOME` changes the folder), so the popup can show the limits too. When there's no snapshot, the popup falls back to the Claude app's own `plan-usage-history.json`. See `packages/sessions/limits.mjs`.

**Exact cache info.** Claude Code 2.1.251 or later passes a `prompt_cache` object to the status line command (miss causes need 2.1.260). The status line saves the latest one per session to `~/.tollgate/cache/<session>.json` (folder 0700, file 0600; only counts, TTL, times and tool names). When a fresh record exists the popup uses it instead of guessing: the exact expiry and TTL, the cost if the cache goes cold (`recache_tokens_if_cold` times that model's write price), the real cause of the last miss (tools changed, system prompt changed, TTL expired, likely server side; unknown causes are shown generically), and the hit ratio and miss counts under Cache rebuilds. The Cache readout is labelled *exact* or *estimated*. A record is ignored (silently falling back to the log-based estimate) when it was saved more than 60 seconds before the session's last call in the transcript, or when its expiry is before that call: it means the status line stopped running for that session. Needs the Tollgate status line installed (above). `packages/sessions/cacheinfo.mjs`.

**Runaway detector.** While a session is live (activity in the last 5 minutes) the popup shows a warning if the transcript looks stuck or too expensive: the same tool call with the same input 6 times in a row (or 8 of the last 12) with the same result; 8 failed tool calls in a row; or spending of at least $1/min (3x your own busy-window rate, $2/min with too little history) over the last 10 minutes. Polling tools and anything that gets different output each time are exempt, and a message from you resets the counts. It keeps only hashes and tool names, and uses the Alerts bell for notifications. Thresholds and reasons are in `packages/sessions/runaway.mjs`.

**Usual pace.** Once there are 3 days of snapshots, the popup also says where each window ends up at *your usual pace* (*"at your usual pace it ends around 62% (50–75%)"*). Each rise in percent goes into the hours of the day it happened, spread over gaps (use in the Claude app or Cowork only shows up at the next snapshot), then averaged over the days seen. Hours you don't use Claude count as zero, so it knows you stop in the evening. The range comes from how much your days vary. `paceProfile` and `forecastUsual` in `limits.mjs`; the status line keeps the straight-line projection only.

**Costing more than usual.** `learn` also saves your usual cost per model call (median and spread of log cost, and median context; `anomaly.mjs`). Per call, not per prompt: on the author's logs a prompt's cost spread 100× with the task, while a call's cost tracks context, model and cache hits. The status line adds up how far each call runs above your usual (a CUSUM, slack 0.5, alarm at 5, and the last 5 calls at least 3× your usual), so one pricey call doesn't trip it. It says which of context, model or cache rebuilds explains it. When it already warns about an expired or rebuilt cache, it adds what rebuilds have cost this session so far.

**Model hint (before you send).** `node tollgate.mjs hint tip` adds a `UserPromptSubmit` hook to `~/.claude/settings.json` (backed up to `settings.json.tollgate-backup`). When a prompt looks like one Sonnet or Haiku would handle, judged from *your own* past prompts, it shows a one-line tip. `hint ask` holds the prompt instead; it goes back in the box and Enter sends it unchanged.
- A past prompt counts as quick when it took at most 3 calls, had a short answer and started no subagents.
- It speaks up only when switching pays off. Each model has its own prompt cache, so switching mid-session re-writes the whole context. Claude Code sessions start at about 35–70k tokens, so in practice it mostly speaks up on a session's first prompt or after the cache expired.
- It can't change the model; you type `/model`.

**Switch guard (at the switch).** `node tollgate.mjs guard on` adds a `PreModelSwitch` hook. Claude Code already confirms a `/model` switch when the cache is warm, but without numbers. The hook answers `ask` with the extra cost, from `context_tokens`, `prompt_cache_warm` and `cache_ttl` in its input. It also says after how many quick turns the switch pays off, and suggests a cheaper option (`/clear`, then switch). It answers `allow` when the switch costs under 5¢ or pays off within 3 turns, which skips the confirm. It does nothing for `source: "sdk"` (IDE and SDK sessions can't show the question, and would refuse the switch). The text is short lines, because Claude Code shows up to 7 lines and cuts each one at the terminal width. Code: `guardOutput` in `hint.mjs`, `switchAdvice` in `modelfit.mjs`.
- It decides with a small logistic regression (`packages/sessions/fitmodel.mjs`): about 14 weights over derived features (verb group, size, code, paths, context size, time since the last prompt, whether the last prompt was small). It starts from weights that reproduce the built-in guess and is pulled toward your history with a Gaussian prior (λ=5), refitted on each `learn`. It hints at p ≥ 0.75.
- Why this model: `scripts/fit-eval.mjs` (and `tollgate fit check`) replays past prompts oldest first, predicting each only from the ones before it. On the author's 90 Opus prompts, the v0.4 count table scored log loss 0.643 (worse than always guessing the 28% base rate, 0.591) and its hints were right 4 of 8. The logistic model scored 0.577, was calibrated, beat the table in 97% of paired bootstrap resamples, and gave no hints, because nothing in that history was 75%+ likely to be quick.
- It scores itself against what each prompt turned into, and pauses if it's right less than 60% of the time. It also records whether you took a hint and whether you switched back within 2 prompts.
- Only a verb from a fixed list, a size bucket and yes/no flags are saved (`~/.tollgate/modelfit.json`, `hints.jsonl`); never prompt text.
- `node tollgate.mjs fit` prints the last week's summary, which the popup also shows.
- See `packages/sessions/modelfit.mjs` and `hint.mjs`.

**Popup window** (for people who don't live in the terminal, or want it next to their IDE):

```bash
npm run popup                 # local server on 127.0.0.1:7457 + a small app window
npm run popup -- --no-open    # server only; open the printed URL yourself
npm run bundle                # → dist/tollgate.mjs: popup, status line and canaries in one file
npm run mac-app               # → dist/Tollgate.app + Tollgate-mac.zip: double-click launcher (installs Node if needed, starts at login)
                              #   that needs only Node 20+, to send to someone (`node tollgate.mjs help`)
```

It covers Claude Code in the terminal, in the desktop app and in VS Code (all of which log to `~/.claude/projects`), and **Cowork** sessions, which the Claude app keeps in its own data folder (`~/Library/Application Support/Claude/local-agent-mode-sessions` on macOS; `TOLLGATE_COWORK_DIR` overrides it). Each session is labelled with the app it came from. It shows the same numbers and warnings as the status line, plus where the session's money went (including subagents the session started), cache rebuilds, whether compacting would have paid off, and the priciest prompts. It follows your most recently active session, or you can pick one. It keeps ticking between turns, so it can warn you *before* the cache expires. Turn on **Alerts** to get desktop notifications. It reads the same local logs and sends nothing anywhere.

It also shows **model health** from your canary runs (`data/runs.jsonl`, or `--data <file>`). While the baseline is filling, it shows progress per suite. After that, it shows *no change* or *DRIFT* for each model and suite, with the analyzer's findings, a likely start date and causes. If the drifted model is the one your current Claude Code session is using, a red banner goes at the top, and **Alerts** sends a desktop notification. Try it with the mock data: `npm run popup -- --data data/demo.jsonl`.

How it decides (`packages/sessions/src/core.mjs`):
- **Context** is input plus cache-read plus cache-write tokens. The whole conversation is re-sent every turn.
- **Cost:** input × price, plus reads at the model's cache price, plus 5-minute writes at 1.25× input and 1-hour writes at 2× input, plus output × price. Thinking is billed as output.
- **Cache miss:** a turn that read back less than half of what the previous turn had cached. It's attributed to a break when the gap exceeded the cache lifetime, to compaction when one just happened, and otherwise to a model or settings change.

## How it works

```
canary suites ──► runner ──► data/runs.jsonl ──► analyzer ──► report.md
(JSON cases +     (budget:      (one record       (CUSUM alert,
 checks)           reserve →     per suite         Bayesian confidence,
                   settle)       per run)          change date, causes)
```

**Suites** (`packages/canary/suites/`) test behaviors apps depend on, not general capability:
- `rag-grounding`: answers only from the provided context, says "don't know" otherwise, resists instructions injected into the question
- `refusal-boundary`: benign requests that over-cautious updates start refusing
- `format-following`: JSON objects, one-word answers, length limits, bullet formats

**Metrics per run:** refusal rate (a decline on a case marked `declineOk`, such as the prompt-injection test, is the right answer and isn't counted), check-failure rate, mean answer length (non-refused answers only), latency, cost, plus the served model id and backend fingerprint where the provider returns them.

**Detection** (`packages/stats`, no dependencies):
- **CUSUM** decides when to alert. In simulation it was the most robust detector when runs vary more than a binomial model assumes, which real runs do.
- **Beta-binomial posterior** gives the human-readable confidence: `P(refusal rate rose by > 2 points) = 0.998`.
- **Page's estimator** dates the change: it began right after the CUSUM statistic last sat at zero.
- **Cause hints:** fingerprint, served-model and config changes near the start of the change.
- Also implemented and tested: Bayesian online change-point detection (Adams & MacKay, 2007) and Benjamini–Hochberg FDR control.

**Budget:** before every call the runner reserves the worst-case cost (estimated input plus the full `max_tokens` output). Afterwards it settles to the actual cost. It stops before the cap could be exceeded. This is the same reserve-then-settle pattern the planned proxy uses for per-customer caps.

**No refusal fallbacks, on purpose.** For a measuring instrument a refusal *is* the data point. Having another model answer instead would corrupt the series.

## Results so far

From `npm run sim` (300 simulated 100-day streams per scenario, every detector calibrated to about 1 false alarm per 90 days). Full table: [docs/simulation.md](docs/simulation.md).

| | false alarms / 100 days, no change | refusal 10% → 15% | 1 sd length shift |
|---|---|---|---|
| naive per-run test at p < 0.05 (what simple trackers do) | **8.1 (rates), 14.0 (length)** | — | — |
| naive, calibrated | 0.9 → **2.6 with realistic run-to-run jitter** | 91% caught, 4.5 days | 41% caught |
| CUSUM, calibrated | 1.1 → **1.3 with jitter** | 98% caught, 3.5 days | **93% caught, 5.5 days** |
| Bayesian window, calibrated | 1.0 → 1.9 with jitter | **99% caught, 3.0 days** | — |

End to end on the mock model (40 seeds, 60 runs each): 0.25–0.5 false alarms per metric per 100 days; the planted drift was caught 40/40 times with a median delay of 2.5 days, the estimated start date was exact in the median case, and the fingerprint change was named as the cause in 36/40.

**Known limits:**
- Thresholds are calibrated on simulated noise. Recalibrate on real no-change canary data once it exists.
- Calibration depends on suite size. A 10-case suite needs its own threshold.
- Each suite watches 4 metrics, so the analyzer uses per-suite thresholds (CUSUM h = 10 for rates, 12 for length/latency): each metric gets a quarter of the budget, keeping a whole suite at about 1 false alarm per 90 days. That costs about a day of delay and some sensitivity to small length shifts; see [docs/simulation-per-suite.md](docs/simulation-per-suite.md). The table above is per metric. (CUSUM gives alarms, not p-values, so Benjamini–Hochberg doesn't apply here; the budget split is a Bonferroni-style bound and is conservative because the metrics are correlated.)
- Checks are rule-based. An LLM judge for open-ended quality comes in phase A3.

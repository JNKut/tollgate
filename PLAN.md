# Tollgate: plan v2 (tracker first)

## Context
Idea Miner and two validation scrapes showed:
- **Quality drift is the big, unsolved pain.** A Claude Code regression issue has ~3,900 reactions; "model got worse" threads end in "it's all vibes."
- **Spending caps are already built** (Costile, OpenRouter, LiteLLM). They become a feature of the paid product, not the headline.
- **You have an unusual edge:** you run a multi-tenant AI SaaS (DocumentorAI) *and* have real statistics training.

**Existing public trackers, and the gap:**
- [GardenBench](https://arxiv.org/html/2610.23866v1): academic, 11 capability suites, daily live dashboard, under $50 per run.
- [DailyBench](https://github.com/jacobphillips99/daily-bench): open source, HELM Lite four times a day.
- Both measure *capabilities* (can it do math?), not the *behaviors apps depend on* (does it stay grounded in the docs, refuse at the same rate, keep the JSON format, keep the same answer length?).
- Neither publishes a calibrated false-alarm rate. Naive trackers cry wolf: see ["My LLM drift tracker flagged four regressions this week. All four were wrong"](https://dev.to/agentdev9/my-llm-drift-tracker-flagged-four-regressions-this-week-all-four-were-wrong-2i6e).

**Positioning:** *"Statistically honest change detection for the behaviors your AI app depends on."*
1. A public tracker of app-style behaviors across major models, with confidence levels and a published false-alarm rate.
2. Every alert explains *why*: model vs prompt vs knowledge base vs traffic mix.
3. Paid product: run the same canaries and detection on **your** prompts and live traffic, plus per-customer spending caps through the proxy.

## Phase A: Tracker core (weeks 1–3) ← start here
1. **`packages/stats`**: pure TypeScript, no dependencies, heavily tested.
   - Beta-binomial posterior for rates (refusal, groundedness pass, format-valid): P(p_now < p_base − δ).
   - Two-sided CUSUM for continuous metrics (length, latency) on standardized values, with thresholds chosen by simulation.
   - Bayesian online change-point detection (Adams & MacKay 2007) to say *when* the change happened.
   - Benjamini–Hochberg FDR across many models × metrics.
2. **`packages/sim`**: simulation harness. It generates metric streams with known change points (none / small / large shifts, low traffic, noisy judge) and measures each detector's **detection delay** and **false alarms per 100 days**. These are the published numbers and the resume headline.
3. **`packages/canary`**: canary suite format (JSON) plus a runner.
   - Each case has a prompt, optional context, and checks: regex/JSON-schema/length/refusal heuristics, and later an LLM judge.
   - Provider adapters: Anthropic (official SDK), OpenAI (official SDK), and a mock provider for tests.
   - Records model id, `system_fingerprint` where returned, latency, tokens and cost for every run.
   - Starter suites: RAG groundedness ("answer only from context"), refusal boundary, JSON format, instruction following, verbosity.
4. **Storage:** SQLite locally (same pattern as Idea Miner); Postgres when hosted.

## Phase B: Public tracker (weeks 3–5)
- Scheduled runs: 2× daily, about 6 models × about 50 cases, using cheap models first. Estimated $1–5/day. Set a hard daily budget in the runner itself.
- A static site that shows each model × metric time series, marks change points with confidence, and has a "what changed" page with before/after outputs.
- **Rule: no public "model X regressed" post** until the simulation shows < 1 false alarm per 90 days for that detector, *and* a human has checked the examples.

## Phase C: Paid product (weeks 5–9)
- "Run canaries on my prompts": the user uploads their system prompt and 20–50 real questions, and gets the same detection plus alerts.
- Proxy (from plan v1): live-traffic sampling, LLM-judge scoring, per-tenant and per-user hard caps with atomic Redis reservation, cause attribution (prompt hash, fingerprint, KB-change annotations, per-topic breakdowns).
- DocumentorAI is the first user.

## Architecture
- Monorepo `tollgate/` with npm workspaces (no extra tooling): `packages/stats`, `packages/sim`, `packages/canary`, later `apps/site`, `apps/proxy`, `apps/web`.
- TypeScript, Node 22, vitest. Deploy later on Railway (cron for the runner) plus a static host for the site.

## Resume bullets this targets
- Built an open-source LLM drift tracker with Bayesian and CUSUM change-point detection; calibrated by simulation to < 1 false alarm per 90 days while detecting a 10-point pass-rate drop within N runs.
- Published daily behavior tracking for N models; detected [real event] with before/after evidence.
- Ran it on my own AI SaaS's prompts and live traffic.

## Verification
- `npm test`: unit tests for each statistic (known closed-form posteriors, CUSUM on synthetic shifts, BOCPD finds a planted change point, BH matches reference values).
- `npm run sim`: a table of detection delay and false-alarm rate per detector and scenario.
- `npm run canary -- --provider mock` runs end to end with no API key. With `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` set, it runs one real suite within a hard budget.

## Open items
- "Tollgate" and the domain are placeholders. Check availability.
- Validation outreach (`VALIDATION.md`): reworded quality-first, with 10 named targets, four messages and a tracker (Nov 13). Sending is manual.

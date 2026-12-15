# Tollgate: validation kit

Goal: find out whether builders of small AI products want **alerts when their app's answer quality changes** (and later, per-customer spending caps through the proxy), before building the paid product.

**Go** if at least 3 of 10 conversations end in "yes, I'd try it on my app," or 40+ waitlist signups from posts.
**Pivot** if people only care about caps: Costile, OpenRouter and LiteLLM already cover those, so you'd need a sharper angle.
**Stop** if nobody has felt either pain.

A second, cheaper signal now exists: the popup works for Claude Code users today, with no API key. If 5 of the first 10 Claude Code users who try it still have it running a week later, that's an audience to launch to, whatever the app builders say. (This threshold is a suggestion; adjust it before you start, not after.)

## What the scrape found (Idea Miner, Nov 2026)

**Cost pain: real, and people solve it by hand**
- Agent retry loop ran for hours, and the dev built an open-source budget-blocking proxy. Low traction, which means caps alone don't stand out: https://news.ycombinator.com/item?id=47765314
- "Lost $200+ on one run" from agent loops: https://news.ycombinator.com/item?id=46899775
- A 10-word Gemini AI Studio prompt cost £121: https://news.ycombinator.com/item?id=46440008
- Cursor on-demand billing: $20 in 4 days, unnoticed: https://news.ycombinator.com/item?id=46966879
- Devs hard-coding caps themselves ("$50/day spending cap in code", "$8.50/hr hard budget cap via OpenRouter"): https://news.ycombinator.com/item?id=47070535, https://news.ycombinator.com/item?id=47401183
- Software Recs: wants a gateway with a hard kill-switch for Azure OpenAI (found in the first Idea Miner run)

**Quality pain: bigger, and nobody can measure it**
- Claude Code quality-regression issue with ~3,900 reactions, where the author had to analyze session logs by hand to prove it: https://github.com/anthropics/claude-code/issues/42796
- Claude Code cache-lifetime regression (1 h → 5 min, "20–32% increase in cache creation costs"), worked out by hand from 119,866 API calls in `~/.claude/projects`. That's exactly what the popup now measures live: https://github.com/anthropics/claude-code/issues/46829
- Replies to "model got worse" posts keep saying "it's all based on vibes": https://news.ycombinator.com/item?id=47803197
- Ask HN: "how do you get alerted when the quality of your agent's responses drops before a customer tells you?" Says cost and latency are solved, quality isn't: https://news.ycombinator.com/item?id=48689447

**Positioning:** lead with *quality changes you can prove*; caps are a feature, not the headline.

**Competitors to read before the first call** (found in the same scrape; not yet looked at in depth):
- Silicon Psyche PSA, "a behavioural health monitor for LLMs and AI agents": https://news.ycombinator.com/item?id=48192607
- "Is your AI hallucinating? The big labs won't tell you but we will": https://news.ycombinator.com/item?id=49246077
- aibenchy.com, a public model benchmark that also scores refusals: https://news.ycombinator.com/item?id=49004698
- GardenBench and DailyBench (in PLAN.md) track capabilities, not app behaviors.

Know in one sentence how Tollgate differs from each. Someone on a call will ask.

## Who to talk to: 10 people

Click each link to find the author's name, profile and contact (HN profiles often list an email or site; GitHub profiles list a site or X/Bluesky). HN has no DMs, so for HN posts either email them or reply in the thread.

**App builders: the paid-product question.** These matter most for Go / Stop.

| # | Who | Link | Why they fit | How to reach |
|---|---|---|---|---|
| 1 | Author of the Ask HN about quality alerts | https://news.ycombinator.com/item?id=48689447 | Runs an agent in production and asked for exactly this | Reply in the thread (message B) |
| 2 | Socratize founders | https://news.ycombinator.com/item?id=48221788 | Use Claude both to play the counterpart *and to score employees*. A model update silently shifts their scores | Email (message A) |
| 3 | Judicex author | https://news.ycombinator.com/item?id=48277539 | Legal AI that "abstains instead of hallucinating". The abstention rate is a refusal rate, which is what Tollgate tracks | Email (message A) |
| 4 | AI medical-records hub author | https://news.ycombinator.com/item?id=48322833 | Answer quality is critical. Built after a family cancer diagnosis, so be considerate | Email (message A) |
| 5 | LitigationBench team | https://news.ycombinator.com/item?id=49015617 | They benchmark legal AI. Ask how they'd notice a model changing between runs. Possibly a partner rather than a customer | Email (message A) |
| 6 | Dwarf.land author | https://news.ycombinator.com/item?id=47401183 | Routes between AI models and hard-codes a budget cap ($8.50/hr), so feels both pains | Email (message A) |
| 7 | "AI agent that does marketing for my apps" author | https://news.ycombinator.com/item?id=47451559 | Indie builder with an agent running unattended | Email (message A) |
| 8 | Costile author | https://news.ycombinator.com/item?id=47765314 | Built a budget-blocking proxy that got little traction. Learn why caps alone didn't stick | Email (message A, adjusted: ask about their launch) |

**Claude Code users: the popup question.** Send these only after step 3, once the popup installs with one command. Until then they'd have to clone a repo.

| # | Who | Link | Why they fit | How to reach |
|---|---|---|---|---|
| 9 | Author of claude-code#46829 (cache-lifetime regression) | https://github.com/anthropics/claude-code/issues/46829 | Did by hand what the popup does live | Contact on their GitHub profile (message C) |
| 10 | Author of claude-code#42796 (quality regression) | https://github.com/anthropics/claude-code/issues/42796 | Proved a model regression from logs by hand; model health is the measured version | Contact on their GitHub profile (message C) |

Backups: the Claude Code "quality degraded overnight" commenter (https://news.ycombinator.com/item?id=46792746), the "lost $200+" poster (https://news.ycombinator.com/item?id=46899775), and your own DocumentorAI peers: other AI-widget builders, not your local-business customers.

**Don't** post about Tollgate in the GitHub issue threads themselves. Hundreds of people are subscribed, and a plug reads as spam and gets hidden. Contact authors one to one.

## Messages (send them yourself, edit freely)

**A. App builders (email)**

> Subject: quick question about [product] and model updates
>
> Hi [name], I saw [product] on HN. [One specific, genuine thing: e.g. "scoring the rep's argument, not just replying, is a clever loop"].
>
> I run a small AI support-chatbot SaaS. What worries me most isn't the bill. It's answers quietly getting worse after a provider updates the model, and hearing about it from a customer first. I've been building a tracker for that: fixed test prompts run against the models twice a day, and it alerts only when a change is statistically real (tuned to about one false alarm per 90 days).
>
> Not selling anything. Could I ask you 15 minutes of questions? Mainly: has a model update ever changed how [product] behaves, and how did you find out?

**B. Reply in the Ask HN thread (public, answer first, no link)**

> Same problem here with a RAG support bot. What I do now: a small fixed set of canary prompts (stays grounded in the docs, doesn't over-refuse, keeps the JSON format) runs twice a day, and a CUSUM change detector alerts only when a shift is bigger than normal run-to-run noise. Naive per-run thresholds fired about weekly in simulation; calibrated, it's roughly one false alarm per 90 days per suite. It catches provider-side changes, not your own prompt or knowledge-base edits, and you need about 10 days of runs before it can judge anything.
>
> Still early. Happy to compare notes: what does your agent do, and what's the failure you're most afraid of?

Only share a link if they ask for one.

**C. Claude Code users (after step 3)**

> Hi [name], your analysis in claude-code#[issue] is a big part of why I built this. I made a small local tool that reads the same `~/.claude/projects` logs and shows, live: how long the cache will last, what each cache rebuild cost, and when compacting or starting fresh is cheaper. It can also run daily canary prompts and flag when a model's behavior changes. Nothing leaves your machine.
>
> Would you try it and tell me what's wrong with it? And how do you track this today: still by hand?
>
> [one-line install]

**D. Question post for r/SaaS, r/LangChain, r/indiehackers, Indie Hackers**

> **How do you catch quality regressions in your AI app after a model update?**
>
> Cost and latency are easy to monitor. But when a provider quietly updates a model, our support bot's answers can shift (more refusals, broken JSON, shorter or less grounded answers), and the first sign is a customer complaint.
>
> What are you doing about it? Evals in CI? Spot checks? Waiting for complaints? Has a model update ever broken something for you?

Link the waitlist in a comment only if people engage and ask.

## Interview questions (listen more than you pitch)

Quality first, then cost:
1. How do you know your app's answers are still good this week? When did you last find a bad answer, and how?
2. Has a provider model update ever changed your app's behavior? How did you notice, and how long did it take?
3. If you got an alert saying "refusals on your support prompts rose from 4% to 24% since Tuesday, confidence 0.999", what would you do with it?
4. Walk me through the last time your AI bill surprised you. What happened, and what did you change?
5. How do you limit spend today, overall and per customer? What would break if one customer sent 100× normal traffic?
6. What do you use now (Helicone, Langfuse, LiteLLM, OpenRouter, evals in CI, nothing)? What's missing?
7. Would you let a tool run canaries on your real prompts? Route production traffic through it? What would you need to trust it (open source, self-host, SOC 2, latency numbers)?
8. If this existed tomorrow, what would make you try it this week? What would you pay per month?

## Tracker

Fill in one row per person. "Pain" is cost / quality / both / neither.

| # | Who | Sent (date, channel) | Replied | Call | Pain | Current tool | Would try (y/n) | Price mentioned | Notes |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Ask HN 48689447 author | | | | | | | | |
| 2 | Socratize | | | | | | | | |
| 3 | Judicex | | | | | | | | |
| 4 | Medical-records hub | | | | | | | | |
| 5 | LitigationBench | | | | | | | | |
| 6 | Dwarf.land | | | | | | | | |
| 7 | Marketing-agent builder | | | | | | | | |
| 8 | Costile | | | | | | | | |
| 9 | claude-code#46829 author | | | | | | | | |
| 10 | claude-code#42796 author | | | | | | | | |

## Where to post the landing page
- Show HN *after* there's a working demo, not before (HN punishes vaporware). The popup with live model health is that demo once it installs with one command.
- Now: post message D in r/SaaS, r/indiehackers, r/LangChain and the Indie Hackers forum.

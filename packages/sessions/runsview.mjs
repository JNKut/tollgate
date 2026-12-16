/**
 * What the panel shows about multi-agent runs: a thin adapter over runs.mjs (the plugin's data layer).
 * All rules (running count, stale cutoff, warnings, held, pending) live there; this only shapes them for the page.
 */
import { HELD_AFTER_MS, decisionStats, projectKey, readAgents, readDecisions, runningAgents } from "./runs.mjs";
import { defaultDataDir } from "./limits.mjs";
import { CALIB_FRESH_MS, DEFAULT_AGENT_USD, LIMIT_FRESH, capacity, modelName, readCalib, readCards, runsOut, saveCalib, typeStats } from "./efficiency.mjs";

export { projectKey };

/**
 * For one project, or null when the plugin has written nothing.
 * { project, running: [{agent,type,t}] oldest first, decision: the latest tripped check under 10 min old that
 *   wasn't launched | null, today: { warnings, held, pending } }
 */
export function runsState({ dataDir = defaultDataDir(), project, now = Date.now(), limits = null, attribution = null } = {}) {
  if (!project) return null;
  // the panel already measured the 5-hour window: keep the hooks' dollars-to-limit-points figure fresh (every 30 min)
  const f = attribution?.fiveHour;
  if (f && !f.approx && f.pct > 0 && f.totalUsd > 0 && readCalib(dataDir, now + CALIB_FRESH_MS - 30 * 60_000) === null) saveCalib(dataDir, { pct: f.pct, usd: f.totalUsd }, now);
  const agents = readAgents(dataDir), decisions = readDecisions(dataDir), cards = readCards(dataDir);
  if (!agents.length && !decisions.length && !cards.length) return null;

  const startOf = new Map(); // agent id -> its latest start event
  for (const e of agents) if (e.project === project && e.ev === "start") startOf.set(e.agent, e);
  const running = runningAgents(agents, { project, now }).map((id) => ({ agent: id, type: String(startOf.get(id)?.type ?? ""), t: startOf.get(id)?.t ?? now })).sort((a, b) => a.t - b.t);

  const latest = decisions.filter((d) => d.kind === "check" && d.project === project).at(-1);
  const launched = latest?.id && decisions.some((d) => d.kind === "outcome" && d.id === latest.id);
  const decision = latest && latest.tripped && now - latest.t < HELD_AFTER_MS && !launched
    ? { t: latest.t, reason: String(latest.reason ?? ""), running: latest.running ?? null, fiveHourPct: latest.fiveHourPct ?? null, etaMs: latest.etaMs ?? null, resetsAt: latest.resetsAt ?? null, source: latest.source ?? "none" }
    : null;

  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const { warnings, held, pending } = decisionStats(decisions, { project, since: midnight.getTime(), now });
  // report cards for today's finished agents here, newest first
  const recent = cards.filter((c) => c.project === project && c.t >= midnight.getTime()).slice(-4).reverse()
    .map((c) => ({ agent: c.agent, type: String(c.type ?? ""), model: modelName(c.model), grade: c.grade, flags: Array.isArray(c.flags) ? c.flags : [], usd: c.usd, t: c.t }));
  // how many more agents fit before the 5-hour window hits 80%
  const w = limits?.fiveHour && limits.ageMs <= LIMIT_FRESH ? limits.fiveHour : null;
  const room = w ? capacity({ pct: w.pct, pctPerUsd: readCalib(dataDir, now), agentUsd: typeStats(cards, null, now).medianUsd ?? DEFAULT_AGENT_USD, runsOutBeforeReset: runsOut(w, now) }) : null;
  return { project, running, decision, today: { warnings, held, pending }, recent, room };
}

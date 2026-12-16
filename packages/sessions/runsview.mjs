/**
 * What the panel shows about multi-agent runs: a thin adapter over runs.mjs (the plugin's data layer).
 * All rules (running count, stale cutoff, warnings, held, pending) live there; this only shapes them for the page.
 */
import { HELD_AFTER_MS, decisionStats, projectKey, readAgents, readDecisions, runningAgents } from "./runs.mjs";
import { defaultDataDir } from "./limits.mjs";

export { projectKey };

/**
 * For one project, or null when the plugin has written nothing.
 * { project, running: [{agent,type,t}] oldest first, decision: the latest tripped check under 10 min old that
 *   wasn't launched | null, today: { warnings, held, pending } }
 */
export function runsState({ dataDir = defaultDataDir(), project, now = Date.now() } = {}) {
  if (!project) return null;
  const agents = readAgents(dataDir), decisions = readDecisions(dataDir);
  if (!agents.length && !decisions.length) return null;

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
  return { project, running, decision, today: { warnings, held, pending } };
}

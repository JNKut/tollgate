/**
 * Minimal reader for the multi-agent run data the Tollgate plugin writes (see the v1 contract):
 *   <data dir>/runs/agents.jsonl      start / stop events from SubagentStart / SubagentStop
 *   <data dir>/runs/decisions.jsonl   "check" (queue-advice) and "outcome" (launched) records
 * It exists so the panel can show running agents and the latest warning before runs.mjs lands;
 * swap `runsState` for runs.mjs's reader after merge. Read-only, plain Node, never throws.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultDataDir } from "./limits.mjs";

export const STALE_AGENT_MS = 2 * 3600_000; // an agent whose last start is older than this is presumed dead
export const RECENT_CHECK_MS = 10 * 60_000; // a tripped check this recent is the live decision; later it is held or launched
const TAIL_BYTES = 1024 * 1024;

/** The contract's project key: realpath of cwd, walked up to the git root if there is one. */
export function projectKey(cwd) {
  if (!cwd) return null;
  let dir;
  try { dir = realpathSync(cwd); } catch { return null; }
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return dir;
  }
}

/** Parsed lines of a JSONL file (its last 1 MB), or null when it doesn't exist. Bad lines are skipped. */
function readJsonl(file) {
  try {
    const size = statSync(file).size;
    let text = readFileSync(file, "utf8");
    if (size > TAIL_BYTES) text = text.slice(text.indexOf("\n", text.length - TAIL_BYTES) + 1);
    const out = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try { const o = JSON.parse(line); if (o && typeof o === "object" && Number.isFinite(o.t)) out.push(o); } catch { /* half-written line */ }
    }
    return out;
  } catch { return null; }
}

/** Agent ids with a start and no later stop in `project`, whose last start is under 2 hours old, oldest first. */
export function runningAgents(events, { project, now = Date.now() }) {
  const live = new Map();
  for (const e of [...events].sort((a, b) => a.t - b.t)) {
    if (e.project !== project || !e.agent || !e.type) continue;
    if (e.ev === "start") live.set(e.agent, { agent: e.agent, type: String(e.type), t: e.t, session: e.session ?? null }); // a repeat start refreshes, never doubles
    else if (e.ev === "stop") live.delete(e.agent);
  }
  return [...live.values()].filter((a) => now - a.t < STALE_AGENT_MS).sort((a, b) => a.t - b.t);
}

/**
 * What the panel shows for one project, or null when the plugin has written nothing at all.
 * { project, running: [{agent,type,t}], decision: latest tripped check < 10 min old and not yet launched | null,
 *   today: { warnings, held } }  ("held" is derived: a tripped check with no launched outcome within 10 minutes)
 */
export function runsState({ dataDir = defaultDataDir(), project, now = Date.now() } = {}) {
  if (!project) return null;
  const agents = readJsonl(join(dataDir, "runs", "agents.jsonl"));
  const decisions = readJsonl(join(dataDir, "runs", "decisions.jsonl"));
  if (!agents && !decisions) return null;
  const running = runningAgents(agents ?? [], { project, now });

  const checks = (decisions ?? []).filter((d) => d.kind === "check" && d.project === project).sort((a, b) => a.t - b.t);
  const launched = new Map((decisions ?? []).filter((d) => d.kind === "outcome" && d.outcome === "launched").map((d) => [d.id, d.t]));
  const wasLaunched = (c) => launched.has(c.id) && launched.get(c.id) - c.t <= RECENT_CHECK_MS;
  const latest = checks.at(-1);
  const decision = latest && latest.tripped && now - latest.t < RECENT_CHECK_MS && !launched.has(latest.id)
    ? { t: latest.t, reason: String(latest.reason ?? ""), running: latest.running ?? null, fiveHourPct: latest.fiveHourPct ?? null, etaMs: latest.etaMs ?? null, resetsAt: latest.resetsAt ?? null, source: latest.source ?? "none" }
    : null;

  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const tripped = checks.filter((c) => c.tripped && c.t >= midnight.getTime());
  // still inside its 10 minutes and not launched yet: pending, not held
  const held = tripped.filter((c) => !wasLaunched(c) && now - c.t >= RECENT_CHECK_MS).length;
  return { project, running, decision, today: { warnings: tripped.length, held } };
}

/**
 * Multi-agent run tracking: which subagents are running, whether to warn before launching
 * another, and which agents drove usage. Written by the Tollgate Claude Code plugin's hooks,
 * read by the dashboard and the /tollgate-run command. Everything is local; no prompt text,
 * tool input or transcript content is stored (only ids, agent types, counts and times).
 *
 * Files, in <data dir>/runs/ (dir 0700, files 0600, append-only JSON lines, "v":1):
 *   agents.jsonl     {v,t,ev:"start"|"stop",project,session,agent,type}
 *   decisions.jsonl  {v,t,kind:"check",id,project,session,running,fiveHourPct,etaMs,resetsAt,source,tripped,reason}
 *                    {v,t,kind:"outcome",id,outcome:"launched"}
 *   "held" is never written: a tripped check with no "launched" outcome within 10 minutes.
 *
 * Bounded: after an append, a file over MAX_BYTES (1 MB) is rewritten (temp file + rename) keeping
 * only the last KEEP_MS (3 days) of lines, and if that is still over 512 KB, only the newest lines
 * that fit. A corrupt or half-written line is skipped on read, never fatal. A line appended in the
 * instant of a rotation can be lost; that is acceptable for advisory data.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, parse as parsePath } from "node:path";
import { callCost, fmtUsd, parseTranscript } from "./src/core.mjs";
import { defaultDataDir, readLimits } from "./limits.mjs";

export const AGENTS_FILE = "agents.jsonl";
export const DECISIONS_FILE = "decisions.jsonl";
export const RUNS_DIR = "runs";
const MIN = 60_000;
const HOUR = 60 * MIN;
export const STALE_MS = 2 * HOUR; // an agent can die without a stop event
export const HELD_AFTER_MS = 10 * MIN;
export const PCT_TRIP = 80; // 5-hour used %
export const RUNNING_FALLBACK = 3; // with no limit data, warn at this many running agents
export const LIMIT_FRESH_MS = 30 * MIN; // older limit data is ignored (the status line stopped running)
export const MAX_BYTES = 1024 * 1024;
export const KEEP_MS = 3 * 24 * HOUR;
const SHRINK_TO = 512 * 1024;

export const runsDir = (dataDir = defaultDataDir()) => join(dataDir, RUNS_DIR);

// ---- untrusted input ----

/** An id (session, agent, tool use) from hook stdin, or null if it isn't a short plain token. */
export const cleanId = (v) => (typeof v === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(v) ? v : null);
/** An agent type, e.g. "Explore" or "my-plugin:reviewer", or null (empty and odd values are skipped). */
export const cleanType = (v) => (typeof v === "string" && /^[A-Za-z0-9_.:@ -]{1,100}$/.test(v) ? v : null);

/** Project key: realpath of cwd, walked up to the git root if there is one. */
export function projectKey(cwd) {
  if (typeof cwd !== "string" || !cwd || cwd.length > 4096 || cwd.includes("\0")) return null;
  let dir;
  try { dir = realpathSync(cwd); } catch { return null; }
  const start = dir;
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const up = dirname(dir);
    if (up === dir) return start;
    dir = up;
  }
}

// ---- storage ----

function parseLine(line) {
  try {
    const d = JSON.parse(line);
    return d && typeof d === "object" && d.v === 1 && Number.isFinite(d.t) ? d : null;
  } catch { return null; }
}

/** Every valid entry in a runs file, oldest first. Missing file or corrupt lines never throw. */
export function readJsonl(dataDir, file) {
  try { return readFileSync(join(runsDir(dataDir), file), "utf8").split("\n").filter(Boolean).map(parseLine).filter(Boolean); } catch { return []; }
}
export const readAgents = (dataDir = defaultDataDir()) => readJsonl(dataDir, AGENTS_FILE);
export const readDecisions = (dataDir = defaultDataDir()) => readJsonl(dataDir, DECISIONS_FILE);

/** Rewrite a file keeping recent entries, newest-first up to SHRINK_TO bytes. */
function rotate(path, now) {
  const lines = readFileSync(path, "utf8").split("\n").filter((l) => {
    const d = parseLine(l);
    return d && d.t >= now - KEEP_MS;
  });
  let size = 0, from = lines.length;
  while (from > 0 && size + lines[from - 1].length + 1 <= SHRINK_TO) size += lines[--from].length + 1;
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, lines.slice(from).join("\n") + (from < lines.length ? "\n" : ""), { mode: 0o600 });
  renameSync(tmp, path);
}

/** Append one entry (v and t filled in). Creates the dir 0700 and the file 0600. */
export function appendEntry(dataDir, file, entry, now = Date.now()) {
  const dir = runsDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, file);
  appendFileSync(path, JSON.stringify({ v: 1, t: now, ...entry }) + "\n", { mode: 0o600 });
  if (statSync(path).size > MAX_BYTES) rotate(path, now);
}

/** Record a SubagentStart/SubagentStop. Returns false (writes nothing) for internal agents or bad ids. */
export function logAgentEvent(dataDir, { ev, project, session, agent, type }, now = Date.now()) {
  const a = cleanId(agent), s = cleanId(session), ty = cleanType(type);
  if ((ev !== "start" && ev !== "stop") || !a || !s || !ty || typeof project !== "string") return false; // empty type = internal agent
  appendEntry(dataDir, AGENTS_FILE, { ev, project, session: s, agent: a, type: ty }, now);
  return true;
}

/**
 * One PreToolUse check. `extra` (optional, from efficiency.mjs) adds: type, verdict ("alongside"|"fold"|"wait"|"too-many"),
 * capacity (more agents that fit, or null), suggest ("haiku"|null), overlap (shared names count).
 */
export function logCheck(dataDir, { id, project, session, running, advice, extra = null }, now = Date.now()) {
  const x = extra ? {
    type: cleanType(extra.type), verdict: typeof extra.verdict === "string" ? extra.verdict : null,
    capacity: Number.isFinite(extra.capacity) ? extra.capacity : null, suggest: extra.suggest === "haiku" ? "haiku" : null,
    overlap: Number.isFinite(extra.overlap) ? extra.overlap : 0,
  } : {};
  appendEntry(dataDir, DECISIONS_FILE, {
    kind: "check", id: cleanId(id), project, session: cleanId(session), running,
    fiveHourPct: advice.fiveHourPct, etaMs: advice.etaMs, resetsAt: advice.resetsAt, source: advice.source,
    tripped: advice.tripped, reason: advice.reason, ...x,
  }, now);
}

/** PostToolUse on Agent: it launched. `model` (resolved) and `agent` id when Claude Code reports them. */
export function logOutcome(dataDir, { id, outcome = "launched", model = null, agent = null }, now = Date.now()) {
  const i = cleanId(id);
  if (!i) return false;
  const m = typeof model === "string" && /^[A-Za-z0-9._\[\]-]{1,64}$/.test(model) ? model : null;
  appendEntry(dataDir, DECISIONS_FILE, { kind: "outcome", id: i, outcome, ...(m ? { model: m } : {}), ...(cleanId(agent) ? { agent: cleanId(agent) } : {}) }, now);
  return true;
}

// ---- running count ----

/**
 * Agent ids with a start and no stop in `project`, whose latest start is under 2 hours old.
 * A repeated start for a running agent (resume, teammate message) refreshes it, never doubles it.
 */
export function runningAgents(events, { project, now = Date.now() }) {
  const live = new Map();
  for (const e of events) {
    if (e.project !== project || !e.agent || !e.type) continue;
    if (e.ev === "start") live.set(e.agent, e.t);
    else if (e.ev === "stop") live.delete(e.agent);
  }
  return [...live].filter(([, t]) => now - t < STALE_MS).map(([id]) => id);
}

// ---- the rule ----

const clock = (ms) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const plural = (n) => `${n} agent${n === 1 ? "" : "s"}`;

/**
 * Should the user be asked before launching another agent?
 * Trips when running >= 1 and the 5-hour window is at >= PCT_TRIP %, or is on pace to hit 100% before
 * it resets. With no (fresh) limit data it falls back to running >= RUNNING_FALLBACK.
 * `limits` is readLimits()'s result. → { tripped, reason, fiveHourPct, etaMs, resetsAt, source }
 */
export function queueAdvice({ running, limits, now = Date.now(), opts = {} }) {
  const pctTrip = opts.pctTrip ?? PCT_TRIP, fallback = opts.fallback ?? RUNNING_FALLBACK, fresh = opts.freshMs ?? LIMIT_FRESH_MS;
  const w = limits?.fiveHour && limits.ageMs <= fresh && (limits.fiveHour.resetsAt == null || limits.fiveHour.resetsAt > now) ? limits.fiveHour : null;
  const here = `${plural(running)} already running here`;
  if (!w) {
    const tripped = running >= fallback;
    return {
      tripped, fiveHourPct: null, etaMs: null, resetsAt: null, source: "none",
      reason: tripped ? `${here} · no plan-limit data (set up the Tollgate status line to make this limit-aware). Launch another anyway?` : `${here} · no plan-limit data, under ${fallback}`,
    };
  }
  const pct = Math.round(w.pct);
  const eta = w.eta ?? null;
  const etaBeforeReset = eta !== null && (w.resetsAt == null || eta < w.resetsAt);
  const tripped = running >= 1 && (w.pct >= pctTrip || etaBeforeReset);
  const bits = [`5-hour limit ${pct}%`];
  if (etaBeforeReset) bits[0] += `, on pace to run out at ${clock(eta)}${w.resetsAt ? ` (resets ${clock(w.resetsAt)})` : ""}`;
  else if (w.resetsAt) bits[0] += ` (resets ${clock(w.resetsAt)})`;
  const src = limits.source === "claude-code" ? "" : " (estimated)";
  return {
    tripped, fiveHourPct: pct, etaMs: eta, resetsAt: w.resetsAt ?? null,
    source: limits.source === "claude-code" ? "exact" : "estimated",
    reason: `${here} · ${bits.join("")}${src}.${tripped ? " Launch another anyway?" : ""}`,
  };
}

/** Convenience for the hook: the advice for launching one more agent in `project`, given what is on disk. */
export function adviceNow({ dataDir = defaultDataDir(), project, appDir, now = Date.now() }) {
  const running = runningAgents(readAgents(dataDir), { project, now }).length;
  const limits = readLimits({ dataDir, ...(appDir ? { appDir } : {}), now });
  return { running, advice: queueAdvice({ running, limits, now }) };
}

// ---- warnings and held ----

/** Checks that warned in the window, and how many were held (no launch within 10 min) or are still pending. */
export function decisionStats(decisions, { project, since = 0, now = Date.now() } = {}) {
  const launched = new Map();
  for (const d of decisions) if (d.kind === "outcome" && d.outcome === "launched" && d.id) launched.set(d.id, d.t);
  let checks = 0, warnings = 0, held = 0, pending = 0;
  for (const d of decisions) {
    if (d.kind !== "check" || d.t < since || (project && d.project !== project)) continue;
    checks++;
    if (!d.tripped) continue;
    warnings++;
    const l = d.id ? launched.get(d.id) : undefined;
    if (l !== undefined && l >= d.t && l - d.t <= HELD_AFTER_MS) continue;
    if (now - d.t >= HELD_AFTER_MS) held++; else pending++;
  }
  return { checks, warnings, held, pending };
}

// ---- run summary ----

const claudeDir = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

/** Transcript cost from a file: { usd, calls, priced }. Subagent files count every call; the parent drops sidechain calls. */
function transcriptCost(path, since, { sidechain }) {
  try {
    const calls = parseTranscript(readFileSync(path, "utf8")).calls.filter((c) => c.ts >= since && (sidechain || !c.sidechain));
    let usd = 0, unpriced = 0;
    for (const c of calls) { const k = callCost(c); if (k.priced) usd += k.total; else unpriced++; }
    return { usd, calls: calls.length, unpriced };
  } catch { return null; }
}

function findTranscript(root, session, rel) {
  try {
    for (const p of readdirSync(join(root, "projects"))) {
      const f = join(root, "projects", p, session, ...rel);
      if (existsSync(f)) return f;
    }
  } catch { /* no transcripts */ }
  return null;
}

/**
 * What a run cost and which agents drove it. Scope is one project or one session; `since` is ms.
 * Dollars are API-equivalent (what the tokens would cost at API prices), not a bill.
 * Agent cost comes from each subagent's own transcript (null if it can't be found); the parent is the
 * session transcript without subagent calls, so parent + subagents = combined with nothing counted twice.
 */
export function runSummary({ project, session, since = 0, dataDir = defaultDataDir(), appDir, claudeHome = claudeDir(), now = Date.now() }) {
  const events = readAgents(dataDir).filter((e) => (session ? e.session === session : e.project === project) && e.t >= since - STALE_MS);
  const byAgent = new Map();
  for (const e of events) {
    let a = byAgent.get(e.agent);
    if (!a) byAgent.set(e.agent, (a = { agent: e.agent, session: e.session, type: e.type, start: e.t, stop: null, durationMs: 0, open: null }));
    if (e.ev === "start") { a.open ??= e.t; }
    else if (a.open !== null) { a.durationMs += e.t - a.open; a.open = null; a.stop = e.t; }
  }
  const agents = [];
  for (const a of byAgent.values()) {
    if ((a.stop ?? a.open ?? a.start) < since) continue;
    const running = a.open !== null && now - a.open < STALE_MS;
    if (running) a.durationMs += now - a.open;
    const stale = a.open !== null && !running;
    const file = findTranscript(claudeHome, a.session, ["subagents", `agent-${a.agent}.jsonl`]);
    const cost = file ? transcriptCost(file, 0, { sidechain: true }) : null;
    agents.push({
      agent: a.agent, session: a.session, type: a.type, start: a.start, stop: a.stop,
      durationMs: stale ? null : a.durationMs, status: running ? "running" : stale ? "no stop seen" : "done",
      usd: cost ? cost.usd : null, calls: cost ? cost.calls : null, unpriced: cost?.unpriced ?? 0, file,
    });
  }
  agents.sort((x, y) => x.start - y.start);

  const sessions = [...new Set(agents.map((a) => a.session))];
  let parentUsd = 0, parentCalls = 0, parentFound = false;
  for (const s of sessions) {
    const file = findParent(claudeHome, s);
    const c = file ? transcriptCost(file, since, { sidechain: false }) : null;
    if (c) { parentFound = true; parentUsd += c.usd; parentCalls += c.calls; }
  }
  const subUsd = agents.reduce((n, a) => n + (a.usd ?? 0), 0);
  const known = agents.filter((a) => a.usd !== null).length;
  const stats = decisionStats(readDecisions(dataDir), { project: session ? undefined : project, since, now });
  const lim = readLimits({ dataDir, ...(appDir ? { appDir } : {}), now });
  return {
    scope: session ? { session } : { project }, since, now,
    agents,
    parent: parentFound ? { usd: parentUsd, calls: parentCalls } : null,
    subagents: { usd: subUsd, count: agents.length, costed: known },
    combined: { usd: subUsd + (parentFound ? parentUsd : 0), complete: parentFound && known === agents.length },
    warnings: stats.warnings, held: stats.held, pending: stats.pending, checks: stats.checks,
    limit: lim?.fiveHour ? { source: lim.source, ageMs: lim.ageMs, fiveHourPct: Math.round(lim.fiveHour.pct), resetsAt: lim.fiveHour.resetsAt, etaMs: lim.fiveHour.eta } : null,
  };
}

function findParent(root, session) {
  try {
    for (const p of readdirSync(join(root, "projects"))) {
      const f = join(root, "projects", p, `${session}.jsonl`);
      if (existsSync(f)) return f;
    }
  } catch { /* none */ }
  return null;
}

const dur = (ms) => (ms == null ? "?" : ms < 60_000 ? `${Math.round(ms / 1000)}s` : ms < HOUR ? `${Math.floor(ms / MIN)}m ${Math.round((ms % MIN) / 1000)}s` : `${Math.floor(ms / HOUR)}h ${Math.round((ms % HOUR) / MIN)}m`);

/** Plain-text rendering of runSummary(), for the /tollgate-run command. */
export function formatSummary(s) {
  const out = [];
  const name = s.scope.project ? parsePath(s.scope.project).base : `session ${s.scope.session}`;
  out.push(`Tollgate run summary: ${name}, since ${new Date(s.since).toLocaleString()}`);
  out.push("Dollars are API-equivalent (token usage at API prices), not what a plan is billed.", "");
  if (!s.agents.length) out.push("No subagents recorded in this window.");
  else {
    out.push("Agent  Type  Started  Duration  Status  API-equivalent cost");
    for (const a of s.agents) out.push(`${a.agent.slice(0, 12)}  ${a.type}  ${clock(a.start)}  ${dur(a.durationMs)}  ${a.status}  ${a.usd === null ? "n/a (transcript not found)" : fmtUsd(a.usd)}${a.unpriced ? " (some calls unpriced)" : ""}`);
  }
  out.push("");
  out.push(`Parent session: ${s.parent ? fmtUsd(s.parent.usd) : "n/a (transcript not found)"} API-equivalent`);
  const noSubCost = s.subagents.count > 0 && s.subagents.costed === 0;
  out.push(`Subagents (${s.subagents.count}): ${noSubCost ? "n/a (no transcripts found)" : `${fmtUsd(s.subagents.usd)} API-equivalent`}${!noSubCost && s.subagents.costed < s.subagents.count ? ` (${s.subagents.count - s.subagents.costed} without a transcript, not counted)` : ""}`);
  // nothing costed at all: say so rather than print a misleading $0.000
  if (!s.parent && (s.subagents.costed === 0)) out.push("Combined: n/a (no transcripts found)");
  else out.push(`Combined: ${fmtUsd(s.combined.usd)} API-equivalent${s.combined.complete ? "" : " (partial)"}`);
  out.push("");
  out.push(`Warnings shown: ${s.warnings} · launches held: ${s.held}${s.pending ? ` · ${s.pending} still waiting on an answer` : ""} · launches checked: ${s.checks}`);
  if (s.limit) out.push(`Plan limit: 5-hour ${s.limit.fiveHourPct}% used, source ${s.limit.source === "claude-code" ? "Claude Code status line (exact)" : "Claude app (estimated)"}, updated ${dur(s.limit.ageMs)} ago${s.limit.ageMs > LIMIT_FRESH_MS ? " (stale, not used for warnings)" : ""}`);
  else out.push("Plan limit: no data. Set up the Tollgate status line to get limit-aware warnings.");
  return out.join("\n");
}

#!/usr/bin/env node
/**
 * Tollgate popup: the status line's information in its own small window, for people
 * who don't live in the terminal (or want it visible next to an IDE).
 *
 *   npm run popup                    # starts a local server and opens the window
 *   npm run popup -- --no-open       # just the server; visit the printed URL yourself
 *   npm run popup -- --port 7460
 *
 * It reads Claude Code's session logs in ~/.claude/projects (terminal and desktop app)
 * and Cowork's per-session logs in the Claude app's data folder, serves one page on
 * 127.0.0.1 only, and sends nothing anywhere. Plain Node, no dependencies.
 * The window follows whichever session was active most recently, or one you pick.
 * Unlike the status line (which only redraws after a turn), it keeps ticking, so it
 * can warn you *before* the cache expires while you're away.
 *
 * It also shows model health from your canary runs (data/runs.jsonl): baseline progress
 * while it collects, then ok / DRIFT per model and suite, using the same analyzer as
 * `npm run analyze`. That part needs the TypeScript analyzer, so start it with
 * `npm run popup` (tsx); under bare `node` the rest still works.
 *
 *   npm run popup -- --data data/demo.jsonl --baseline 20
 *
 * Plan limits (Pro/Max 5-hour and weekly) come from what the status line saved and the
 * Claude app's own usage samples; see limits.mjs.
 *
 * Model fit: how many of the last week's Opus prompts were quick ones, and the switch for the
 * model hint (a prompt hook; see hint.mjs and modelfit.mjs). It relearns every 6 hours.
 *
 * Tune with env vars: TOLLGATE_CTX_WARN (default 200000 tokens), CLAUDE_CONFIG_DIR,
 * TOLLGATE_RUNS (canary data file).
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { attributeAll, windowsFrom } from "./attribution.mjs";
import { exactCache, readPromptCache } from "./cacheinfo.mjs";
import { diagnostics, feedbackUrl } from "./feedback.mjs";
import { defaultDataDir, readLimits } from "./limits.mjs";
import { fitSummary, guardOn, hintMode, learnIfStale, readIndex, switchSummary, writeConfig } from "./modelfit.mjs";
import { projectKey, runsState } from "./runsview.mjs";
import { detectRunaway, toolEventsFile, windowRates } from "./runaway.mjs";
import * as setupLib from "./setup.mjs";
import { advice, appName, callCost, compactionWhatIf, findMisses, liveStatus, normalizeModel, parseTranscript } from "./src/core.mjs";

// the drift analyzer is TypeScript: available under tsx (npm run popup) and vitest, not bare node
let analyzeRuns = null;
try { ({ analyze: analyzeRuns } = await import("../canary/src/analyze.ts")); } catch { /* health section says how to enable it */ }

const REPO = fileURLToPath(new URL("../../", import.meta.url));
// the single-file build stamps its build; a running server with another stamp is an older copy
export const VERSION = typeof __TOLLGATE_VERSION__ === "string" ? __TOLLGATE_VERSION__ : "dev";
const CTX_WARN = Number(process.env.TOLLGATE_CTX_WARN ?? 200_000);
// Claude Code in the terminal and in the desktop app both write here
const ROOT = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
// Cowork (Claude desktop app) keeps each session's transcripts in its own folder in the app's data
const COWORK_BASES = process.env.TOLLGATE_COWORK_DIR ? [process.env.TOLLGATE_COWORK_DIR] : [
  join(homedir(), "Library", "Application Support", "Claude", "local-agent-mode-sessions"), // macOS
  join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Claude", "local-agent-mode-sessions"), // Windows
  join(homedir(), ".config", "Claude", "local-agent-mode-sessions"), // Linux
];
const RECENT_MS = 7 * 86400_000;
const MAX_SESSIONS = 15;

const subdirs = (d) => { try { return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };

/**
 * Cowork session folders that hold Claude Code-format transcripts:
 *   <base>/<account>/<org>/local_<id>/.claude/projects/<project>/<session>.jsonl
 * next to <base>/<account>/<org>/local_<id>.json (the app's metadata: we read only its title).
 */
export function coworkRoots(bases = COWORK_BASES) {
  const out = [];
  for (const base of bases) for (const a of subdirs(base)) for (const o of subdirs(join(base, a))) {
    for (const s of subdirs(join(base, a, o))) {
      if (!s.startsWith("local_")) continue;
      const root = join(base, a, o, s, ".claude", "projects");
      if (existsSync(root)) out.push({ root, meta: join(base, a, o, `${s}.json`) });
    }
  }
  return out;
}

// re-scan for new Cowork sessions at most every 15 s (the page refreshes every 3 s)
let rootsCache = { at: 0, roots: [] };
function allRoots(now = Date.now()) {
  if (now - rootsCache.at > 15_000) rootsCache = { at: now, roots: [{ root: ROOT, meta: null }, ...coworkRoots()] };
  return rootsCache.roots;
}

const metaCache = new Map();
/** A Cowork session's title from the app's metadata file; nothing else from that file is used. */
function coworkTitle(meta) {
  if (!meta) return null;
  try {
    const st = statSync(meta);
    const hit = metaCache.get(meta);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.title;
    const t = JSON.parse(readFileSync(meta, "utf8")).title;
    const title = typeof t === "string" && t.trim() ? t.trim() : null;
    metaCache.set(meta, { mtimeMs: st.mtimeMs, title });
    return title;
  } catch { return null; }
}

// Re-parse a transcript only when it changes; most refreshes touch one file at most.
const cache = new Map();
function parsedFile(file, st) {
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.parsed;
  const parsed = parseTranscript(readFileSync(file, "utf8"));
  cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, parsed });
  return parsed;
}

/**
 * Main-session transcripts (not subagent logs) touched in the last week, newest first.
 * `roots` is one projects folder, or several (strings or { root, meta } from coworkRoots).
 */
export function recentTranscripts(roots, now = Date.now()) {
  const out = [];
  for (const r of [roots].flat()) {
    const { root, meta = null } = typeof r === "string" ? { root: r } : r;
    for (const dir of subdirs(root)) {
      const d = join(root, dir);
      let names;
      try { names = readdirSync(d); } catch { continue; }
      for (const name of names) {
        if (!name.endsWith(".jsonl")) continue;
        const file = join(d, name);
        let st;
        try { st = statSync(file); } catch { continue; }
        if (now - st.mtimeMs < RECENT_MS) out.push({ file, st, meta });
      }
    }
  }
  return out.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
}

/** Cost of a session's subagents: newer Claude Code and Cowork log them in <session>/subagents/*.jsonl. */
function subagentCost(file) {
  const dir = join(file.slice(0, -".jsonl".length), "subagents");
  const out = { count: 0, usd: 0, unpriced: new Set() };
  let names;
  try { names = readdirSync(dir); } catch { return out; }
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    let st;
    try { st = statSync(join(dir, name)); } catch { continue; }
    const p = parsedFile(join(dir, name), st);
    if (!p.calls.length) continue;
    out.count++;
    for (const c of p.calls) {
      const cost = callCost(c);
      if (!cost.priced) out.unpriced.add(c.model);
      out.usd += cost.total;
    }
  }
  return out;
}

const clip = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** How the picker names a session: its app, label and project. */
function sessionInfo(file, parsed, meta) {
  const app = appName(parsed.entrypoint) ?? (meta ? "Cowork" : null);
  const label = (meta && coworkTitle(meta)) ?? parsed.title ?? (parsed.prompts[0] ? clip(parsed.prompts[0].text, 60) : "untitled session");
  // a Cowork session's working folder is an internal outputs dir, so name the app instead
  const project = app === "Cowork" ? "Cowork" : parsed.cwd ? basename(parsed.cwd) : basename(join(file, ".."));
  return { app, label, project };
}

// Attribution reads every transcript touched inside the 7-day window, far more than the picker's 15, so it keeps
// only each file's turn costs (not the whole parse) and reuses the parse cache above when it has the file.
const usageCache = new Map();
function usageOf(file, st, meta) {
  const hit = usageCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
  const parsed = cache.get(file)?.mtimeMs === st.mtimeMs && cache.get(file)?.size === st.size ? cache.get(file).parsed : parseTranscript(readFileSync(file, "utf8"));
  const unpriced = new Set();
  const calls = parsed.calls.map((c) => { const k = callCost(c); if (!k.priced) unpriced.add(c.model); return { ts: c.ts, usd: k.total }; });
  const out = { mtimeMs: st.mtimeMs, size: st.size, calls, unpriced, ...sessionInfo(file, parsed, meta) };
  usageCache.set(file, out);
  return out;
}

/**
 * Usage by session (an estimate of who used the plan limit): per-session and per-project shares of the 5-hour and weekly windows (see attribution.mjs).
 * Reads only transcripts modified inside the window; subagent transcripts count toward their parent session.
 */
export function attributionState(roots, limits = null, now = Date.now()) {
  const wins = windowsFrom(limits, now);
  const since = Math.min(wins.fiveHour.start, wins.sevenDay.start);
  const entries = [];
  const unpriced = new Set();
  const add = (u, session, sub) => {
    if (!u.calls.length) return;
    for (const m of u.unpriced) unpriced.add(m);
    entries.push({ session, label: u.label, project: u.project, app: u.app, sub, calls: u.calls });
  };
  for (const { file, st, meta } of recentTranscripts(roots, now)) { // newest first
    if (st.mtimeMs < since) break;
    const id = basename(file, ".jsonl");
    add(usageOf(file, st, meta), id, false);
    const dir = join(file.slice(0, -".jsonl".length), "subagents");
    let names;
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      let sst;
      try { sst = statSync(join(dir, name)); } catch { continue; }
      if (sst.mtimeMs >= since) add(usageOf(join(dir, name), sst, meta), id, true);
    }
  }
  return { ...attributeAll(entries, limits, now), unpriced: [...unpriced] };
}

/** Everything the page shows, for one session (the most recent unless `session` names another). */
export function buildState(roots, { session = null, now = Date.now(), ctxWarn = CTX_WARN, runsPath = null, baseline = 20, dataDir = null, limits = null } = {}) {
  const list = [];
  for (const { file, st, meta } of recentTranscripts(roots, now)) {
    const parsed = parsedFile(file, st);
    if (!parsed.calls.length) continue;
    const { app, label, project } = sessionInfo(file, parsed, meta);
    list.push({ id: basename(file, ".jsonl"), file, parsed, label, project, app, lastActive: parsed.calls[parsed.calls.length - 1].ts });
    if (list.length >= MAX_SESSIONS) break;
  }
  list.sort((a, b) => b.lastActive - a.lastActive);
  const sessions = list.map(({ id, label, project, app, lastActive }) => ({ id, label, project, app, lastActive }));
  const pick = list.find((s) => s.id === session) ?? list[0];
  const health = (model) => (runsPath ? healthState(runsPath, { baseline, model }) : null);
  if (!pick) return { now, ctxWarn, sessions, selected: null, health: health(null) };

  const p = pick.parsed;
  const live = liveStatus(p, now);
  const attribution = (() => { try { return attributionState(roots, limits, now); } catch { return null; } })();
  const parts = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 };
  const unpriced = new Set();
  for (const c of p.calls) {
    const cost = callCost(c);
    if (!cost.priced) unpriced.add(c.model);
    for (const key of Object.keys(parts)) parts[key] += cost[key];
  }
  const misses = findMisses(p.calls, p.compactions).filter((m) => m.cause !== "compaction");
  const subs = subagentCost(pick.file);
  for (const m of subs.unpriced) unpriced.add(m);

  // cost per typed prompt (calls between one prompt and the next)
  const prompts = p.prompts.map((pr, i) => {
    const end = p.prompts[i + 1]?.ts ?? Infinity;
    const cs = p.calls.filter((c) => c.ts >= pr.ts && c.ts < end);
    return { text: clip(pr.text, 140), ts: pr.ts, usd: cs.reduce((a, c) => a + callCost(c).total, 0), turns: cs.length };
  }).filter((x) => x.turns);

  // exact cache facts from Claude Code's statusline (see cacheinfo.mjs); null falls back to the log-based values
  const lastMain = p.calls.filter((c) => !c.sidechain).at(-1);
  let exact = null;
  try { exact = dataDir && lastMain ? exactCache(readPromptCache(dataDir, pick.id), { model: lastMain.model, lastCallAt: lastMain.ts }) : null; } catch { /* unreadable record: estimate */ }
  if (exact && !live.empty) {
    if (exact.expiresAt && !live.compacted) live.cacheExpiresAt = exact.expiresAt;
    if (exact.coldUsd !== null) live.nextColdUsd = exact.coldUsd;
  }
  const runaway = runawayState(pick, list, now);

  return {
    now, ctxWarn, sessions,
    selected: pick.id,
    cacheExact: exact,
    runaway,
    session: { label: pick.label, project: pick.project, app: pick.app, cwd: pick.app === "Cowork" ? null : p.cwd, turns: p.calls.filter((c) => !c.sidechain).length, prompts: p.prompts.length, compactions: p.compactions.length },
    live: live.empty ? live : { ...live, lastMiss: live.lastMiss && { cause: live.lastMiss.cause, excessUsd: live.lastMiss.excessUsd } },
    advice: advice(live, ctxWarn),
    breakdown: { ...parts, unpriced: [...unpriced] },
    subagents: { count: subs.count, usd: subs.usd },
    recordedUsd: p.costState?.totalUsd ?? null,
    misses: {
      count: misses.length,
      excessUsd: misses.reduce((a, m) => a + m.excessUsd, 0),
      recent: misses.slice(-4).reverse().map((m) => ({ ts: m.call.ts, cause: m.cause, excessUsd: m.excessUsd, rewritten: m.rewritten })),
    },
    whatIf: [100_000, 200_000, 300_000].map((t) => compactionWhatIf(p.calls, t)),
    topPrompts: [...prompts].sort((a, b) => b.usd - a.usd).slice(0, 5),
    health: health(live.empty ? null : live.model),
    attribution,
    // multi-agent runs for this session's project (null when the plugin has written nothing)
    runs: (() => { try { return pick.app === "Cowork" || !dataDir ? null : runsState({ dataDir, project: projectKey(pick.parsed.cwd), now, limits, attribution }); } catch { return null; } })(),
  };
}

/** Runaway check for the session on screen; its "usual" burn rate comes from the other recent sessions' own history. */
function runawayState(pick, list, now) {
  try {
    const costs = (s) => s.parsed.calls.map((c) => ({ ts: c.ts, usd: callCost(c).total })).sort((a, b) => a.ts - b.ts);
    const mine = costs(pick);
    const history = list.flatMap((s) => windowRates(s === pick ? mine : costs(s), now - 10 * 60_000));
    return detectRunaway({ events: toolEventsFile(pick.file, statSync(pick.file)), calls: mine, history, now });
  } catch { return { active: false }; }
}

const runsCache = { path: "", mtimeMs: -1, size: -1, runs: [] };
function readRunsCached(path) {
  const st = statSync(path);
  if (runsCache.path !== path || runsCache.mtimeMs !== st.mtimeMs || runsCache.size !== st.size) {
    const runs = [];
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line) continue;
      try { runs.push(JSON.parse(line)); } catch { /* a half-written last line while a run is appending */ }
    }
    Object.assign(runsCache, { path, mtimeMs: st.mtimeMs, size: st.size, runs });
  }
  return runsCache.runs;
}

const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

/**
 * Model health from canary runs: per (provider/model, suite) series, how far the baseline
 * has got, and once it's complete, the analyzer's ok / drift verdict with its findings.
 * `model` is the model of the Claude Code session on screen; matching series are flagged.
 */
export function healthState(path, { baseline = 20, model = null } = {}) {
  const shown = relative(process.cwd(), path) || path;
  if (!analyzeRuns) return { available: false, path: shown };
  const cmd = process.env.TOLLGATE_CANARY_CMD ?? "npm run canary -- --provider anthropic";
  if (!existsSync(path)) return { available: true, path: shown, baseline, series: [], cmd };
  const runs = readRunsCached(path);
  // same grouping as analyze(): complete runs with at least one answered case
  const groups = new Map();
  for (const r of runs.filter((r) => r.complete && r.metrics?.cases > 0)) {
    const key = `${r.provider}/${r.model} · ${r.suite}`;
    (groups.get(key) ?? groups.set(key, []).get(key)).push(r);
  }
  const mine = model ? normalizeModel(model) : null;
  const series = analyzeRuns(runs, baseline).map((s) => {
    const rs = groups.get(s.series) ?? [];
    const times = rs.map((r) => Date.parse(r.at)).sort((a, b) => a - b);
    const first = rs[0];
    return {
      series: s.series, provider: first?.provider, model: first?.model, suite: first?.suite,
      runs: s.runs, needed: baseline + 2, status: s.status, findings: s.findings,
      firstAt: times[0] ?? null, lastAt: times[times.length - 1] ?? null,
      medianGapMs: median(times.slice(1).map((t, i) => t - times[i])),
      yours: !!mine && normalizeModel(first?.model) === mine,
    };
  });
  const rank = { drift: 0, "collecting-baseline": 1, ok: 2 };
  series.sort((a, b) => Number(b.yours) - Number(a.yours) || String(a.model).localeCompare(String(b.model)) || rank[a.status] - rank[b.status] || String(a.suite).localeCompare(String(b.suite)));
  return { available: true, path: shown, baseline, series, cmd };
}

export const PANEL_WIDTH = 340;

/**
 * Where a side panel goes: flush right, full usable height. Takes the main screen's `frame` and
 * `visibleFrame` in Cocoa coordinates (origin bottom-left) and returns top-left screen coordinates,
 * or null when the input doesn't describe a screen.
 */
export function dockBounds(screen, width = PANEL_WIDTH) {
  const f = screen?.frame, v = screen?.visible;
  const ok = (n) => Number.isFinite(n);
  if (![f?.h, v?.x, v?.y, v?.w, v?.h].every(ok) || f.h <= 0 || v.w <= 0 || v.h <= 0) return null;
  const w = Math.round(Math.min(width, v.w));
  return { x: Math.round(v.x + v.w - w), y: Math.round(f.h - (v.y + v.h)), w, h: Math.round(v.h) };
}

/** The menu-bar screen's frame and usable area (minus menu bar and Dock) on macOS, or null. */
function screenBounds() {
  const js = 'ObjC.import("AppKit");const s=$.NSScreen.screens.objectAtIndex(0),f=s.frame,v=s.visibleFrame;'
    + 'JSON.stringify({frame:{x:f.origin.x,y:f.origin.y,w:f.size.width,h:f.size.height},visible:{x:v.origin.x,y:v.origin.y,w:v.size.width,h:v.size.height}})';
  try {
    const r = spawnSync("osascript", ["-l", "JavaScript", "-e", js], { encoding: "utf8", timeout: 1500 });
    return r.status === 0 ? JSON.parse(r.stdout) : null;
  } catch { return null; }
}

/** A narrow chromeless window docked to the right edge (Chrome/Edge app mode), else the default browser. */
export function openWindow(url) {
  const b = process.platform === "darwin" ? dockBounds(screenBounds()) : null;
  // the page also docks itself on first load, for browsers that ignore these and for other systems
  const size = b ? [`--window-size=${b.w},${b.h}`, `--window-position=${b.x},${b.y}`] : [`--window-size=${PANEL_WIDTH},860`];
  const has = (bin) => spawnSync("sh", ["-c", `command -v ${bin}`]).status === 0;
  if (process.platform === "darwin") {
    for (const app of ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"]) {
      if (spawnSync("open", ["-na", app, "--args", `--app=${url}`, ...size]).status === 0) return;
    }
    spawnSync("open", [url]);
  } else if (process.platform === "win32") {
    // Edge ships with Windows, so it's the safe bet for a chromeless app window
    spawn("cmd", ["/c", "start", "", "msedge", `--app=${url}`, ...size], { detached: true, stdio: "ignore" }).unref();
  } else {
    const bin = ["google-chrome", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"].find(has);
    const [cmd, args] = bin ? [bin, [`--app=${url}`, ...size]] : ["xdg-open", [url]];
    spawn(cmd, args, { detached: true, stdio: "ignore" }).unref();
  }
}

/**
 * In-popup setup (key, twice-daily checks, start at login). Only the single-file build turns
 * it on, passing where it lives: { node, script, envFile, dataDir }.
 */
function setupHandlers(setup) {
  let cache = { at: 0, value: null };
  let run = null; // the check started from the popup: { model, startedAt, exitCode }
  const status = () => {
    if (Date.now() - cache.at > 5000) {
      cache = { at: Date.now(), value: {
        key: setupLib.hasKey(setup.envFile),
        model: setupLib.scheduledModel(),
        login: setupLib.loginInstalled(),
        canSchedule: setupLib.canSchedule(),
        models: setupLib.CHECK_MODELS,
      } };
    }
    return { ...cache.value, run };
  };
  const runCheck = (model) => {
    const log = openSync(join(setup.dataDir, "canary.log"), "a", 0o600);
    const child = spawn(setup.node, [setup.script, "canary", "--model", model], { stdio: ["ignore", log, log], env: process.env });
    run = { model, startedAt: Date.now(), exitCode: null };
    const mine = run;
    child.on("exit", (code) => { mine.exitCode = code ?? 1; });
  };
  return {
    status,
    /** { key?, model, runNow? } → { ok, error? }. Never echoes the key. */
    async apply(body) {
      cache.at = 0;
      const model = body.model ?? "claude-haiku-5-5";
      if (!setupLib.CHECK_MODELS.includes(model)) return { ok: false, error: "Pick one of the listed models." };
      if (body.key) {
        if (!setupLib.validKeyShape(body.key)) return { ok: false, error: "That doesn't look like an Anthropic API key. It starts with sk-ant-." };
        const check = await setupLib.checkKey(body.key);
        if (!check.ok) return check;
        setupLib.saveKey(setup.envFile, body.key);
      } else if (!setupLib.hasKey(setup.envFile)) {
        return { ok: false, error: "Paste your API key first." };
      }
      if (body.schedule !== false && setupLib.canSchedule()) setupLib.installChecks({ ...setup, model });
      if (body.runNow) runCheck(model);
      return { ok: true };
    },
    stopChecks() { cache.at = 0; setupLib.removeChecks(); return { ok: true }; },
    login(enable) {
      cache.at = 0;
      if (enable) setupLib.installLogin(setup); else setupLib.removeLogin();
      return { ok: true };
    },
    /** "tip" | "ask" | "off": add or remove the prompt hook in Claude Code's settings. */
    hint(mode) {
      if (!["tip", "ask", "off"].includes(mode)) return { ok: false, error: "Unknown mode." };
      try {
        if (mode === "off") setupLib.removeHint();
        else setupLib.installHint({ command: `"${setup.node}" "${setup.script}" hint` });
      } catch (e) {
        return { ok: false, error: `Couldn't update ${setupLib.claudeSettingsPath()}: ${e instanceof Error ? e.message : e}` };
      }
      writeConfig(setup.dataDir, { hint: mode });
      return { ok: true };
    },
    /** Add or remove the switch guard (a PreModelSwitch hook in Claude Code's settings). */
    guard(enable) {
      try {
        if (enable) setupLib.installGuard({ command: `"${setup.node}" "${setup.script}" guard` });
        else setupLib.removeGuard();
      } catch (e) {
        return { ok: false, error: `Couldn't update ${setupLib.claudeSettingsPath()}: ${e instanceof Error ? e.message : e}` };
      }
      writeConfig(setup.dataDir, { guard: enable ? "on" : "off" });
      return { ok: true };
    },
  };
}

export const MAX_BODY = 4096;
/** Read a JSON request body: counts bytes, rejects oversize (status 413) and anything but a plain object (400). Messages are fixed. */
export function readJson(req, limit = MAX_BODY) {
  const fail = (status, error) => Object.assign(new Error(error), { status });
  return new Promise((ok, no) => {
    const chunks = [];
    let size = 0, done = false;
    const stop = (e) => { if (!done) { done = true; no(e); } };
    req.on("data", (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) { chunks.length = 0; stop(fail(413, "Request too large.")); req.resume(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (done) return;
      let v;
      try { v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return stop(fail(400, "Invalid JSON.")); }
      if (!v || typeof v !== "object" || Array.isArray(v)) return stop(fail(400, "Expected a JSON object."));
      done = true; ok(v);
    });
    req.on("error", () => stop(fail(400, "Bad request.")));
  });
}

/** Constant-time string comparison. */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? "")), y = Buffer.from(String(b ?? ""));
  return x.length === y.length && timingSafeEqual(x, y);
}

export const tokenFile = (port) => `popup-${port}.token`;
export const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/**
 * The request gate, separated from the server so it can be tested. Returns null if allowed, else a status code.
 * Every request needs a Host naming this machine and this port; /api/state and every POST also need the
 * per-run token; a POST also needs an Origin equal to the server's own origin.
 */
export function gate({ method, host, origin, token, contentType, custom }, { port, tokenValue }) {
  const allowed = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!allowed.includes(host ?? "")) return 403;
  if (method !== "POST") return null;
  if (!safeEqual(token, tokenValue)) return 403;
  if (custom !== "1" || !String(contentType).startsWith("application/json")) return 403;
  if (!origin || origin !== `http://${host}`) return 403;
  return null;
}

function serve(port, opts) {
  const { open, runsPath, baseline } = opts;
  const setup = opts.setup ? setupHandlers(opts.setup) : null;
  const dataDir = opts.setup?.dataDir ?? defaultDataDir();
  // the single-file build (npm run bundle) embeds the page; from the repo it's read next to this file
  const page = typeof __TOLLGATE_PAGE__ === "string" ? __TOLLGATE_PAGE__ : readFileSync(new URL("./popup.html", import.meta.url), "utf8");
  // a fresh random token per run, injected into the page at serve time; the page sends it back on every API call
  const tokenValue = randomBytes(32).toString("hex");
  if (opts.setup) try { // a copy for our own CLI (share-entry's quit), readable only by this user; only the installed build writes it
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    chmodSync(dataDir, 0o700); // an older install made it 0755; this covers every file inside
    const tf = join(dataDir, tokenFile(port));
    writeFileSync(tf, tokenValue, { mode: 0o600 });
    chmodSync(tf, 0o600);
  } catch { /* no token file: the CLI falls back to a plain "already running" check */ }
  const server = createServer((req, res) => {
    const h = req.headers;
    const token = h["x-tollgate-token"];
    // only answer requests addressed to this machine (blocks DNS-rebinding reads of your prompts)
    const bad = gate({ method: req.method, host: h.host, origin: h.origin, token, contentType: h["content-type"], custom: h["x-tollgate"] }, { port, tokenValue });
    if (bad) { res.writeHead(bad).end(); return; }
    const url = new URL(req.url ?? "/", `http://${h.host}`);
    const send = (code, type, body, extra = {}) => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra });
      res.end(body);
    };
    if (url.pathname === "/") {
      return send(200, "text/html; charset=utf-8", page.replaceAll("__TOLLGATE_TOKEN__", tokenValue),
        { "content-security-policy": CSP, "x-frame-options": "DENY", "referrer-policy": "no-referrer" });
    }
    if (url.pathname === "/api/ping") return send(200, "text/plain", "tollgate-popup");
    if (url.pathname === "/api/version") return send(200, "text/plain", VERSION);
    if (url.pathname === "/feedback" && req.method === "GET") {
      // a GitHub "new issue" page with setup facts filled in; nothing is sent unless they submit it
      const facts = diagnostics({ version: VERSION, dataDir: opts.setup?.dataDir, envFile: opts.setup?.envFile });
      res.writeHead(302, { location: feedbackUrl(facts), "cache-control": "no-store" }).end();
      return;
    }
    if (req.method === "POST") {
      // gate() already checked token, Origin, header and content type
      const reply = (p) => Promise.resolve(p).then((r) => send(200, "application/json", JSON.stringify(r)))
        .catch((e) => send(e?.status ?? 400, "application/json", JSON.stringify({ ok: false, error: e instanceof Error ? e.message : "Something went wrong." })));
      if (url.pathname === "/api/quit") { send(200, "application/json", "{}"); setTimeout(() => process.exit(0), 50); return; }
      if (!setup) return send(404, "text/plain", "not found");
      if (url.pathname === "/api/setup") return reply(readJson(req).then((b) => setup.apply(b)));
      if (url.pathname === "/api/setup/stop") return reply(setup.stopChecks());
      if (url.pathname === "/api/login") return reply(readJson(req).then((b) => setup.login(!!b.enable)));
      if (url.pathname === "/api/hint") return reply(readJson(req).then((b) => setup.hint(b.mode)));
      if (url.pathname === "/api/guard") return reply(readJson(req).then((b) => setup.guard(!!b.enable)));
      return send(404, "text/plain", "not found");
    }
    if (url.pathname === "/api/state") {
      if (!safeEqual(token, tokenValue)) { res.writeHead(403).end(); return; }
      try {
        let limits = null;
        try { limits = readLimits({ dataDir, usual: true }); } catch { /* shown as no limits */ }
        const st = buildState(allRoots(), { session: url.searchParams.get("session") || null, runsPath, baseline, dataDir, limits });
        if (setup) st.setup = setup.status();
        st.limits = limits;
        try { st.fit = { ...fitSummary(readIndex(dataDir), hintMode(dataDir)), installed: setupLib.hintInstalled(), canToggle: !!setup, guard: { on: guardOn(dataDir), installed: setupLib.guardInstalled(), ...switchSummary(dataDir) } }; } catch { st.fit = null; }
        return send(200, "application/json", JSON.stringify(st));
      } catch (e) {
        return send(500, "application/json", JSON.stringify({ error: "Couldn't read your sessions." }));
      }
    }
    send(404, "text/plain", "not found");
  });

  server.on("error", async (e) => {
    if (e.code !== "EADDRINUSE") throw e;
    // already running? then just bring up another window on it
    const running = await fetch(`http://127.0.0.1:${port}/api/ping`).then((r) => r.text()).catch(() => "");
    if (running === "tollgate-popup") {
      console.log(`Tollgate popup is already running at http://127.0.0.1:${port}`);
      if (open) openWindow(`http://127.0.0.1:${port}`);
      process.exit(0);
    }
    serve(port + 1, opts);
  });
  server.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${port}`;
    const cowork = allRoots().length - 1;
    console.log(`Tollgate popup on ${url}  (reading ${ROOT}${cowork ? ` and ${cowork} Cowork session folder${cowork > 1 ? "s" : ""}` : ""}; Ctrl+C to stop)`);
    console.log(analyzeRuns ? `Model health from ${runsPath}` : "Model health is off under bare node; start with `npm run popup` to turn it on.");
    if (open) openWindow(url);
    // learn which prompts were quick ones, now and every 6 hours (a few hundred ms per 40 MB of logs)
    const relearn = () => { try { learnIfStale({ dataDir }); } catch { /* shown as not built yet */ } };
    setTimeout(relearn, 3000).unref();
    setInterval(relearn, 3600_000).unref();
  });
}

/**
 * Start the server (and window). `args` are the CLI flags: --port, --no-open, --data, --baseline.
 * `setup` turns on in-popup setup (see setupHandlers).
 */
export function startPopup(args = process.argv.slice(2), { setup = null } = {}) {
  const flag = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
  serve(Number(flag("port", 7457)), {
    open: !args.includes("--no-open"),
    runsPath: resolve(flag("data", process.env.TOLLGATE_RUNS ?? join(REPO, "data", "runs.jsonl"))),
    baseline: Number(flag("baseline", 20)),
    setup,
  });
}

const isMain = typeof __TOLLGATE_BUNDLE__ === "undefined" && process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) startPopup();

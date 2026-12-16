/**
 * Agent efficiency: a report card for every finished subagent, and the advice Tollgate gives before
 * the next one starts (run it alongside, fold it into a running agent, wait, which model, how many at once).
 *
 * Everything here is local. A card stored on disk holds counts, a model name, flag KINDS and dollars:
 * never prompt text, file paths or command text. File names appear only in text that is shown right away
 * (flag sentences, the advice line) and is rebuilt from the transcript each time.
 *
 * Files, in <data dir>/runs/ (same rules as runs.mjs: dir 0700, files 0600, JSON lines, "v":1):
 *   cards.jsonl     {v,t,kind:"card",agent,session,project,type,model,requests,usd,haikuUsd,durationMs,
 *                    readOnly,grade,flags:[kind...],cacheShare,peakCtx,resultTokens}
 *   decisions.jsonl gains, on "check" lines: verdict, capacity, suggest ("haiku"|null), overlap (count)
 *   calib.json      {v,t,pctPerUsd}: how many 5-hour-limit points one API-equivalent dollar costs
 *   settings.json   {models:boolean, brief:boolean, fold:boolean}  (all on unless turned off)
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, mkdirSync, openSync, readSync, closeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { callCost, normalizeModel } from "./src/core.mjs";
import { appendEntry, readJsonl, runsDir } from "./runs.mjs";

export const CARDS_FILE = "cards.jsonl";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MAX_TRANSCRIPT = 16 * 1024 * 1024; // a bigger transcript is read from its last 16 MB

// thresholds (named so they can be tuned in one place)
export const REREAD_MIN = 3; // the same file (and range) read this many times
export const RETRY_MIN = 2; // the same command failing this many times
export const POLL_MIN = 3; // sleep-and-check loops
export const BIG_REPORT_TOKENS = 2_500; // final report that lands in the main conversation
export const BIG_CONTEXT = 150_000;
export const LOW_CACHE = 0.5;
export const FIT_MIN_RUNS = 3; // past runs of a type before suggesting a cheaper model
export const FIT_READONLY_SHARE = 0.7;
export const FIT_DECLINES_STOP = 2; // declined this many times with no accepts: stop suggesting for that type
export const HISTORY_MS = 14 * DAY;
export const CALIB_FRESH_MS = DAY;
export const LIMIT_FRESH = 30 * MIN; // same as runs.mjs LIMIT_FRESH_MS
export const MAX_AT_ONCE = 8;
export const DEFAULT_AGENT_USD = 0.5; // no history yet: assume a typical subagent costs about this

const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const READ_BASH = /^\s*(ls|cat|head|tail|wc|grep|rg|egrep|find|fd|tree|file|stat|du|pwd|echo|which|sed -n|awk|sort|uniq|cut|jq|git (log|status|diff|show|blame|ls-files|grep|rev-parse|branch))\b/;
const WRITE_BASH = /[>]|\brm\b|\bmv\b|\s-delete\b|\s-exec(dir)?\b|\bnpm (i|install|run)\b|\bgit (commit|push|add|checkout|reset|merge|rebase)\b/;
/**
 * A Bash command only reads when every part of it (split on &&, ||, ;, | and newlines) is a read command or a
 * `cd`, and nothing in it writes. Quoted text is ignored, and redirecting stderr away (2>/dev/null, 2>&1)
 * doesn't count as writing.
 */
export function readOnlyBash(command) {
  // quoted text (grep patterns like "a|b" or "x->y") is an argument, not shell syntax: drop it before looking
  const cmd = String(command ?? "").replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''").replace(/\b2>\s*(\/dev\/null|&1)/g, "");
  if (WRITE_BASH.test(cmd)) return false;
  const parts = cmd.split(/&&|\|\||[;|\n]/).map((s) => s.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((s) => /^cd(\s|$)/.test(s) || READ_BASH.test(s));
}
/** The tool a subagent hands its final report back with; its input.message is the report. */
const HANDBACK_TOOL = "SubagentHandback";
const HAIKU = "claude-haiku-5-5";
const isHaiku = (m) => /haiku/.test(String(m ?? ""));
const tokensOf = (chars) => Math.round(chars / 4);
const short = (p) => basename(String(p));
const hash = (s) => createHash("sha256").update(String(s)).digest("hex").slice(0, 16);

// ---- transcripts ----

/** Read a transcript (the last MAX_TRANSCRIPT bytes of a huge one). Null if missing. */
export function readTranscript(path) {
  try {
    const size = statSync(path).size;
    if (size <= MAX_TRANSCRIPT) return readFileSync(path, "utf8");
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(MAX_TRANSCRIPT);
      readSync(fd, buf, 0, MAX_TRANSCRIPT, size - MAX_TRANSCRIPT);
      const s = buf.toString("utf8");
      return s.slice(s.indexOf("\n") + 1);
    } finally { closeSync(fd); }
  } catch { return null; }
}

/** Where a subagent's transcript lives, given the parent session's transcript path. */
export function subagentTranscript(parentTranscript, agentId) {
  if (typeof parentTranscript !== "string" || !parentTranscript.endsWith(".jsonl") || !/^[A-Za-z0-9_-]{1,128}$/.test(String(agentId))) return null;
  return join(parentTranscript.slice(0, -".jsonl".length), "subagents", `agent-${agentId}.jsonl`);
}

/** The .meta.json Claude Code writes beside a subagent transcript ({agentType, description, model, ...}), or null. */
export function readMeta(transcriptPath) {
  try {
    const m = JSON.parse(readFileSync(transcriptPath.replace(/\.jsonl$/, ".meta.json"), "utf8"));
    return m && typeof m === "object" ? m : null;
  } catch { return null; }
}

/**
 * Everything the card needs from one subagent transcript, in one pass. Keeps file paths and the prompt in
 * memory only (for flag text and overlap); nothing from here is written to disk except via cardRecord().
 */
export function profileTranscript(text) {
  const calls = new Map(); // message id -> call
  const uses = new Map(); // tool_use id -> {name, input}
  const results = new Map(); // tool_use id -> {error, chars}
  let prompt = null, lastText = "", t0 = null, t1 = null;
  for (const line of String(text ?? "").split("\n")) {
    if (!line) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const ts = Date.parse(d.timestamp);
    if (Number.isFinite(ts)) { t0 ??= ts; t1 = ts; }
    const m = d.message;
    if (!m) continue;
    if (d.type === "user") {
      if (prompt === null && typeof m.content === "string") prompt = m.content;
      else if (prompt === null && Array.isArray(m.content) && !m.content.some((b) => b?.type === "tool_result")) prompt = m.content.filter((b) => b?.type === "text").map((b) => b.text).join(" ");
      if (Array.isArray(m.content)) for (const b of m.content) {
        if (b?.type !== "tool_result") continue;
        const c = typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? "");
        results.set(b.tool_use_id, { error: !!b.is_error, chars: c.length });
      }
      continue;
    }
    if (d.type !== "assistant" || !m.usage || m.model === "<synthetic>") continue;
    const id = m.id ?? d.requestId ?? d.uuid;
    if (Array.isArray(m.content)) for (const b of m.content) {
      if (b?.type === "tool_use") {
        uses.set(b.id, { name: b.name, input: b.input ?? {}, ts });
        if (b.name === HANDBACK_TOOL && typeof b.input?.message === "string" && b.input.message) lastText = b.input.message;
      } else if (b?.type === "text" && b.text) lastText = b.text;
    }
    if (calls.has(id)) continue;
    const u = m.usage;
    const created = u.cache_creation_input_tokens ?? 0;
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    const w5m = u.cache_creation ? (u.cache_creation.ephemeral_5m_input_tokens ?? 0) : created;
    const input = u.input_tokens ?? 0, read = u.cache_read_input_tokens ?? 0;
    calls.set(id, { ts, model: m.model, input, read, w5m, w1h, created, output: u.output_tokens ?? 0, context: input + read + created });
  }
  return { calls: [...calls.values()], uses: [...uses.entries()].map(([id, u]) => ({ id, ...u, result: results.get(id) ?? null })), prompt, lastText, t0, t1 };
}

// ---- the card ----

/**
 * Report card for one finished agent. `p` is profileTranscript()'s result.
 * → { model, requests, usd, haikuUsd, tokens, cacheShare, startCtx, peakCtx, durationMs, toolCalls, tools,
 *     readOnly, resultTokens, files (paths, memory only), flags: [{kind, text}], fit: {model, usd, saves}|null,
 *     grade: "good"|"fair"|"poor", why }
 */
export function agentCard(p) {
  const tokens = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  let usd = 0, haikuUsd = 0, peakCtx = 0, model = null;
  for (const c of p.calls) {
    tokens.input += c.input; tokens.cacheWrite += c.created; tokens.cacheRead += c.read; tokens.output += c.output;
    const k = callCost(c);
    if (k.priced) usd += k.total;
    const h = callCost({ ...c, model: HAIKU });
    haikuUsd += h.total;
    peakCtx = Math.max(peakCtx, c.context);
    model = normalizeModel(c.model) || model;
  }
  const allIn = tokens.input + tokens.cacheWrite + tokens.cacheRead;
  const cacheShare = allIn ? tokens.cacheRead / allIn : 0;
  const tools = {};
  const reads = new Map(), fails = new Map(), files = new Set();
  let polls = 0, readOnly = true, bashSame = new Map();
  for (const u of p.uses) {
    tools[u.name] = (tools[u.name] ?? 0) + 1;
    const fp = u.input.file_path ?? u.input.notebook_path ?? (u.name === "Grep" || u.name === "Glob" ? u.input.path : null);
    if (typeof fp === "string") files.add(fp);
    if (WRITE_TOOLS.has(u.name)) readOnly = false;
    if (u.name === "Read" && typeof u.input.file_path === "string") {
      const key = `${u.input.file_path}#${u.input.offset ?? ""}:${u.input.limit ?? ""}`;
      reads.set(key, (reads.get(key) ?? 0) + 1);
    }
    if (u.name === "Bash" && typeof u.input.command === "string") {
      const cmd = u.input.command.trim();
      if (!readOnlyBash(cmd)) readOnly = false;
      if (/\bsleep\s+\d/.test(cmd)) polls++;
      bashSame.set(cmd, (bashSame.get(cmd) ?? 0) + 1);
      if (u.result?.error) fails.set(cmd, (fails.get(cmd) ?? 0) + 1);
    }
  }
  for (const n of bashSame.values()) if (n >= 4) polls += n - 3; // the same command over and over is polling too
  if (p.uses.some((u) => u.name === "Agent" || u.name === "Task")) readOnly = false; // it delegated: unknown

  const flags = [];
  const rereads = [...reads].filter(([, n]) => n >= REREAD_MIN).sort((a, b) => b[1] - a[1]);
  if (rereads.length) flags.push({ kind: "reread", text: `re-read ${rereads.slice(0, 2).map(([k, n]) => `${short(k.split("#")[0])} ${n}×`).join(", ")}${rereads.length > 2 ? ` and ${rereads.length - 2} more` : ""}` });
  const retried = [...fails.values()].filter((n) => n >= RETRY_MIN);
  if (retried.length) flags.push({ kind: "retry", text: `retried a failing command ${Math.max(...retried)}×` });
  if (polls >= POLL_MIN) flags.push({ kind: "poll", text: `waited in a sleep/check loop ${polls}×` });
  const resultTokens = tokensOf(p.lastText.length);
  if (resultTokens > BIG_REPORT_TOKENS) flags.push({ kind: "bigreport", text: `long final report (~${Math.round(resultTokens / 100) / 10}k tokens) added to the main conversation` });
  if (peakCtx > BIG_CONTEXT) flags.push({ kind: "bigcontext", text: `context grew to ${Math.round(peakCtx / 1000)}k tokens: a narrower task would be cheaper` });
  if (p.calls.length >= 5 && cacheShare < LOW_CACHE) flags.push({ kind: "lowcache", text: `only ${Math.round(cacheShare * 100)}% of its input came from cache` });

  const fit = readOnly && p.calls.length > 0 && model && !isHaiku(model) && usd > 0
    ? { model: "haiku", usd: haikuUsd, saves: Math.max(0, usd - haikuUsd) } : null;
  const weight = flags.reduce((n, f) => n + (f.kind === "lowcache" ? 0.5 : 1), 0) + (fit && fit.saves > 0.05 ? 1 : 0);
  const grade = weight === 0 ? "good" : weight <= 1 ? "fair" : "poor";
  const why = weight === 0 ? "no waste found" : [...flags.map((f) => f.text), ...(fit ? [`read-only work on ${modelName(model)}: Haiku would likely do (~${money(haikuUsd)} instead of ${money(usd)})`] : [])].join("; ");
  return {
    model, requests: p.calls.length, usd, haikuUsd, tokens, cacheShare, startCtx: p.calls[0]?.context ?? 0, peakCtx,
    durationMs: p.t0 !== null && p.t1 !== null ? p.t1 - p.t0 : null, toolCalls: p.uses.length, tools, readOnly, resultTokens,
    files: [...files], flags, fit, grade, why,
  };
}

/** The on-disk form of a card: no paths, no text. */
export function cardRecord(card, { agent, session, project, type }) {
  return {
    kind: "card", agent, session, project, type, model: card.model, requests: card.requests,
    usd: round(card.usd), haikuUsd: round(card.haikuUsd), durationMs: card.durationMs, readOnly: card.readOnly,
    grade: card.grade, flags: card.flags.map((f) => f.kind), cacheShare: round(card.cacheShare, 3), peakCtx: card.peakCtx,
    resultTokens: card.resultTokens,
  };
}

export const readCards = (dataDir) => readJsonl(dataDir, CARDS_FILE).filter((c) => c.kind === "card");
export function saveCard(dataDir, card, ids, now = Date.now()) {
  const known = readCards(dataDir).some((c) => c.agent === ids.agent && c.session === ids.session);
  if (known) return false; // a resumed agent stops again: keep the first card
  appendEntry(dataDir, CARDS_FILE, cardRecord(card, ids), now);
  return true;
}

/** Card for a transcript file: { card, prompt, files } or null. */
export function cardForFile(path) {
  const text = path ? readTranscript(path) : null;
  if (!text) return null;
  const p = profileTranscript(text);
  if (!p.calls.length) return null;
  return { card: agentCard(p), prompt: p.prompt, meta: readMeta(path) };
}

// ---- calibration: limit points per dollar ----

export function saveCalib(dataDir, { pct, usd }, now = Date.now()) {
  if (!(pct > 0) || !(usd > 0.05)) return false;
  const dir = runsDir(dataDir);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const f = join(dir, "calib.json"), tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ v: 1, t: now, pctPerUsd: pct / usd }), { mode: 0o600 });
    renameSync(tmp, f);
    return true;
  } catch { return false; }
}
export function readCalib(dataDir, now = Date.now()) {
  try {
    const c = JSON.parse(readFileSync(join(runsDir(dataDir), "calib.json"), "utf8"));
    return c?.v === 1 && Number.isFinite(c.pctPerUsd) && c.pctPerUsd > 0 && now - c.t < CALIB_FRESH_MS ? c.pctPerUsd : null;
  } catch { return null; }
}

/** API-equivalent dollars spent in [start, end] across every transcript (main and subagent) under claudeHome/projects. */
export function windowUsd(claudeHome, start, end = Date.now()) {
  let usd = 0;
  const walk = (dir, depth) => {
    let names;
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const f = join(dir, n);
      let st;
      try { st = statSync(f); } catch { continue; }
      if (st.isDirectory()) { if (depth < 3) walk(f, depth + 1); continue; }
      if (!n.endsWith(".jsonl") || st.mtimeMs < start) continue;
      const text = readTranscript(f);
      if (!text) continue;
      const seen = new Set();
      for (const line of text.split("\n")) {
        if (!line.includes('"usage"')) continue;
        let d;
        try { d = JSON.parse(line); } catch { continue; }
        const m = d.message, ts = Date.parse(d.timestamp);
        if (d.type !== "assistant" || !m?.usage || !(ts >= start && ts <= end)) continue;
        const id = m.id ?? d.requestId ?? d.uuid;
        if (seen.has(id)) continue;
        seen.add(id);
        // a subagent's calls also appear in its own file; skip sidechain lines in a parent file
        if (d.isSidechain && !f.includes(`${"/"}subagents${"/"}`)) continue;
        const u = m.usage, created = u.cache_creation_input_tokens ?? 0;
        const k = callCost({ model: m.model, input: u.input_tokens ?? 0, read: u.cache_read_input_tokens ?? 0, w5m: u.cache_creation ? (u.cache_creation.ephemeral_5m_input_tokens ?? 0) : created, w1h: u.cache_creation?.ephemeral_1h_input_tokens ?? 0, output: u.output_tokens ?? 0, context: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + created });
        if (k.priced) usd += k.total;
      }
    }
  };
  walk(join(claudeHome, "projects"), 0);
  return usd;
}

// ---- settings ----

export const DEFAULT_SETTINGS = { models: true, brief: true, fold: true };
export function readSettings(dataDir) {
  try {
    const s = JSON.parse(readFileSync(join(runsDir(dataDir), "settings.json"), "utf8"));
    const out = { ...DEFAULT_SETTINGS };
    for (const k of Object.keys(DEFAULT_SETTINGS)) if (typeof s?.[k] === "boolean") out[k] = s[k];
    return out;
  } catch { return { ...DEFAULT_SETTINGS }; }
}
export function writeSettings(dataDir, s) {
  const dir = runsDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const clean = { ...readSettings(dataDir) };
  for (const k of Object.keys(DEFAULT_SETTINGS)) if (typeof s?.[k] === "boolean") clean[k] = s[k];
  const f = join(dir, "settings.json"), tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(clean), { mode: 0o600 });
  renameSync(tmp, f);
  return clean;
}

// ---- history: what agents of a type usually cost and do ----

const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

/** { runs, medianUsd, medianMs, readOnlyShare, nonHaikuRuns } for a type (or all types when type is null), last 14 days. */
export function typeStats(cards, type, now = Date.now()) {
  const xs = cards.filter((c) => c.t >= now - HISTORY_MS && (type == null || c.type === type));
  const big = xs.filter((c) => !isHaiku(c.model));
  return {
    runs: xs.length,
    medianUsd: median(xs.map((c) => c.usd).filter(Number.isFinite)),
    medianMs: median(xs.map((c) => c.durationMs).filter(Number.isFinite)),
    readOnlyShare: big.length ? big.filter((c) => c.readOnly).length / big.length : null,
    nonHaikuRuns: big.length,
    poorShare: xs.length ? xs.filter((c) => c.grade === "poor").length / xs.length : null,
  };
}

/**
 * How model suggestions for a type went, learned from decisions + agent starts + cards:
 * accepted (launched on Haiku after a suggestion), declined (no launch after it), hurt (an accepted
 * Haiku agent that then graded poor or kept retrying).
 */
export function suggestionHistory({ decisions, agents, cards, type, session = null, now = Date.now() }) {
  const sugg = decisions.filter((d) => d.kind === "check" && d.suggest === "haiku" && d.type === type && d.t >= now - HISTORY_MS);
  const outcomes = new Map();
  for (const d of decisions) if (d.kind === "outcome" && d.id) outcomes.set(d.id, d);
  let accepted = 0, declined = 0, declinedHere = 0, hurt = 0;
  for (const s of sugg) {
    const o = s.id ? outcomes.get(s.id) : null;
    const started = agents.some((e) => e.ev === "start" && e.session === s.session && e.type === type && e.t >= s.t && e.t - s.t < 2 * MIN);
    if (o && isHaiku(o.model)) {
      accepted++;
      const c = o.agent ? cards.find((k) => k.agent === o.agent) : null;
      if (c && (c.grade === "poor" || c.flags?.includes("retry"))) hurt++;
    } else if (started) accepted++; // launched; model unknown yet (still running): count as taken
    else if (now - s.t > 5_000) { declined++; if (session && s.session === session) declinedHere++; }
  }
  return { suggested: sugg.length, accepted, declined, declinedHere, hurt };
}

const WORK_WORDS = /\b(implement|fix|edit|write|rewrite|refactor|modify|change|create|build|add|delete|remove|design|plan|architect|review|debug|migrate|optimi[sz]e)\b/i;

/**
 * Should this launch be offered on Haiku? Only when Claude didn't name a model, the parent isn't on Haiku already,
 * the prompt reads like look-up work, and this type's own history says it's read-only (or it's a read-only built-in).
 * → { suggest: boolean, why, estUsd, estHaikuUsd }
 */
export function modelFit({ toolInput, parentModel, cards, history, now = Date.now() }) {
  const no = (why) => ({ suggest: false, why });
  const type = toolInput?.subagent_type || "general-purpose";
  if (toolInput?.model) return no("Claude chose a model for this agent");
  if (isHaiku(parentModel)) return no("already on Haiku");
  const prompt = String(toolInput?.prompt ?? "") + " " + String(toolInput?.description ?? "");
  if (WORK_WORDS.test(prompt)) return no("the task asks for changes or judgment");
  if (history.declinedHere > 0) return no("you said no to this earlier in the session");
  if (history.declined >= FIT_DECLINES_STOP && history.accepted === 0) return no("you've declined this for this agent type before");
  const st = typeStats(cards, type, now);
  const needShare = history.hurt > 0 ? 1 : FIT_READONLY_SHARE;
  const builtInReadOnly = type === "Explore";
  if (!builtInReadOnly && (st.nonHaikuRuns < FIT_MIN_RUNS || (st.readOnlyShare ?? 0) < needShare)) return no(`not enough read-only history for ${type} (${st.nonHaikuRuns} runs)`);
  const xs = cards.filter((c) => c.type === type && c.t >= now - HISTORY_MS && !isHaiku(c.model) && c.readOnly);
  const estUsd = median(xs.map((c) => c.usd)) ?? null, estHaikuUsd = median(xs.map((c) => c.haikuUsd)) ?? null;
  const why = builtInReadOnly && st.nonHaikuRuns < FIT_MIN_RUNS
    ? "Explore agents only search and read"
    : `your last ${st.nonHaikuRuns} ${type} agents here were ${Math.round((st.readOnlyShare ?? 0) * 100)}% read-only`;
  return { suggest: true, why, estUsd, estHaikuUsd };
}

// ---- overlap: does a new task touch what a running agent is already doing? ----

const PATH_TOKEN = /(?:[\w.@-]+\/)+[\w.@-]+|\b[\w@-]+\.(?:mjs|cjs|js|jsx|ts|tsx|mts|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|html|css|scss|md|json|yaml|yml|toml|sql|sh|vue|svelte)\b/g;
const COMMON = new Set(["README.md", "package.json", "tsconfig.json", "CLAUDE.md", "index.ts", "index.js", ".gitignore", "LICENSE"]);

/** Path-like words in a prompt: "packages/sessions/popup.html", "runs.mjs". */
export function pathTokens(text) {
  const out = new Set();
  for (const m of String(text ?? "").replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ").matchAll(PATH_TOKEN)) {
    const t = m[0].replace(/^\.\//, "").replace(/[.,:;)]+$/, "");
    if (t.length < 3 || /^https?:/.test(t) || /^\d/.test(t) || COMMON.has(t)) continue;
    out.add(t);
  }
  return [...out];
}

const touches = (token, path) => path === token || path.endsWith(`/${token}`) || path.includes(`/${token}/`) || path.startsWith(`${token}/`);

/**
 * What a new task shares with one running agent: tokens from the new prompt found in the agent's prompt or among
 * the files it has opened. → { shared: [names], strong } (strong = a specific file, or two or more shared names)
 */
export function overlapWith(newPrompt, running) {
  const mine = pathTokens(newPrompt);
  if (!mine.length) return { shared: [], strong: false };
  const theirs = new Set(pathTokens(running.prompt));
  const shared = mine.filter((t) => theirs.has(t) || [...theirs].some((x) => touches(t, x) || touches(x, t)) || running.files.some((f) => touches(t, f)));
  const isFile = (t) => /\.[a-z]{1,6}$/i.test(t);
  const specific = shared.some(isFile);
  const names = [...new Set((specific ? shared.filter(isFile) : shared).map(short))];
  return { shared: names, strong: names.length >= 2 || specific };
}

// ---- how many at once ----

/**
 * How many more agents like this fit before the 5-hour window reaches `ceiling` %, given the expected cost of one.
 * Null when there's no limit data or no way to turn dollars into limit points.
 */
export function capacity({ pct, pctPerUsd, agentUsd, ceiling = 80, runsOutBeforeReset = false }) {
  if (!Number.isFinite(pct) || !(pctPerUsd > 0) || !(agentUsd > 0)) return null;
  const per = agentUsd * pctPerUsd;
  if (runsOutBeforeReset) return { more: 0, perAgentPct: per, pace: true }; // the current pace alone already runs out
  return { more: Math.max(0, Math.min(MAX_AT_ONCE, Math.floor((ceiling - pct) / per))), perAgentPct: per };
}

/** True when a limits window is on pace to hit 100% before it resets (limits.mjs projection). */
export const runsOut = (w, now = Date.now()) => !!w && Number.isFinite(w.eta) && w.eta > now - 1 && (w.resetsAt == null || w.eta < w.resetsAt);

// ---- the advice ----

const ago = (ms) => (ms < MIN ? "just now" : ms < HOUR ? `${Math.round(ms / MIN)} min ago` : `${Math.round(ms / HOUR)} h ago`);
export const money = (x) => (x == null ? "?" : x < 0.01 ? "<$0.01" : x < 1 ? `$${x.toFixed(2)}` : `$${x.toFixed(2)}`);
export const modelName = (m) => { const s = String(m ?? ""); return /opus/.test(s) ? "Opus" : /sonnet/.test(s) ? "Sonnet" : /haiku/.test(s) ? "Haiku" : /fable/.test(s) ? "Fable" : s || "?"; };

/**
 * The verdict for launching one more agent.
 *   limit:    queueAdvice() result (runs.mjs)
 *   running:  [{agent, type, t, prompt, files}] agents running in this project now
 *   fit:      modelFit() result
 *   cap:      capacity() result or null
 * → { verdict: "alongside"|"fold"|"wait"|"too-many", ask: boolean, suggest: "haiku"|null, overlapWith, shared,
 *     lines: [string] (what the person sees), note: string (what main Claude sees) }
 */
export function launchAdvice({ limit, running, toolInput, fit, cap, settings = DEFAULT_SETTINGS, canAsk = true, now = Date.now() }) {
  const lines = [];
  let verdict = "alongside", ask = false;
  const prompt = `${toolInput?.description ?? ""} ${toolInput?.prompt ?? ""}`;
  let best = null;
  for (const r of running) {
    const o = overlapWith(prompt, r);
    if (o.shared.length && (!best || o.shared.length > best.o.shared.length)) best = { r, o };
  }
  if (limit.tripped) { verdict = "wait"; ask = true; lines.push(limit.reason.replace(/^\d+ agents? already running here · /, "").replace(/\.? Launch another anyway\?$/, "")); }
  else if (cap && cap.more === 0) { verdict = "too-many"; ask = true; lines.push(cap.pace ? "At the current pace the 5-hour limit runs out before it resets" : `Another agent would likely push your 5-hour limit past 80% (~${cap.perAgentPct.toFixed(1)} points each)`); }
  if (best && verdict === "alongside") verdict = "fold";
  if (best) {
    const what = `${best.r.type} agent started ${ago(now - best.r.t)}`;
    lines.push(`Overlaps with the ${what} (both on ${best.o.shared.slice(0, 3).join(", ")}): one agent could do both, or wait for its result`);
    if (best.o.strong && settings.fold) ask = true;
  }
  const suggest = fit?.suggest && settings.models && canAsk ? "haiku" : null; // never change a model without asking
  if (suggest) {
    ask = true;
    lines.push(`Run this on Haiku? ${fit.why}${fit.estUsd != null ? ` (~${money(fit.estHaikuUsd)} instead of ~${money(fit.estUsd)})` : ""}. Approve to launch on Haiku; say no to keep the original model`);
  }
  if (cap && !cap.pace && verdict !== "too-many") lines.push(`Room for about ${cap.more} more agent${cap.more === 1 ? "" : "s"} like this at once before 80%`);
  const n = running.length;
  const head = `${n} agent${n === 1 ? "" : "s"} running here`;
  const note = verdict === "fold" ? `Tollgate: this task overlaps with a running ${best.r.type} agent (${best.o.shared.slice(0, 3).join(", ")}). Prefer sending follow-up work to that agent (SendMessage) or waiting for its result over starting a parallel agent on the same files.`
    : verdict === "wait" ? "Tollgate: the 5-hour plan limit is tight. Prefer finishing running agents before starting more, and keep new agents narrow."
    : verdict === "too-many" ? "Tollgate: another agent would likely push the 5-hour limit past 80%. Prefer fewer, sequential agents."
    : cap ? `Tollgate: room for about ${cap.more} more agents at once in the 5-hour limit.` : "";
  if (!canAsk) ask = false;
  return { verdict, ask, suggest, overlapWith: best?.r.agent ?? null, shared: best?.o.shared ?? [], lines, head, note, capacity: cap?.more ?? null };
}

/** The ask text shown in Claude Code's permission prompt. */
export function askReason(a, { question = true } = {}) {
  const q = !question || a.suggest ? "" : a.verdict === "fold" ? " Launch a separate agent anyway?" : " Launch another anyway?";
  return `Tollgate · ${a.head} · ${a.lines.join(" · ")}.${q}`;
}

// ---- the brief a new agent gets at start ----

/** Extra instructions for a starting subagent, from what its siblings are on and what past agents of its type wasted. */
export function startBrief({ type, siblings, cards, now = Date.now() }) {
  const parts = ["Tollgate (efficiency): end with a short report (key findings and file:line refs, under ~300 words) since it is added to the main conversation; read each file once and keep notes instead of re-reading; don't poll with sleep loops."];
  const files = [...new Set(siblings.flatMap((s) => s.files.map(short)))].slice(0, 8);
  if (files.length) parts.push(`Other agents running in this project right now are reading: ${files.join(", ")}. Don't repeat their exploration unless your task needs it.`);
  const recent = cards.filter((c) => c.type === type && c.t >= now - HISTORY_MS);
  const count = (k) => recent.filter((c) => c.flags?.includes(k)).length;
  const tips = [];
  if (count("reread") >= 2) tips.push("re-read the same files");
  if (count("bigreport") >= 2) tips.push("wrote long final reports");
  if (count("retry") >= 2) tips.push("retried failing commands without changing them");
  if (count("bigcontext") >= 2) tips.push("let their context grow very large");
  if (tips.length) parts.push(`Past ${type} agents here ${tips.join(", ")}: avoid that.`);
  return parts.join(" ");
}

// ---- grouping a list of tasks (/tollgate-split) ----

/**
 * tasks: [{ name, prompt?, paths?: [string], edits?: boolean }]
 * Tasks that share paths go to one agent (one agent reads the shared files once). Read-only groups are offered Haiku.
 * → { groups: [{ tasks: [names], shared: [names], model: "haiku"|null, edits }], atOnce, queued, why }
 */
export function planSplit(tasks, { cap = null, fallbackAtOnce = 3 } = {}) {
  const tok = tasks.map((t) => new Set([...(t.paths ?? []), ...pathTokens(t.prompt)].map((x) => String(x).replace(/^\.\//, "").replace(/\/$/, ""))));
  const parent = tasks.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const share = (a, b) => [...a].filter((x) => [...b].some((y) => x === y || touches(x, y) || touches(y, x)));
  for (let i = 0; i < tasks.length; i++) for (let j = i + 1; j < tasks.length; j++) if (share(tok[i], tok[j]).length) parent[find(j)] = find(i);
  const groups = new Map();
  tasks.forEach((t, i) => { const r = find(i); (groups.get(r) ?? groups.set(r, []).get(r)).push(i); });
  const out = [...groups.values()].map((ix) => {
    const shared = new Set();
    for (const i of ix) for (const j of ix) if (i < j) for (const s of share(tok[i], tok[j])) shared.add(short(s));
    const edits = ix.some((i) => tasks[i].edits === true || WORK_WORDS.test(String(tasks[i].prompt ?? "")));
    return { tasks: ix.map((i) => String(tasks[i].name ?? `task ${i + 1}`)), shared: [...shared], model: edits ? null : "haiku", edits };
  });
  const limitAtOnce = cap ? Math.max(1, cap.more) : fallbackAtOnce;
  const atOnce = Math.min(out.length, limitAtOnce);
  const why = cap ? `your 5-hour limit has room for about ${cap.more} more agent${cap.more === 1 ? "" : "s"} before 80%` : "no limit data, so Tollgate caps parallel agents at 3";
  return { groups: out, atOnce, queued: out.length - atOnce, why };
}

// ---- helpers for hooks ----

const round = (x, d = 4) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
export { hash, isHaiku, median };

/** Running agents with their prompt and files, read from their live transcripts (best effort; capped). */
export function liveSiblings(runningEvents, parentTranscript, { max = 8 } = {}) {
  // projects/<slug>/<session>.jsonl, or a subagent's own projects/<slug>/<session>/subagents/agent-x.jsonl
  const dir = typeof parentTranscript !== "string" ? null : /\/subagents\/[^/]+$/.test(parentTranscript) ? dirname(dirname(dirname(parentTranscript))) : dirname(parentTranscript);
  return runningEvents.slice(-max).map((e) => {
    let prompt = "", files = [];
    const f = dir ? join(dir, e.session, "subagents", `agent-${e.agent}.jsonl`) : null;
    if (f && existsSync(f)) {
      const text = readTranscript(f);
      if (text) { const p = profileTranscript(text); prompt = p.prompt ?? ""; files = [...new Set(p.uses.map((u) => u.input.file_path ?? u.input.path).filter((x) => typeof x === "string"))]; }
      const meta = readMeta(f);
      if (meta?.description) prompt = `${meta.description} ${prompt}`;
    }
    return { ...e, prompt, files };
  });
}

// ---- learning from past agents (no hooks needed) ----

/**
 * Cards for finished subagents that never got one (they ran before the plugin, or a stop hook was missed),
 * from transcripts modified in the last 14 days that have Claude Code's .meta.json beside them.
 * `projectOf(cwd)` maps a transcript's cwd to the project key. Returns how many cards were added.
 */
export function backfillCards(dataDir, claudeHome, projectOf, now = Date.now(), { max = 200 } = {}) {
  const have = new Set(readCards(dataDir).map((c) => `${c.session}/${c.agent}`));
  let added = 0;
  let projects;
  try { projects = readdirSync(join(claudeHome, "projects")); } catch { return 0; }
  for (const p of projects) {
    let sessions;
    try { sessions = readdirSync(join(claudeHome, "projects", p)); } catch { continue; }
    for (const s of sessions) {
      const dir = join(claudeHome, "projects", p, s, "subagents");
      let names;
      try { names = readdirSync(dir); } catch { continue; }
      for (const n of names) {
        const m = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/.exec(n);
        if (!m || have.has(`${s}/${m[1]}`) || added >= max) continue;
        const f = join(dir, n);
        let st;
        try { st = statSync(f); } catch { continue; }
        if (st.mtimeMs < now - HISTORY_MS) continue;
        const meta = readMeta(f);
        if (!meta?.finished || typeof meta.agentType !== "string") continue;
        const text = readTranscript(f);
        if (!text) continue;
        const prof = profileTranscript(text);
        if (!prof.calls.length) continue;
        let cwd = null;
        for (const line of text.split("\n", 20)) { try { const d = JSON.parse(line); if (typeof d.cwd === "string") { cwd = d.cwd; break; } } catch { /* skip */ } }
        const project = (cwd && projectOf(cwd)) || null;
        if (!project) continue;
        appendEntry(dataDir, CARDS_FILE, cardRecord(agentCard(prof), { agent: m[1], session: s, project, type: meta.agentType.slice(0, 100) }), prof.t1 ?? st.mtimeMs);
        added++;
      }
    }
  }
  return added;
}

/** Recompute limit points per dollar from the 5-hour window (all transcripts) when the saved value is stale. */
export function refreshCalib({ dataDir, claudeHome, limits, now = Date.now() }) {
  const have = readCalib(dataDir, now);
  const w = limits?.fiveHour;
  if (have || !w || !Number.isFinite(w.resetsAt) || !(w.pct > 0)) return have;
  const usd = windowUsd(claudeHome, w.resetsAt - 5 * HOUR, now);
  return saveCalib(dataDir, { pct: w.pct, usd }, now) ? w.pct / usd : null;
}

// ---- summary ----

/**
 * Efficiency for a runSummary(): a card per agent (from its transcript), pairs of agents that read the same
 * files, what Haiku would have saved, and how the advice went. Text is built here and never stored.
 */
export function efficiencySummary(summary, { dataDir, now = Date.now() }) {
  const cards = new Map();
  for (const a of summary.agents) {
    const r = a.file ? cardForFile(a.file) : null;
    if (r) cards.set(a.agent, r.card);
  }
  const pairs = [];
  const list = summary.agents.filter((a) => cards.has(a.agent));
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const A = cards.get(list[i].agent), B = cards.get(list[j].agent);
    const both = A.files.filter((f) => B.files.includes(f));
    if (both.length >= 3) pairs.push({ a: list[i], b: list[j], files: both.map(short) });
  }
  const saves = [...cards.values()].reduce((n, c) => n + (c.fit?.saves ?? 0), 0);
  const decisions = readJsonl(dataDir, "decisions.jsonl").filter((d) => d.kind === "check" && d.t >= summary.since && (summary.scope.project ? d.project === summary.scope.project : d.session === summary.scope.session));
  const outcomes = new Map(readJsonl(dataDir, "decisions.jsonl").filter((d) => d.kind === "outcome").map((d) => [d.id, d]));
  const sugg = decisions.filter((d) => d.suggest === "haiku");
  const tookHaiku = sugg.filter((d) => isHaiku(outcomes.get(d.id)?.model)).length;
  const verdicts = {};
  for (const d of decisions) if (d.verdict) verdicts[d.verdict] = (verdicts[d.verdict] ?? 0) + 1;
  verdicts.overlap = decisions.filter((d) => d.overlap > 0).length;
  const grades = { good: 0, fair: 0, poor: 0 };
  for (const c of cards.values()) grades[c.grade]++;
  return { cards, pairs, saves, suggestions: sugg.length, tookHaiku, verdicts, grades };
}

const GRADE = { good: "efficient", fair: "some waste", poor: "wasteful" };

export function formatEfficiency(summary, eff) {
  const out = ["", "Efficiency"];
  if (!eff.cards.size) { out.push("No agent transcripts to grade yet."); return out.join("\n"); }
  out.push(`Graded ${eff.cards.size} agent${eff.cards.size === 1 ? "" : "s"}: ${eff.grades.good} efficient · ${eff.grades.fair} some waste · ${eff.grades.poor} wasteful`);
  for (const a of summary.agents) {
    const c = eff.cards.get(a.agent);
    if (!c) continue;
    out.push(`  ${a.agent.slice(0, 12)}  ${a.type}  ${modelName(c.model)}  ${money(c.usd)}  ${c.requests} requests  ${Math.round(c.cacheShare * 100)}% cached  → ${GRADE[c.grade]}${c.grade === "good" ? "" : `: ${c.why}`}`);
  }
  if (eff.pairs.length) {
    out.push("", "Agents that read the same files (one agent could have done both):");
    for (const p of eff.pairs.slice(0, 5)) out.push(`  ${p.a.type} ${p.a.agent.slice(0, 8)} + ${p.b.type} ${p.b.agent.slice(0, 8)}: ${p.files.length} shared, e.g. ${p.files.slice(0, 3).join(", ")}`);
  }
  if (eff.saves > 0.01) out.push("", `Read-only agents on bigger models: Haiku would have saved about ${money(eff.saves)} API-equivalent.`);
  const v = eff.verdicts, total = (v.alongside ?? 0) + (v.fold ?? 0) + (v.wait ?? 0) + (v["too-many"] ?? 0);
  if (total) out.push("", `Launch advice: ${total} checked · ${v.alongside ?? 0} fine to run alongside · ${v.overlap ?? 0} overlapped a running agent · ${(v.wait ?? 0) + (v["too-many"] ?? 0)} limit-tight · Haiku offered ${eff.suggestions}× (taken ${eff.tookHaiku}×)`);
  return out.join("\n");
}

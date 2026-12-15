/**
 * Model fit: does this prompt need the big model? Learned from your own past prompts, on this
 * machine, and checked against what switching models would cost right now.
 *
 * A past prompt counts as "small" when it took at most 3 model calls, wrote at most 1,500
 * output tokens and started no subagent: the kind of turn where Sonnet (or Haiku) usually
 * does the same job. "Tiny" is one call, no tools, at most 400 output tokens.
 *
 * Privacy: prompts are read in memory. What's saved (~/.tollgate/modelfit.json, hints.jsonl)
 * is only derived features: a verb from the fixed list below, a size bucket and yes/no flags.
 * Never prompt text, file names, paths or project names.
 *
 * Switching cost: the prompt cache belongs to one model. Switching mid-session makes the new
 * model write the whole context into its cache, which at 300k tokens costs more than many small
 * turns save. So a hint is only given when switching pays for itself over the next few turns.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { callCost, normalizeModel, parseTranscript, priceFor } from "./src/core.mjs";
import { fitLogistic, packModel, predict, unpackModel, vectorize } from "./fitmodel.mjs";
import { callBaseline } from "./anomaly.mjs";

export const INDEX_FILE = "modelfit.json";
export const HINTS_FILE = "hints.jsonl";
export const CONFIG_FILE = "config.json";
const DAY = 24 * 3600_000;
const LEARN_DAYS = 30;
export const STALE_MS = 6 * 3600_000;

/** The only words from a prompt that are ever saved: its leading verb, if it's one of these. */
export const VERBS = {
  quick: ["rename", "typo", "commit", "push", "pull", "run", "rerun", "show", "list", "print", "where", "which", "what", "open", "delete", "remove", "move", "bump", "format", "lint", "install", "check", "update", "change", "replace", "add", "undo", "revert", "translate", "summarize", "tldr"],
  big: ["design", "architect", "refactor", "implement", "build", "create", "plan", "debug", "investigate", "why", "migrate", "rewrite", "optimize", "review", "figure", "analyze", "research", "explore", "port", "write"],
  follow: ["yes", "yeah", "yep", "ok", "okay", "sure", "do", "go", "continue", "proceed", "thanks", "great", "perfect", "lgtm", "no", "nope", "try", "again", "also", "now", "and"],
};
const GROUP = Object.fromEntries(Object.entries(VERBS).flatMap(([g, ws]) => ws.map((w) => [w, g])));

/** A guess before there's any history, by kind of verb: how often such prompts are small. */
const PRIOR = { quick: 0.7, follow: 0.45, big: 0.12, other: 0.4 };
const SIZE_ADJ = { xs: 0.1, s: 0, m: -0.1, l: -0.25 };
const K = 4; // how many past prompts the prior is worth
/** How strongly the learned model is held to the built-in guess (chosen with scripts/fit-eval.mjs). */
export const LAMBDA = 5;

/** Features of a prompt. Nothing here is the prompt's own text except a verb from VERBS. */
export function features(text) {
  const t = String(text ?? "").trim();
  const words = t ? t.split(/\s+/) : [];
  const n = words.length;
  const size = n <= 8 ? "xs" : n <= 25 ? "s" : n <= 80 ? "m" : "l";
  const lead = words.slice(0, 3).map((w) => w.toLowerCase().replace(/[^a-z]/g, ""));
  const verb = lead.find((w) => GROUP[w]) ?? "other";
  const group = GROUP[verb] ?? "other";
  const code = /```|^\s*at .+:\d+|Traceback \(most recent|\b\w*Error:|^\s{4}\S/m.test(t);
  const pathCount = (t.match(/(?:^|\s)[~.]?[\w.-]*\/[\w./-]+|\b[\w-]+\.(?:m?[jt]sx?|py|go|rs|rb|java|kt|swift|c|cc|cpp|h|cs|php|md|json|ya?ml|toml|sql|html|css|sh)\b/g) ?? []).length;
  const paths = pathCount >= 2 ? 2 : pathCount;
  return { verb, group, size, code, paths, key: `${verb}|${size}|${code ? 1 : 0}|${paths}` };
}

/** Each typed prompt in a parsed session with what it turned into. */
export function promptOutcomes(parsed) {
  const out = [];
  const calls = parsed.calls;
  for (let i = 0; i < parsed.prompts.length; i++) {
    const p = parsed.prompts[i];
    const end = parsed.prompts[i + 1]?.ts ?? Infinity;
    const cs = calls.filter((c) => c.ts >= p.ts && c.ts < end);
    const main = cs.filter((c) => !c.sidechain);
    if (!main.length) continue;
    const output = main.reduce((a, c) => a + c.output, 0);
    const tools = main.reduce((a, c) => a + (c.tools ?? 0), 0);
    const agents = cs.some((c) => c.sidechain) || main.some((c) => (c.agents ?? 0) > 0);
    const small = main.length <= 3 && output <= 1500 && !agents;
    const tiny = main.length === 1 && tools === 0 && output <= 400;
    const prev = out.at(-1);
    out.push({
      ts: p.ts, session: parsed.sessionId, features: features(p.text), model: normalizeModel(main[0].model), calls: cs, small, tiny,
      // what was known when it was sent: context size, time since the last prompt, how the last one went
      context: main[0].context ?? 0,
      gap: i > 0 ? p.ts - parsed.prompts[i - 1].ts : null,
      prevSmall: prev ? prev.small : null,
    });
  }
  return out;
}

const isBig = (m) => /^claude-(opus|fable)/.test(normalizeModel(m));
const family = (m) => normalizeModel(m).match(/^claude-(opus|fable|sonnet|haiku)/)?.[1] ?? null;
/** Cheaper models to suggest, by family, and the id their prices come from. */
export const TARGETS = { sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5" };

const usdOn = (calls, model) => calls.reduce((a, c) => a + callCost(model ? { ...c, model } : c).total, 0);

function transcripts(root, since) {
  const out = [];
  const walk = (dir, depth) => {
    let names = [];
    try { names = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of names) {
      const p = join(dir, d.name);
      if (d.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (d.isFile() && d.name.endsWith(".jsonl")) { try { if (statSync(p).mtimeMs >= since) out.push(p); } catch { /* gone */ } }
    }
  };
  walk(root, 0);
  return out;
}

export const defaultProjectsDir = () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");

const readJsonl = (path) => {
  try { return readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
};

/**
 * Build the index from the last 30 days of Claude Code logs: small/tiny counts per feature
 * combination, a 7-day summary for the window, and how right past hints were.
 */
/** Every typed prompt since `since` in the Claude Code logs under `roots`, oldest first. */
export function collectOutcomes({ roots = [defaultProjectsDir()], since = 0 } = {}) {
  const all = [];
  for (const root of roots) {
    for (const file of transcripts(root, since)) {
      let parsed;
      try { parsed = parseTranscript(readFileSync(file, "utf8")); } catch { continue; }
      all.push(...promptOutcomes(parsed).filter((o) => o.ts >= since));
    }
  }
  return all.sort((a, b) => a.ts - b.ts);
}

/** Count one outcome into an index's tables (keys, verbs). */
export function addOutcome(index, o) {
  for (const [m, k] of [[index.keys, o.features.key], [index.verbs, o.features.verb]]) {
    const e = (m[k] ??= { n: 0, small: 0, tiny: 0 });
    e.n++; if (o.small) e.small++; if (o.tiny) e.tiny++;
  }
  return index;
}

export function buildIndex({ roots = [defaultProjectsDir()], hints = [], now = Date.now(), outcomes = null } = {}) {
  const since = now - LEARN_DAYS * DAY;
  const outs = (outcomes ?? collectOutcomes({ roots, since })).filter((o) => o.ts >= since && o.ts <= now);
  const tables = { keys: {}, verbs: {} };
  const week = { prompts: 0, bigPrompts: 0, smallBig: 0, smallBigUsd: 0, onSonnetUsd: 0 };
  const bySession = new Map();
  for (const o of outs) {
    if (o.session) bySession.set(o.session, (bySession.get(o.session) ?? []).concat(o));
    addOutcome(tables, o);
    if (o.ts < now - 7 * DAY) continue;
    week.prompts++;
    if (!isBig(o.model)) continue;
    week.bigPrompts++;
    if (o.small) { week.smallBig++; week.smallBigUsd += usdOn(o.calls); week.onSonnetUsd += usdOn(o.calls, TARGETS.sonnet); }
  }
  const { keys, verbs } = tables;
  // score the hints Tollgate gave: was that prompt small in the end?
  // and what the person did next: switched to the suggested model, and if so, went back within 2 prompts
  // (a sign that model wasn't enough for the work that followed)
  const scored = [];
  let followed = 0, backedOut = 0;
  for (const h of hints) {
    const outs = bySession.get(h.session) ?? [];
    const i = outs.findIndex((x) => x.ts >= h.t - 5000 && x.ts <= h.t + 180_000);
    if (i < 0) continue;
    const o = outs[i];
    scored.push({ t: h.t, right: h.to === "haiku" ? o.tiny || o.small : o.small });
    const next = outs.slice(h.mode === "ask" ? i : i + 1, (h.mode === "ask" ? i : i + 1) + 3);
    const at = next.findIndex((x) => family(x.model) === h.to);
    if (at < 0) continue;
    followed++;
    if (next.slice(at + 1).some((x) => isBig(x.model))) backedOut++;
  }
  const recent = scored.sort((a, b) => a.t - b.t).slice(-20);
  const right = recent.filter((s) => s.right).length;
  const quiet = recent.length >= 10 && right / recent.length < 0.6;
  // the learned model: a dozen weights fitted to these prompts (see fitmodel.mjs)
  const model = outs.length ? packModel(fitLogistic(outs, { lambda: LAMBDA, iters: 1000 }), outs.length) : null;
  const baseline = callBaseline(outs); // your usual cost per model call (anomaly.mjs)
  return { version: 2, builtAt: now, keys, verbs, model, baseline, week, hints: { given: hints.length, scored: recent.length, right, followed, backedOut }, quiet };
}

export function readIndex(dataDir) {
  try { return JSON.parse(readFileSync(join(dataDir, INDEX_FILE), "utf8")); } catch { return null; }
}

export function readHints(dataDir) {
  return readJsonl(join(dataDir, HINTS_FILE));
}

export function logHint(dataDir, entry) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  appendFileSync(join(dataDir, HINTS_FILE), JSON.stringify(entry) + "\n", { mode: 0o600 });
}

/** Build and save the index. Returns it. */
export function learn({ dataDir, roots, now = Date.now() } = {}) {
  const index = buildIndex({ roots, hints: readHints(dataDir).filter((h) => h.t >= now - LEARN_DAYS * DAY), now });
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // a unique name, created exclusively, so a pre-planted file or symlink can't be written through
  const tmp = join(dataDir, `${INDEX_FILE}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  writeFileSync(tmp, JSON.stringify(index), { flag: "wx", mode: 0o600 });
  renameSync(tmp, join(dataDir, INDEX_FILE));
  return index;
}

export function readConfig(dataDir) {
  try { return JSON.parse(readFileSync(join(dataDir, CONFIG_FILE), "utf8")) ?? {}; } catch { return {}; }
}
export function writeConfig(dataDir, patch) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDir, CONFIG_FILE), JSON.stringify({ ...readConfig(dataDir), ...patch }, null, 2) + "\n", { mode: 0o600 });
}
/** "off" | "tip" | "ask" */
export const hintMode = (dataDir) => (["tip", "ask"].includes(readConfig(dataDir).hint) ? readConfig(dataDir).hint : "off");

const clamp = (x) => Math.min(0.95, Math.max(0.02, x));

/**
 * Should this prompt go to a cheaper model than `model`? Uses your history for prompts with the
 * same features, starting from a guess by kind of verb. Never suggests a bigger model.
 * → { to: "sonnet" | "haiku", p, n, similar } or null
 */
/** The built-in guess for features, before any history. */
export const rulesP = (f) => clamp(PRIOR[f.group] + SIZE_ADJ[f.size] - (f.code ? 0.1 : 0) - (f.paths >= 2 ? 0.1 : 0));

/** Chance a prompt with these features is small: the guess, pulled toward your history for its verb, then its exact features. */
export function tableP(f, index) {
  const v = index?.verbs?.[f.verb] ?? { n: 0, small: 0, tiny: 0 };
  const kk = index?.keys?.[f.key] ?? { n: 0, small: 0, tiny: 0 };
  const pVerb = (v.small + K * rulesP(f)) / (v.n + K);
  return { p: (kk.small + K * pVerb) / (kk.n + K), v, kk };
}

/**
 * Chance a prompt is small. The learned model when the index has one, else the count table.
 * `ctx`: what's known about the session right now: context tokens, ms since the last prompt,
 * whether the last prompt was small.
 */
export function smallP(f, index, ctx = {}) {
  const t = tableP(f, index);
  const w = unpackModel(index?.model);
  if (!w) return { ...t, by: "table" };
  return { ...t, p: predict(w, vectorize({ features: f, context: ctx.context ?? 0, gap: ctx.gap ?? null, prevSmall: ctx.prevSmall ?? null })), by: "model" };
}

export function suggest(text, { model, index = null, ctx = {} } = {}) {
  const fam = family(model);
  if (!fam || fam === "haiku") return null;
  const f = features(text);
  const { p, v, kk } = smallP(f, index, ctx);
  const similar = kk.n >= 5 ? kk : v;
  // Haiku only from your own history of one-call answers, never from the guess alone
  const pTiny = (kk.tiny + K * 0.1) / (kk.n + K);
  if (kk.n >= 8 && pTiny >= 0.8 && (f.size === "xs" || f.size === "s") && f.group !== "big") return { to: "haiku", p: pTiny, n: kk.n, similar, features: f };
  if (fam !== "sonnet" && p >= 0.75) return { to: "sonnet", p, n: similar.n, similar, features: f };
  return null;
}

/** What a typical small turn costs on a model at this context: 2 calls, each re-reading it. */
function smallTurnUsd(model, context, ttl) {
  const p = priceFor(model, context);
  if (!p) return null;
  const write = ttl >= 3600_000 ? p.write1h : p.write5m;
  return (2 * (context * p.cacheRead + 800 * write + 600 * p.output)) / 1e6;
}

/**
 * Extra cost of switching now: the new model writes the whole context into its cache, where
 * staying would have read it cheaply. Nothing extra when the cache has expired anyway.
 */
export function switchCost({ from, to, context = 0, warm = false, ttl = 300_000 }) {
  const a = priceFor(from, context), b = priceFor(to, context);
  if (!a || !b || !context) return 0;
  const writeB = ttl >= 3600_000 ? b.write1h : b.write5m;
  const writeA = ttl >= 3600_000 ? a.write1h : a.write5m;
  return Math.max(0, (context * (writeB - (warm ? a.cacheRead : writeA))) / 1e6);
}

const fmt$ = (x) => (x < 0.01 ? "under 1¢" : x < 1 ? `~${Math.round(x * 100)}¢` : `~$${x.toFixed(2)}`);
const label = { sonnet: "Sonnet", haiku: "Haiku" };

/**
 * The hint for a prompt about to be sent, or null. `model` is the session's current model,
 * `context`/`warm`/`ttl` its cache. Only when the hint is confident and switching pays off
 * over the next 5 small turns.
 */
export function decide({ prompt, model, context = 0, warm = false, ttl = 300_000, index = null, gap = null, prevSmall = null }) {
  if (index?.quiet) return null;
  const s = suggest(prompt, { model, index, ctx: { context, gap, prevSmall } });
  if (!s) return null;
  const to = TARGETS[s.to];
  const cost = switchCost({ from: model, to, context, warm, ttl });
  const here = smallTurnUsd(model, context, ttl), there = smallTurnUsd(to, context, ttl);
  if (here === null || there === null || here <= there) return null;
  const saving = 5 * s.p * (here - there);
  if (cost > saving) return null;
  const share = there / here;
  const cheaper = share <= 0.15 ? "a small fraction of" : share <= 0.6 ? "about half" : `about ${Math.round(share * 100)}% of`;
  const why = s.similar.n >= 5 && s.similar.small / s.similar.n >= 0.6
    ? `${s.similar.small} of your ${s.similar.n} similar prompts were quick`
    : "it looks like a quick one";
  const sw = !context ? "" : cost === 0 ? (warm ? "" : " Your cache has expired, so switching now costs nothing extra.") : ` Switching now re-reads the conversation once (${fmt$(cost)}).`;
  return {
    to: s.to,
    p: s.p,
    cost,
    features: s.features,
    text: `${label[s.to]} would likely do this for ${cheaper} the cost (${why}). Type /model ${s.to} to switch.${sw}`,
  };
}

// ---- switch guard: what a /model switch costs, said before it happens ----

export const SWITCHES_FILE = "switches.jsonl";
/** Below this extra cost, or when it pays off within this many quick turns, a switch just goes through. */
const ALLOW_UNDER_USD = 0.05;
const ALLOW_WITHIN_TURNS = 3;
const NAMES = { opus: "Opus", fable: "Fable", sonnet: "Sonnet", haiku: "Haiku" };
const nameOf = (m) => NAMES[family(m)] ?? normalizeModel(m);
const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}k`);

/** Whether the switch guard is on: "on" | "off" (off until turned on). */
export const guardOn = (dataDir) => readConfig(dataDir).guard === "on";

/**
 * Advice for a /model switch about to happen, from Claude Code's PreModelSwitch input, or null
 * to leave Claude Code's own behavior alone. Claude Code already asks "Switch model?" when the
 * cache is warm, without a number; this puts the cost and the payoff in that question, and lets
 * a switch through without asking when it costs next to nothing.
 * → { decision: "ask" | "allow", cost, perTurn, turns, text }
 */
export function switchAdvice({ from, to, context = 0, warm = false, ttl = 300_000, estimate = null }) {
  if (!warm || !context || !from || !to || normalizeModel(from) === normalizeModel(to)) return null; // no cache to lose: nothing to add
  // Claude Code shows up to 7 lines of this and cuts each one at the terminal's width: short lines
  const toName = nameOf(to), tokens = fmtTokens(context);
  if (!priceFor(from, context) || !priceFor(to, context)) {
    if (typeof estimate !== "number" || estimate <= 0) return null;
    return { decision: "ask", cost: estimate, perTurn: null, turns: null, text: `Switching to ${toName} re-caches all ${tokens} tokens of this conversation:\nabout ${fmt$(estimate)} at API prices.` };
  }
  const cost = switchCost({ from, to, context, warm, ttl });
  const perTurn = smallTurnUsd(from, context, ttl) - smallTurnUsd(to, context, ttl);
  const turns = perTurn > 0 ? Math.max(1, Math.ceil(cost / perTurn)) : null;
  if (cost < ALLOW_UNDER_USD || (turns !== null && turns <= ALLOW_WITHIN_TURNS)) {
    return { decision: "allow", cost, perTurn, turns, text: `Switching to ${toName} costs ${fmt$(cost)} extra here, so it went straight through.` };
  }
  const lines = [
    `Switching to ${toName} now costs ${fmt$(cost)} extra (API prices).`,
    `${toName} has to re-cache all ${tokens} tokens of this conversation.`,
  ];
  if (turns !== null) {
    lines.push(`Then each quick turn is ${fmt$(perTurn)} cheaper: pays off after ~${turns} turns.`);
    lines.push("Cheaper: finish this task here, then /clear and switch.");
  } else {
    lines.push(`${toName} also costs more per turn. Worth it for a hard problem;`, "for a fresh start, /clear first.");
  }
  return { decision: "ask", cost, perTurn, turns, text: lines.join("\n") };
}

export function logSwitch(dataDir, entry) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  appendFileSync(join(dataDir, SWITCHES_FILE), JSON.stringify(entry) + "\n", { mode: 0o600 });
}

/** Switch guard answers in the last 7 days: how many it asked about, and their total extra cost. */
export function switchSummary(dataDir, now = Date.now()) {
  let lines = [];
  try { lines = readFileSync(join(dataDir, SWITCHES_FILE), "utf8").split("\n").filter(Boolean); } catch { /* none yet */ }
  const week = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((e) => e && now - e.t < 7 * DAY);
  const asked = week.filter((e) => e.decision === "ask");
  return { asked: asked.length, askedUsd: asked.reduce((a, e) => a + (e.cost ?? 0), 0), allowed: week.length - asked.length };
}

/** The 7-day summary shown in the window, or null before the first learn. */
export function fitSummary(index, mode) {
  if (!index) return { mode, built: false };
  const w = index.week ?? {};
  return {
    mode,
    built: true,
    builtAt: index.builtAt,
    prompts: w.prompts ?? 0,
    bigPrompts: w.bigPrompts ?? 0,
    smallBig: w.smallBig ?? 0,
    smallBigUsd: w.smallBigUsd ?? 0,
    onSonnetUsd: w.onSonnetUsd ?? 0,
    hints: { given: 0, scored: 0, right: 0, followed: 0, backedOut: 0, ...index.hints },
    by: index.model ? "model" : "table",
    quiet: !!index.quiet,
  };
}

/** Rebuild the index if it's missing or older than 6 hours. Returns true if it rebuilt. */
export function learnIfStale({ dataDir, roots, now = Date.now() } = {}) {
  const idx = readIndex(dataDir);
  if (idx && now - idx.builtAt < STALE_MS) return false;
  learn({ dataDir, roots, now });
  return true;
}

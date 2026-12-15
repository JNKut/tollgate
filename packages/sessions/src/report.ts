/**
 * One-off token report over every Claude Code session on this machine.
 * Everything stays local: it reads ~/.claude/projects and writes a markdown file.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import {
  callCost, compactionWhatIf, findMisses, normalizeModel, parseTranscript, priceFor,
  type Call, type Miss, type Parsed,
} from "./core.mjs";

export interface SessionData extends Parsed {
  file: string;
  project: string;
}

/** Find every *.jsonl transcript under the Claude projects folder (subagent logs included). */
export function findTranscripts(root: string): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (name.endsWith(".jsonl")) out.push(p);
    }
  };
  walk(root, 0);
  return out;
}

/** Short project label from the session's working directory. */
export function projectName(cwd: string | null, file: string): string {
  if (cwd) return cwd.includes("/scratch-workspaces/") ? "scratch" : basename(cwd);
  return basename(join(file, ".."));
}

export function loadSessions(root: string, sinceMs = 0): SessionData[] {
  const sessions: SessionData[] = [];
  for (const file of findTranscripts(root)) {
    const parsed = parseTranscript(readFileSync(file, "utf8"));
    parsed.calls = parsed.calls.filter((c) => c.ts >= sinceMs);
    parsed.prompts = parsed.prompts.filter((p) => p.ts >= sinceMs);
    if (!parsed.calls.length) continue;
    sessions.push({ ...parsed, file, project: projectName(parsed.cwd, file) });
  }
  return sessions.sort((a, b) => a.calls[0]!.ts - b.calls[0]!.ts);
}

export interface PromptCost { session: SessionData; text: string; ts: number; usd: number; calls: number; peakContext: number }

/** Group calls under the prompt that started them. */
export function costPerPrompt(s: SessionData): PromptCost[] {
  const out: PromptCost[] = [];
  const main = s.calls;
  for (let i = 0; i < s.prompts.length; i++) {
    const p = s.prompts[i]!;
    const end = s.prompts[i + 1]?.ts ?? Infinity;
    const cs = main.filter((c) => c.ts >= p.ts && c.ts < end);
    if (!cs.length) continue;
    out.push({ session: s, text: p.text, ts: p.ts, usd: sum(cs.map((c) => callCost(c).total)), calls: cs.length, peakContext: Math.max(...cs.map((c) => c.context)) });
  }
  return out;
}

const BANDS = [
  { label: "under 50k", max: 50_000 },
  { label: "50k–100k", max: 100_000 },
  { label: "100k–200k", max: 200_000 },
  { label: "200k–400k", max: 400_000 },
  { label: "over 400k", max: Infinity },
];

export interface Report {
  sessions: SessionData[];
  calls: Call[];
  total: { usd: number; input: number; cacheRead: number; cacheWrite: number; output: number; thinkingTokens: number; outputTokens: number };
  unpricedModels: string[];
  byModel: { model: string; calls: number; usd: number }[];
  bands: { label: string; calls: number; usd: number; avgContext: number }[];
  misses: Miss[];
  whatIf: ReturnType<typeof compactionWhatIf>[];
  prompts: PromptCost[];
  crossCheck: { session: string; ours: number; claudeCode: number }[];
  writeTtl: { w5m: number; w1h: number };
}

export function buildReport(sessions: SessionData[]): Report {
  const calls = sessions.flatMap((s) => s.calls);
  const parts = calls.map(callCost);
  const unpriced = [...new Set(calls.filter((c) => !priceFor(c.model)).map((c) => normalizeModel(c.model)))];

  const byModelMap = new Map<string, { calls: number; usd: number }>();
  calls.forEach((c, i) => {
    const m = normalizeModel(c.model);
    const e = byModelMap.get(m) ?? { calls: 0, usd: 0 };
    e.calls++; e.usd += parts[i]!.total;
    byModelMap.set(m, e);
  });

  let lo = 0;
  const bands = BANDS.map((b) => {
    const idx = calls.map((c, i) => [c, i] as const).filter(([c]) => c.context >= lo && c.context < b.max);
    lo = b.max;
    return { label: b.label, calls: idx.length, usd: sum(idx.map(([, i]) => parts[i]!.total)), avgContext: idx.length ? sum(idx.map(([c]) => c.context)) / idx.length : 0 };
  });

  const whatIf = [100_000, 200_000, 300_000].map((t) => {
    const per = sessions.map((s) => compactionWhatIf(s.calls, t));
    return { threshold: t, resets: sum(per.map((w) => w.resets)), savedUsd: sum(per.map((w) => w.savedUsd)), resetCostUsd: sum(per.map((w) => w.resetCostUsd)), netUsd: sum(per.map((w) => w.netUsd)) };
  });

  // Claude Code keeps its own running cost ("cost-state") for the latest process of a session.
  // When its models match ours, compare, as a check that the price math is right.
  const crossCheck = sessions.filter((s) => s.costState).map((s) => {
    const models = new Set(Object.keys(s.costState!.modelUsage).map(normalizeModel));
    const ours = sum(s.calls.filter((c) => models.has(normalizeModel(c.model))).map((c) => callCost(c).total));
    return { session: s.title ?? s.sessionId?.slice(0, 8) ?? basename(s.file), ours, claudeCode: s.costState!.totalUsd };
  });

  return {
    sessions, calls,
    total: {
      usd: sum(parts.map((p) => p.total)), input: sum(parts.map((p) => p.input)), cacheRead: sum(parts.map((p) => p.cacheRead)),
      cacheWrite: sum(parts.map((p) => p.cacheWrite)), output: sum(parts.map((p) => p.output)),
      thinkingTokens: sum(calls.map((c) => c.thinking)), outputTokens: sum(calls.map((c) => c.output)),
    },
    unpricedModels: unpriced,
    byModel: [...byModelMap].map(([model, v]) => ({ model, ...v })).sort((a, b) => b.usd - a.usd),
    bands,
    misses: sessions.flatMap((s) => findMisses(s.calls, s.compactions)),
    whatIf,
    prompts: sessions.flatMap(costPerPrompt).sort((a, b) => b.usd - a.usd),
    crossCheck,
    writeTtl: { w5m: sum(calls.map((c) => c.w5m)), w1h: sum(calls.map((c) => c.w1h)) },
  };
}

// ---------- rendering ----------

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const usd = (x: number) => (x >= 100 ? `$${x.toFixed(0)}` : x >= 1 ? `$${x.toFixed(2)}` : `$${x.toFixed(3)}`);
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((100 * a) / b)}%` : "–");
const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}k`);
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const mins = (ms: number) => (ms >= 3600_000 ? `${(ms / 3600_000).toFixed(1)} h` : `${Math.round(ms / 60_000)} min`);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s).replace(/\|/g, "/");

/** Plain-English suggestions, each only when the data supports it. */
export function suggestions(r: Report): string[] {
  const out: string[] = [];
  const t = r.total.usd;
  const big = r.bands.slice(3);
  const bigUsd = sum(big.map((b) => b.usd));
  const bigCalls = sum(big.map((b) => b.calls));
  const best = [...r.whatIf].sort((a, b) => b.netUsd - a.netUsd)[0];
  if (bigUsd > 0.25 * t && best && best.netUsd > 0) {
    out.push(`**Start fresh or /compact sooner.** ${pct(bigUsd, t)} of your spend (${usd(bigUsd)}) came from ${bigCalls} turns sent with more than 200k tokens of context. ` +
      `Compacting whenever context passed ${k(best.threshold)} would have saved about ${usd(best.netUsd)} (${pct(best.netUsd, t)}), at most; that ignores the cost of re-explaining what a summary drops.`);
  }
  const idle = r.misses.filter((m) => m.cause === "idle");
  if (idle.length) {
    const x = sum(idle.map((m) => m.excessUsd));
    out.push(`**Long breaks cost you.** ${idle.length} time${idle.length > 1 ? "s" : ""} you came back after the cache expired, and the next turn re-wrote the whole context: ${usd(x)} extra in total. ` +
      `After a long break on a big session, a new session (or /compact first) is usually cheaper than continuing.`);
  }
  if (r.total.cacheWrite > 0.3 * t && r.writeTtl.w1h > r.writeTtl.w5m) {
    out.push(`**Cache writes are ${pct(r.total.cacheWrite, t)} of your spend.** Claude Code caches with a 1-hour lifetime, so every new token (each file read, tool result and reply) is written at 2× the input price. ` +
      `Reading large files or long command output into the conversation is the main driver; ask for the specific lines instead.`);
  }
  if (r.total.outputTokens > 0 && r.total.thinkingTokens > 0.4 * r.total.outputTokens && r.total.output > 0.2 * t) {
    out.push(`**Thinking is ${pct(r.total.thinkingTokens, r.total.outputTokens)} of output tokens.** For routine edits, a lower effort level cuts this.`);
  }
  const other = r.misses.filter((m) => m.cause === "other" && m.excessUsd > 0.1);
  if (other.length) out.push(`**${other.length} cache rebuild${other.length > 1 ? "s" : ""} mid-session** (${usd(sum(other.map((m) => m.excessUsd)))}), usually from switching model or changing tools or settings. Switch models at the start of a session, not in the middle.`);
  if (!out.length) out.push("Nothing stands out: contexts stayed small and the cache stayed warm.");
  return out;
}

export function renderReport(r: Report): string {
  const t = r.total;
  const L: string[] = [];
  const first = Math.min(...r.calls.map((c) => c.ts));
  const last = Math.max(...r.calls.map((c) => c.ts));
  L.push(`# Where your Claude Code tokens went`, "");
  L.push(`${r.sessions.length} sessions, ${r.calls.length} model calls, ${sum(r.sessions.map((x) => x.prompts.length))} prompts, ${day(first)} to ${day(last)}.`);
  L.push(`**API-equivalent cost: ${usd(t.usd)}.** On a Pro/Max plan you don't pay this per token; read it as how fast you use up your plan's limits.`, "");
  if (r.unpricedModels.length) L.push(`_Not priced (unknown model): ${r.unpricedModels.join(", ")}._`, "");

  L.push(`## What to change`, "");
  for (const s of suggestions(r)) L.push(`- ${s}`);
  L.push("");

  L.push(`## Where the money went`, "");
  L.push(`| | Cost | Share |`, `|---|---:|---:|`);
  L.push(`| Re-reading cached context (cache reads) | ${usd(t.cacheRead)} | ${pct(t.cacheRead, t.usd)} |`);
  L.push(`| Writing new content to the cache | ${usd(t.cacheWrite)} | ${pct(t.cacheWrite, t.usd)} |`);
  L.push(`| Output (replies, tool calls, thinking) | ${usd(t.output)} | ${pct(t.output, t.usd)} |`);
  L.push(`| Uncached input | ${usd(t.input)} | ${pct(t.input, t.usd)} |`);
  L.push("", `Thinking was ${k(t.thinkingTokens)} of ${k(t.outputTokens)} output tokens.`, "");

  if (r.byModel.length > 1) {
    L.push(`| Model | Calls | Cost |`, `|---|---:|---:|`);
    for (const m of r.byModel) L.push(`| ${m.model} | ${m.calls} | ${usd(m.usd)} |`);
    L.push("");
  }

  L.push(`## Context size`, "");
  L.push(`Every turn re-sends the whole conversation, so a long session costs more per turn even for a one-line question.`, "");
  L.push(`| Context sent | Turns | Avg context | Cost | Share |`, `|---|---:|---:|---:|---:|`);
  for (const b of r.bands) if (b.calls) L.push(`| ${b.label} | ${b.calls} | ${k(b.avgContext)} | ${usd(b.usd)} | ${pct(b.usd, t.usd)} |`);
  L.push("");
  L.push(`**What if you had compacted earlier?** (upper bound; each compaction costs one full read plus ~8k tokens of summary)`, "");
  L.push(`| Compact when context passes | Compactions | Saved | Compaction cost | Net |`, `|---:|---:|---:|---:|---:|`);
  for (const w of r.whatIf) L.push(`| ${k(w.threshold)} | ${w.resets} | ${usd(w.savedUsd)} | ${usd(w.resetCostUsd)} | **${usd(w.netUsd)}** (${pct(w.netUsd, t.usd)}) |`);
  L.push("");

  L.push(`## Cache rebuilds`, "");
  if (!r.misses.length) L.push(`None: the cache stayed warm.`, "");
  else {
    L.push(`Turns that had to re-write most of the context instead of reading it from cache.`, "");
    L.push(`| When | Session | Why | Gap | Re-written | Extra cost |`, `|---|---|---|---:|---:|---:|`);
    const why = { idle: "cache expired during a break", compaction: "just compacted (expected)", other: "cache invalidated (model or settings change?)" };
    for (const m of r.misses) {
      const s = r.sessions.find((x) => x.calls.includes(m.call))!;
      L.push(`| ${new Date(m.call.ts).toISOString().slice(0, 16).replace("T", " ")} | ${clip(s.title ?? s.project, 30)} | ${why[m.cause]} | ${mins(m.gapMs)} | ${k(m.rewritten)} | ${usd(m.excessUsd)} |`);
    }
    L.push("");
  }

  L.push(`## Most expensive prompts`, "");
  L.push(`| Cost | Calls | Peak context | Prompt |`, `|---:|---:|---:|---|`);
  for (const p of r.prompts.slice(0, 10)) L.push(`| ${usd(p.usd)} | ${p.calls} | ${k(p.peakContext)} | ${clip(p.text, 80)} |`);
  L.push("");

  L.push(`## Sessions`, "");
  L.push(`| Started | Project | Session | Prompts | Calls | Peak context | Compactions | Cost |`, `|---|---|---|---:|---:|---:|---:|---:|`);
  for (const s of r.sessions) {
    L.push(`| ${day(s.calls[0]!.ts)} | ${s.project} | ${clip(s.title ?? s.sessionId?.slice(0, 8) ?? "", 34)} | ${s.prompts.length} | ${s.calls.length} | ${k(Math.max(...s.calls.map((c) => c.context)))} | ${s.compactions.length} | ${usd(sum(s.calls.map((c) => callCost(c).total)))} |`);
  }
  L.push("");

  if (r.crossCheck.length) {
    L.push(`## Check against Claude Code's own numbers`, "");
    L.push(`Claude Code saves a running cost for each session's latest run. Ours should match it when the same models are included.`, "");
    L.push(`| Session | Ours | Claude Code |`, `|---|---:|---:|`);
    for (const c of r.crossCheck) L.push(`| ${clip(c.session, 40)} | ${usd(c.ours)} | ${usd(c.claudeCode)} |`);
    L.push("", `_A gap usually means the session was resumed: Claude Code's figure covers only the latest run._`, "");
  }
  return L.join("\n");
}

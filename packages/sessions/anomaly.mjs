/**
 * Is this session costing much more than your usual? Learned from your own logs, checked live.
 *
 * Why per call and not per prompt: what a prompt costs depends on the task (a rename vs a
 * refactor varies 100×), so "this prompt is expensive" is mostly noise. What one model call costs
 * depends on the context it re-reads, the model's price and whether the cache was hit, which is
 * steady for one person and moves when something's wrong: context grew far past your usual, a
 * pricier model, or the cache keeps being rebuilt.
 *
 * How: your baseline is the median and spread of log(cost per call) over the last 30 days. In a
 * session, each call's cost becomes a robust z-score against it, and a CUSUM adds up how far calls
 * run above your usual, so one pricey call doesn't trip it but a sustained shift does. Then it says
 * which of context, model or cache rebuilds explains the shift.
 */
import { callCost, findMisses, fmtK, fmtUsd, normalizeModel } from "./src/core.mjs";

const MIN_CALLS = 200; // baseline needs this many calls
const K = 0.5; // CUSUM slack: calls within half a spread of your usual add nothing
const H = 5; // CUSUM alarm level
const MIN_RATIO = 3; // and recent calls must cost at least 3× your usual
const RECENT = 5;

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };

/** Your usual call, from outcomes' calls (main thread only): median and spread of log cost, median context. */
export function callBaseline(outcomes) {
  const calls = outcomes.flatMap((o) => o.calls.filter((c) => !c.sidechain));
  const rows = calls.map((c) => ({ usd: callCost(c).total, ctx: c.context })).filter((r) => r.usd > 0);
  if (rows.length < MIN_CALLS) return null;
  const logs = rows.map((r) => Math.log(r.usd));
  const med = median(logs);
  const mad = median(logs.map((l) => Math.abs(l - med)));
  const r3 = (x) => Math.round(x * 1000) / 1000;
  return { n: rows.length, medLog: r3(med), scale: r3(Math.max(0.1, 1.4826 * mad)), medCtx: Math.round(median(rows.map((r) => r.ctx))), medUsd: r3(Math.exp(med)) };
}

/**
 * The live check for one parsed session.
 * → { shift: { ratio, cause, text } | null, misses: { count, usd } }
 * `shift` needs the baseline; `misses` (cache rebuilds so far, not counting compactions, and what
 * they cost over reading the cache) only needs the session. The status line adds the misses total
 * to its own "cache expired" / "rebuilt the cache" warnings, which already say when it happens.
 */
export function sessionCheck(parsed, baseline) {
  const calls = parsed.calls.filter((c) => !c.sidechain);
  const ms = findMisses(calls, parsed.compactions).filter((m) => m.cause !== "compaction");
  const misses = { count: ms.length, usd: ms.reduce((a, m) => a + m.excessUsd, 0) };
  if (!baseline || calls.length < RECENT) return { shift: null, misses };
  let s = 0;
  for (const c of calls) {
    const usd = callCost(c).total;
    if (usd <= 0) continue;
    s = Math.max(0, s + (Math.log(usd) - baseline.medLog) / baseline.scale - K);
  }
  const recent = calls.slice(-RECENT);
  const recentUsd = median(recent.map((c) => callCost(c).total));
  const ratio = recentUsd / baseline.medUsd;
  if (s < H || ratio < MIN_RATIO) return { shift: null, misses };
  const ctx = median(recent.map((c) => c.context));
  const writeShare = recent.reduce((a, c) => a + callCost(c).cacheWrite, 0) / Math.max(1e-9, recent.reduce((a, c) => a + callCost(c).total, 0));
  const pricey = /^claude-fable/.test(normalizeModel(recent.at(-1).model));
  const cause = writeShare > 0.5 ? "cache" : ctx >= 2 * baseline.medCtx ? "context" : pricey ? "model" : "other";
  const why = {
    cache: "most of it is the cache being rebuilt",
    context: `context ${fmtK(ctx)} vs your usual ${fmtK(baseline.medCtx)}: /compact or start fresh`,
    model: "Fable costs 2× Opus per token",
    other: "long answers or many tool calls",
  }[cause];
  return { shift: { ratio, cause, text: `calls here cost ${Math.round(ratio)}× your usual (${fmtUsd(recentUsd)} vs ${fmtUsd(baseline.medUsd)}): ${why}` }, misses };
}

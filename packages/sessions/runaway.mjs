/**
 * Runaway detector: is the live session stuck or burning money abnormally?
 *
 * Three signals, from the transcript only (nothing is sent anywhere, and no tool input or
 * output text is kept: only hashes, tool names and timestamps):
 *   repeat  the same tool with the same input, again and again, getting the same answer
 *   errors  a streak of consecutive failed tool calls
 *   burn    $/min over the last few minutes far above this person's own usual
 *
 * Everything is pure (events and costs in, verdict out) so it's unit-testable; the popup
 * feeds it. Every threshold is a named constant with its reasoning. The bias is toward
 * silence: an agent working through a long task should never trip it, so each signal is
 * set well past what normal work produces, and the repeat signal also needs the results
 * to be identical (a poll whose output keeps changing is progress, not a loop).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// ---- repeat ----
/** Same call this many times in a row. Re-running a failing check 3 times is ordinary
 *  debugging; 6 identical calls with identical results means no new information is arriving. */
export const REPEAT_IN_A_ROW = 6;
/** Or this many of the last REPEAT_WINDOW calls, to catch A,B,A,A,B,A style loops that a strict
 *  "in a row" test misses. 8 of 12 is two thirds of recent activity being one call. */
export const REPEAT_IN_WINDOW = 8;
export const REPEAT_WINDOW = 12;
/** A genuine loop gets (nearly) the same output each time; allow 2 distinct results (e.g. the
 *  first run differs from the rest). More variety than that means something is changing. */
export const REPEAT_MAX_DISTINCT_RESULTS = 2;
/** Tools that are polled by design, plus the plain wait. Never flagged as repeats. */
export const POLLING_TOOLS = new Set(["TaskOutput", "TaskGet", "TaskList", "BashOutput", "Monitor", "Sleep", "ScheduleWakeup", "TodoWrite", "CronList"]);

// ---- errors ----
/** Consecutive failed tool calls. Agents hit 2-4 in a row all the time (a patch that doesn't
 *  apply, a wrong path, then a retry); 8 means it isn't learning from the failures. */
export const ERROR_STREAK = 8;

// ---- burn rate ----
export const BURN_WINDOW_MS = 10 * 60_000;
/** The short window must be hot too, so a spike that already ended doesn't keep the banner up. */
export const BURN_RECENT_MS = 5 * 60_000;
/** Absolute floor in $/min (= $60/h). Heavy Opus sessions with parallel subagents run at
 *  roughly $0.2-0.6/min, so this is only reached by something unusual, even for big spenders. */
export const BURN_FLOOR_USD_PER_MIN = 1;
/** Higher floor when there's too little history to know what's usual. */
export const BURN_FLOOR_NO_HISTORY_USD_PER_MIN = 2;
/** At least this many times the person's own 90th-percentile 10-minute rate. P90 (not median)
 *  because agentic work is bursty: a busy-but-normal window sits near their P90, and 3x that
 *  is a clear departure. */
export const BURN_MULTIPLE = 3;
/** Need this many past active 10-minute windows before trusting "usual" (about 2 hours of use). */
export const BURN_MIN_HISTORY_WINDOWS = 12;
/** A window with fewer calls than this is noise (one huge call is a big prompt, not a runaway). */
export const BURN_MIN_CALLS = 6;

// ---- liveness ----
/** Only speak while the session is moving: last logged activity within this. A long tool run
 *  (a build or test suite) can be quiet for minutes, so 5 rather than 1. */
export const LIVE_MS = 5 * 60_000;

const sha = (s) => createHash("sha1").update(s).digest("hex").slice(0, 12);

/** JSON with sorted keys, so the same input hashes the same whatever order the fields came in. */
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (typeof b?.text === "string" ? b.text : "")).join("") : "");
// the user said no / interrupted: that's not the tool failing
const DECLINED = /doesn't want to proceed|Request interrupted/i;

/**
 * Tool events of the main conversation, in order:
 *   { kind: "call", ts, id, name, key }   key = hash of tool name + input
 *   { kind: "result", ts, id, error, declined, sig }   sig = hash of the output
 *   { kind: "prompt", ts }                a human message (they're watching: streaks reset)
 */
export function parseToolEvents(transcript) {
  const out = [];
  for (const line of transcript.split("\n")) {
    if (!line || !(line.includes('"tool_use"') || line.includes('"tool_result"') || line.includes('"type":"user"'))) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d.isSidechain || (d.type !== "assistant" && d.type !== "user")) continue;
    const ts = Date.parse(d.timestamp);
    if (!Number.isFinite(ts)) continue;
    const content = d.message?.content;
    if (d.type === "assistant") {
      if (!Array.isArray(content)) continue;
      for (const b of content) if (b?.type === "tool_use" && typeof b.name === "string") {
        out.push({ kind: "call", ts, id: b.id, name: b.name.slice(0, 80), key: sha(`${b.name}\0${stable(b.input)}`) });
      }
      continue;
    }
    const results = Array.isArray(content) ? content.filter((b) => b?.type === "tool_result") : [];
    if (results.length) {
      for (const b of results) {
        const t = text(b.content);
        out.push({ kind: "result", ts, id: b.tool_use_id, error: b.is_error === true, declined: b.is_error === true && DECLINED.test(t.slice(0, 300)), sig: sha(t) });
      }
    } else if (!d.isMeta && !d.isCompactSummary) {
      out.push({ kind: "prompt", ts });
    }
  }
  return out;
}

/** The newest run of the same call (by key) at the end of the calls since the last human message, with its results. */
function repeatSignal(events) {
  const since = events.map((e) => e.kind).lastIndexOf("prompt");
  const evs = events.slice(since + 1);
  const resultOf = new Map(evs.filter((e) => e.kind === "result").map((e) => [e.id, e]));
  const calls = evs.filter((e) => e.kind === "call" && !POLLING_TOOLS.has(e.name));
  const withAll = evs.filter((e) => e.kind === "call"); // polling calls still break up a "run"
  if (!calls.length) return null;
  const last = withAll.at(-1);
  if (!last || POLLING_TOOLS.has(last.name)) return null;

  const judge = (matching, n, how) => {
    if (matching.length < n) return null;
    const results = matching.map((c) => resultOf.get(c.id)).filter(Boolean);
    const distinct = new Set(results.map((r) => r.sig)).size;
    const failing = results.filter((r) => r.error && !r.declined).length;
    // identical answers, or mostly failing: the agent isn't getting anywhere
    if (distinct > REPEAT_MAX_DISTINCT_RESULTS && failing < matching.length / 2) return null;
    return { kind: "repeat", tool: last.name, count: matching.length, how, since: matching[0].ts, failing, id: `repeat:${last.key}:${matching[0].ts}` };
  };

  let run = 0;
  for (let i = withAll.length - 1; i >= 0 && withAll[i].key === last.key; i--) run++;
  const inRow = judge(withAll.slice(-run), REPEAT_IN_A_ROW, "in a row");
  if (inRow) return inRow;
  const recent = withAll.slice(-REPEAT_WINDOW).filter((c) => c.key === last.key);
  return judge(recent, REPEAT_IN_WINDOW, `in the last ${Math.min(REPEAT_WINDOW, withAll.length)} calls`);
}

/** Consecutive failed tool results at the end (a declined tool use or a human message ends the streak). */
function errorSignal(events) {
  let n = 0, first = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === "prompt") break;
    if (e.kind !== "result") continue;
    if (!e.error || e.declined) break;
    n++; first = e.ts;
  }
  return n >= ERROR_STREAK ? { kind: "errors", count: n, since: first, id: `errors:${first}` } : null;
}

const MIN = 60_000;
/** Spend per active 10-minute window ($/min), for windows that ended before `until`. Calls: [{ ts, usd }]. */
export function windowRates(calls, until = Infinity) {
  const buckets = new Map();
  for (const c of calls) {
    const b = Math.floor(c.ts / BURN_WINDOW_MS);
    if ((b + 1) * BURN_WINDOW_MS > until) continue;
    const e = buckets.get(b) ?? { usd: 0, n: 0 };
    e.usd += c.usd; e.n++;
    buckets.set(b, e);
  }
  return [...buckets.values()].filter((e) => e.n >= BURN_MIN_CALLS).map((e) => e.usd / (BURN_WINDOW_MS / MIN));
}

const percentile = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

function burnSignal(calls, history, now) {
  const inLast = (ms) => calls.filter((c) => c.ts > now - ms && c.ts <= now);
  const w = inLast(BURN_WINDOW_MS), r = inLast(BURN_RECENT_MS);
  if (w.length < BURN_MIN_CALLS) return null;
  const perMin = w.reduce((a, c) => a + c.usd, 0) / (BURN_WINDOW_MS / MIN);
  const recent = r.reduce((a, c) => a + c.usd, 0) / (BURN_RECENT_MS / MIN);
  const known = history.length >= BURN_MIN_HISTORY_WINDOWS;
  const usual = known ? percentile(history, 0.9) : null;
  const bar = known ? Math.max(BURN_FLOOR_USD_PER_MIN, BURN_MULTIPLE * usual) : BURN_FLOOR_NO_HISTORY_USD_PER_MIN;
  if (perMin < bar || recent < bar) return null;
  return { kind: "burn", perMin, usual, multiple: usual ? perMin / usual : null, minutes: BURN_WINDOW_MS / MIN, id: `burn:${Math.floor(now / (30 * MIN))}` };
}

/**
 * The verdict. `events` from parseToolEvents; `calls` [{ ts, usd }] for this session (all agents);
 * `history` from windowRates over the person's other recent sessions (and this session's earlier windows).
 * Returns { active, signal, title, body, id } where `signal` is the most telling one that fired, or { active: false }.
 */
export function detectRunaway({ events = [], calls = [], history = [], now = Date.now() } = {}) {
  const lastTs = Math.max(events.at(-1)?.ts ?? 0, calls.at(-1)?.ts ?? 0);
  if (!lastTs || now - lastTs > LIVE_MS) return { active: false };
  // events that happen after `now` (clock skew, tests) don't count
  const ev = events.filter((e) => e.ts <= now);
  const sig = repeatSignal(ev) ?? errorSignal(ev) ?? burnSignal(calls, history, now);
  if (!sig) return { active: false };
  const usd = (x) => `$${x >= 10 ? x.toFixed(0) : x.toFixed(2)}`;
  const mins = (since) => Math.max(1, Math.round((now - since) / MIN));
  let title, body;
  if (sig.kind === "repeat") {
    title = "Looks stuck in a loop";
    body = `${sig.tool} called ${sig.count} times ${sig.how} with the same input${sig.failing ? `, ${sig.failing} failed` : " and the same result"}.`;
  } else if (sig.kind === "errors") {
    title = "Tool calls keep failing";
    body = `${sig.count} tool errors in a row over the last ${mins(sig.since)} min, with no success in between.`;
  } else {
    title = "Spending unusually fast";
    body = `${usd(sig.perMin)}/min over the last ${sig.minutes} min${sig.usual ? `, ${sig.multiple.toFixed(1)}x your usual busy rate (${usd(sig.usual)}/min)` : ""}.`;
  }
  return { active: true, signal: sig, title, body, id: sig.id };
}

// ---- file helpers for the popup (cached per file, re-read only when it changes) ----
const fileCache = new Map();
/** { events, calls... } source: tool events of a transcript file, cached by mtime and size. */
export function toolEventsFile(file, st) {
  const hit = fileCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.events;
  const events = parseToolEvents(readFileSync(file, "utf8"));
  fileCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, events });
  if (fileCache.size > 40) fileCache.delete(fileCache.keys().next().value);
  return events;
}

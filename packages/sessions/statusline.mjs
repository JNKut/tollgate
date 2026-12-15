#!/usr/bin/env node
/**
 * Tollgate live status line for Claude Code.
 *
 * Claude Code runs this after each update and pipes JSON about the session on stdin
 * (including `transcript_path`). We read that session's log, work out where its tokens
 * are going, and print one line. Plain Node, no dependencies, ~50 ms on a 7 MB log.
 *
 * Example:  Opus 5.5 · ctx 312k · session $16.40 · prompt $0.42 · next turn ≥$0.06 · cache till 14:32
 *           ⚠ ctx 312k: /compact or start fresh (each turn re-reads it)
 *
 * Install (in ~/.claude/settings.json):
 *   "statusLine": { "type": "command", "command": "node /path/to/tollgate/packages/sessions/statusline.mjs" }
 *
 * On Pro/Max it also shows the 5-hour and weekly plan limits Claude Code passes in
 * (`rate_limits`), warns when you'll run out at this pace, and saves a snapshot to
 * ~/.tollgate/limits.jsonl (once a minute at most) so the popup can show them too.
 *
 * On Claude Code >= 2.1.251 it also saves the `prompt_cache` object per session
 * (~/.tollgate/cache/<session>.json) so the popup can show exact cache expiry, cost and miss causes.
 *
 * Tune with env vars: TOLLGATE_CTX_WARN (default 200000 tokens), TOLLGATE_HOME.
 * Test without Claude Code:
 *   echo '{"transcript_path":"/path/to/session.jsonl"}' | node statusline.mjs
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultDataDir, fromStatusInput, project, readSnapshots, recordSnapshot, WARN_AT } from "./limits.mjs";
import { sessionCheck } from "./anomaly.mjs";
import { recordPromptCache } from "./cacheinfo.mjs";
import { saveCurrent } from "./hint.mjs";
import { readIndex, switchCost, TARGETS } from "./modelfit.mjs";
import { advice, fmtK as k, fmtUsd as money, liveStatus, normalizeModel, parseTranscript } from "./src/core.mjs";

const CTX_WARN = Number(process.env.TOLLGATE_CTX_WARN ?? 200_000);
const color = !process.env.NO_COLOR;
const dim = (s) => (color ? `\x1b[2m${s}\x1b[22m` : s);
const yellow = (s) => (color ? `\x1b[33m${s}\x1b[39m` : s);
const red = (s) => (color ? `\x1b[31m${s}\x1b[39m` : s);

const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const prettyModel = (id) => String(id).replace(/^claude-/, "").replace(/-\d{8}$/, "")
  .replace(/^(\w+)-(\d+)-(\d+)$/, (_, n, a, b) => `${n[0].toUpperCase()}${n.slice(1)} ${a}.${b}`)
  .replace(/^(\w+)-(\d+)$/, (_, n, a) => `${n[0].toUpperCase()}${n.slice(1)} ${a}`);

function findTranscript(input) {
  if (input.transcript_path && existsSync(input.transcript_path)) return input.transcript_path;
  if (!input.session_id) return null;
  const root = join(homedir(), ".claude", "projects");
  for (const dir of existsSync(root) ? readdirSync(root) : []) {
    const p = join(root, dir, `${input.session_id}.jsonl`);
    if (existsSync(p)) return p;
  }
  return null;
}

const weekday = (ms) => new Date(ms).toLocaleDateString([], { weekday: "short" });
const shade = (pct, text) => (pct >= 90 ? red(text) : pct >= WARN_AT ? yellow(text) : text);

/**
 * The plan-limit part of the line and, when it's urgent, a warning line. Saves the
 * snapshot as a side effect; any file trouble is ignored (the line must still print).
 */
function limitsParts(rateLimits, now, dataDir) {
  const snap = fromStatusInput(rateLimits, now);
  if (!snap) return { part: null, warn: null, kind: null };
  let snaps = [snap];
  try { recordSnapshot(dataDir, snap, now); snaps = [...readSnapshots(dataDir, { tailBytes: 32 * 1024 }).filter((x) => x.t < now), snap]; } catch { /* read-only home etc. */ }
  const bits = [];
  const f = snap.fiveHour, w = snap.sevenDay;
  if (f) bits.push(shade(f.pct, `5h ${Math.round(f.pct)}%`) + (f.resetsAt ? dim(` → ${clock(f.resetsAt)}`) : ""));
  if (w) bits.push(shade(w.pct, `wk ${Math.round(w.pct)}%`) + (w.resetsAt && w.pct >= WARN_AT ? dim(` → ${weekday(w.resetsAt)}`) : ""));
  let warn = null, kind = null;
  const fEta = f && project(snaps, "fiveHour", now);
  const wEta = w && project(snaps, "sevenDay", now);
  if (f && f.pct >= 100) warn = red(`⚠ 5-hour limit reached: resets ${clock(f.resetsAt)}`);
  else if (w && w.pct >= 100) warn = red(`⚠ weekly limit reached: resets ${weekday(w.resetsAt)} ${clock(w.resetsAt)}`);
  else {
    kind = "close";
    if (fEta) warn = yellow(`⚠ at this pace you'll hit the 5-hour limit ~${clock(fEta)} (resets ${clock(f.resetsAt)})`);
    else if (wEta) warn = yellow(`⚠ at this pace you'll hit the weekly limit ${weekday(wEta)} ~${clock(wEta)} (resets ${weekday(w.resetsAt)})`);
    else if (f && f.pct >= 90) warn = yellow(`⚠ 5-hour limit ${Math.round(f.pct)}% used: resets ${clock(f.resetsAt)}`);
    else if (w && w.pct >= 90) warn = yellow(`⚠ weekly limit ${Math.round(w.pct)}% used: resets ${weekday(w.resetsAt)}`);
    else kind = null;
  }
  return { part: bits.join(dim(" · ")), warn, kind };
}

/**
 * When a plan limit is close and you're on Opus or Fable: point at Sonnet. Mid-session that
 * means a full cache re-write on the new model, so with a big warm context it says to start
 * the next task fresh instead.
 */
function cheaperModelTip(model, live, ttl) {
  if (!/^claude-(opus|fable)/.test(normalizeModel(model))) return "";
  const cost = live ? switchCost({ from: model, to: TARGETS.sonnet, context: live.context, warm: live.cacheWarm, ttl }) : 0;
  return cost < 0.05 ? " · small tasks: /model sonnet" : " · next task: /clear, then /model sonnet";
}

export function render(input, now = Date.now(), { dataDir = defaultDataDir() } = {}) {
  const path = findTranscript(input);
  const name = input.model?.display_name ?? (input.model?.id ? prettyModel(input.model.id) : "Claude");
  try { saveCurrent(dataDir, input.session_id, input.model?.id, now); } catch { /* read-only home */ }
  recordPromptCache(dataDir, input.session_id, input.prompt_cache, now); // exact cache facts for the popup; no-op on older Claude Code
  const lim = limitsParts(input.rate_limits, now, dataDir);
  const tail = lim.part ? dim(" · ") + lim.part : "";
  const early = (live, ttl) => (lim.warn ? `\n${lim.warn}${lim.kind === "close" && input.model?.id ? yellow(cheaperModelTip(input.model.id, live, ttl)) : ""}` : "");
  if (!path) return dim(`${name} · tollgate: no session log yet`) + tail + early(null);
  const parsed = parseTranscript(readFileSync(path, "utf8"));
  const s = liveStatus(parsed, now);
  if (s.empty) return dim(`${name} · no turns yet`) + tail + early(null);
  const ttl = parsed.calls.filter((c) => !c.sidechain).at(-1)?.ttl ?? 300_000;

  const parts = [
    input.model?.display_name ?? prettyModel(s.model),
    s.context > CTX_WARN ? yellow(`ctx ${k(s.context)}`) : `ctx ${k(s.context)}`,
    `session ${money(s.sessionUsd)}`,
    `prompt ${money(s.promptUsd)}`,
  ];
  if (s.compacted) parts.push(`compacted ${k(s.compacted.pre)}→${k(s.compacted.post)}: next turn ≈${money(s.nextColdUsd)}`);
  else if (s.cacheWarm) parts.push(`next turn ≥${money(s.nextWarmUsd)}`, dim(`cache till ${clock(s.cacheExpiresAt)}`));
  else parts.push(red(`cache expired: next turn ≈${money(s.nextColdUsd)}`));
  if (lim.part) parts.push(lim.part);
  const lines = [parts.join(dim(" · "))];

  // at most one advice line, most urgent first: running out of plan beats the session advice
  const a = advice(s, CTX_WARN);
  let chk = { shift: null, misses: { count: 0, usd: 0 } };
  try { chk = sessionCheck(parsed, readIndex(dataDir)?.baseline); } catch { /* no index yet */ }
  const soFar = (a?.kind === "cold" || a?.kind === "rebuilt") && chk.misses.count >= 2 ? ` · ${chk.misses.count} rebuilds this session: +${money(chk.misses.usd)}` : "";
  if (lim.warn) lines.push(lim.warn + (lim.kind === "close" ? yellow(cheaperModelTip(input.model?.id ?? s.model, s, ttl)) : ""));
  else if (a) lines.push(yellow(`⚠ ${a.text}${soFar}`));
  else if (chk.shift) lines.push(yellow(`⚠ ${chk.shift.text}`));
  return lines.join("\n");
}

/** Read Claude Code's status JSON from stdin and print the status line. */
export function runStatusline() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => (raw += d));
  process.stdin.on("end", () => {
    try {
      process.stdout.write(render(raw.trim() ? JSON.parse(raw) : {}) + "\n");
    } catch (e) {
      // a status line must never break Claude Code: print something short and exit cleanly
      process.stdout.write(dim(`tollgate: ${e instanceof Error ? e.message.slice(0, 60) : "error"}`) + "\n");
    }
  });
}

const isMain = typeof __TOLLGATE_BUNDLE__ === "undefined" && process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) runStatusline();

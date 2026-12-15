#!/usr/bin/env node
/**
 * Tollgate's model hint: a Claude Code UserPromptSubmit hook. Claude Code runs it with the
 * prompt on stdin just before sending it. If the prompt looks like one a cheaper model would
 * handle (judged from your own past prompts, see modelfit.mjs) and switching pays off, it says so:
 *
 *   tip mode:        the prompt goes through, and a one-line tip is shown
 *   ask-first mode:  the prompt is held back once and put back in the box; Enter sends it unchanged
 *
 * A hook can't change the model; you switch with /model. It never sends anything anywhere,
 * and on any error it prints nothing, so the prompt goes through untouched.
 *
 * Install: node tollgate.mjs hint tip   (or: hint ask, hint off)
 * Test:    echo '{"prompt":"rename foo to bar","session_id":"x"}' | node hint.mjs
 *
 * Also the switch guard (guardOutput): a PreModelSwitch hook that puts the cost of a /model
 * switch, and when it pays off, into Claude Code's "Switch model?" question.
 * Install: node tollgate.mjs guard on   Test: node hint.mjs guard < input.json
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultDataDir } from "./limits.mjs";
import { decide, guardOn, hintMode, logHint, logSwitch, promptOutcomes, readIndex, STALE_MS, switchAdvice } from "./modelfit.mjs";
import { liveStatus, normalizeModel, parseTranscript } from "./src/core.mjs";

export const CURRENT_FILE = "current.json";
const PENDING_FILE = "hint-pending.json";
const RESEND_MS = 2 * 60_000;

/** The model each session is on, as the status line last saw it: { [session_id]: { model, at } }. */
export function readCurrent(dataDir) {
  try { return JSON.parse(readFileSync(join(dataDir, CURRENT_FILE), "utf8")) ?? {}; } catch { return {}; }
}

/** Called by the status line. Writes only when the model changed; keeps the 30 latest sessions. */
export function saveCurrent(dataDir, sessionId, model, now = Date.now()) {
  if (!sessionId || !model) return false;
  const cur = readCurrent(dataDir);
  if (cur[sessionId]?.model === model) return false;
  cur[sessionId] = { model, at: now };
  const keep = Object.entries(cur).sort((a, b) => b[1].at - a[1].at).slice(0, 30);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dataDir, CURRENT_FILE), JSON.stringify(Object.fromEntries(keep)), { mode: 0o600 });
  return true;
}

const hash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 32);

/**
 * The hook's JSON output for one prompt, or null to say nothing. `relearn` is called when the
 * index is missing or stale (it should start a background `learn`, never block).
 */
export function hintOutput(input, { dataDir = defaultDataDir(), now = Date.now(), relearn = null } = {}) {
  if (!input || typeof input.prompt !== "string") return null;
  if (input.source && input.source !== "user") return null;
  const prompt = input.prompt.trim();
  if (!prompt || prompt.startsWith("/") || prompt.startsWith("!") || prompt.startsWith("#")) return null;
  const mode = hintMode(dataDir);
  if (mode === "off") return null;

  const index = readIndex(dataDir);
  if (relearn && (!index || now - index.builtAt > STALE_MS)) { try { relearn(); } catch { /* next time */ } }

  // the session's model and cache, from its log; the status line knows about a /model switch sooner
  let live = null, ttl = 300_000, gap = null, prevSmall = null;
  if (input.transcript_path && existsSync(input.transcript_path)) {
    const parsed = parseTranscript(readFileSync(input.transcript_path, "utf8"));
    const s = liveStatus(parsed, now);
    if (!s.empty) { live = s; ttl = parsed.calls.filter((c) => !c.sidechain).at(-1)?.ttl ?? ttl; }
    // how the session has been going: time since the last prompt, and whether it was a small one
    const last = parsed.prompts.filter((p) => p.ts < now - 1000).at(-1);
    if (last) gap = now - last.ts;
    const prev = promptOutcomes(parsed).at(-1);
    if (prev) prevSmall = prev.small;
  }
  const seen = readCurrent(dataDir)[input.session_id];
  let model = live?.model ?? seen?.model;
  let warm = !!live?.cacheWarm;
  if (seen?.model && live && normalizeModel(seen.model) !== normalizeModel(live.model) && seen.at > live.cacheExpiresAt - ttl) {
    model = seen.model; // switched since the last turn: this model has no cache for it yet
    warm = false;
  }
  if (!model) return null;

  const d = decide({ prompt, model, context: live?.context ?? 0, warm, ttl, index, gap, prevSmall });
  if (!d) return null;

  if (mode === "ask") {
    const key = hash(`${input.session_id}\n${prompt}`);
    const pendingPath = join(dataDir, PENDING_FILE);
    let pending = null;
    try { pending = JSON.parse(readFileSync(pendingPath, "utf8")); } catch { /* none */ }
    if (pending?.key === key && now - pending.t < RESEND_MS) {
      writeFileSync(pendingPath, "{}", { mode: 0o600 });
      return null; // sent again: keep the model
    }
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    writeFileSync(pendingPath, JSON.stringify({ key, t: now }), { mode: 0o600 });
    logHint(dataDir, { t: now, session: input.session_id ?? null, to: d.to, p: Math.round(d.p * 100) / 100, key: d.features.key, mode });
    return {
      decision: "block",
      reason: `Tollgate held this prompt: ${d.text} It's back in the box: press Enter to send it on the current model.`,
    };
  }
  logHint(dataDir, { t: now, session: input.session_id ?? null, to: d.to, p: Math.round(d.p * 100) / 100, key: d.features.key, mode });
  return { systemMessage: `Tollgate: ${d.text}` };
}

/**
 * The switch guard: Claude Code's PreModelSwitch hook. Its input already carries the context
 * size, whether the cache is warm and its TTL. Returns the hook's JSON, or null to leave Claude
 * Code's own "Switch model?" confirm as it is. Only for /model and the picker: a session that
 * can't show a question (IDE, SDK) would refuse the switch instead, so those are left alone.
 */
export function guardOutput(input, { dataDir = defaultDataDir(), now = Date.now() } = {}) {
  if (!input || input.hook_event_name !== "PreModelSwitch") return null;
  if (input.source !== "command" && input.source !== "picker") return null;
  if (!guardOn(dataDir)) return null;
  const a = switchAdvice({
    from: input.from_model,
    to: input.to_model,
    context: Number(input.context_tokens) || 0,
    warm: input.prompt_cache_warm === true,
    ttl: input.cache_ttl === "1h" ? 3600_000 : 300_000,
    estimate: typeof input.estimated_cache_write_usd === "number" ? input.estimated_cache_write_usd : null,
  });
  if (!a) return null;
  logSwitch(dataDir, { t: now, session: input.session_id ?? null, from: input.from_model, to: input.to_model, context: Number(input.context_tokens) || 0, cost: a.cost, decision: a.decision });
  return {
    hookSpecificOutput: { hookEventName: "PreModelSwitch", permissionDecision: a.decision, ...(a.decision === "ask" && { permissionDecisionReason: `Tollgate: ${a.text}` }) },
    ...(a.decision === "allow" && { systemMessage: `Tollgate: ${a.text}` }),
  };
}

/** Start `learn` in the background unless one started in the last 10 minutes. */
export function spawnLearn(dataDir, args) {
  const lock = join(dataDir, "modelfit.learning");
  try { if (Date.now() - statSync(lock).mtimeMs < 10 * 60_000) return; } catch { /* no lock */ }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(lock, String(Date.now()), { mode: 0o600 });
  spawn(process.execPath, args, { detached: true, stdio: "ignore" }).unref();
}

/** Read hook JSON from stdin, print `answer(input)` if any. Always exits cleanly. */
function runHook(answer) {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => (raw += d));
  process.stdin.on("end", () => {
    try {
      const out = answer(JSON.parse(raw || "{}"));
      if (out) process.stdout.write(JSON.stringify(out) + "\n");
    } catch {
      // say nothing: Claude Code goes on as if Tollgate weren't here
    }
    process.exitCode = 0;
  });
}

export function runHint({ dataDir = defaultDataDir(), learnArgs } = {}) {
  runHook((input) => hintOutput(input, { dataDir, relearn: learnArgs ? () => spawnLearn(dataDir, learnArgs) : null }));
}

export function runGuard({ dataDir = defaultDataDir() } = {}) {
  runHook((input) => guardOutput(input, { dataDir }));
}

const isMain = typeof __TOLLGATE_BUNDLE__ === "undefined" && process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const self = fileURLToPath(import.meta.url);
  if (process.argv[2] === "learn") {
    const { learn } = await import("./modelfit.mjs");
    learn({ dataDir: defaultDataDir() });
  } else if (process.argv[2] === "guard") runGuard();
  else runHint({ learnArgs: [self, "learn"] });
}

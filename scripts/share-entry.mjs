/**
 * Entry point of the single-file Tollgate (dist/tollgate.mjs, built by `npm run bundle`).
 * Needs only Node 20+: no npm install, no repo. Personal data lives in ~/.tollgate
 * (or $TOLLGATE_HOME): canary results, and optionally a .env with ANTHROPIC_API_KEY.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openWindow, startPopup, tokenFile, VERSION } from "../packages/sessions/popup.mjs";
import * as setupLib from "../packages/sessions/setup.mjs";
import { runStatusline } from "../packages/sessions/statusline.mjs";
import { diagnostics, feedbackUrl } from "../packages/sessions/feedback.mjs";
import { runGuard, runHint } from "../packages/sessions/hint.mjs";
import { collectOutcomes, fitSummary, guardOn, hintMode, LAMBDA, learn, switchSummary, writeConfig } from "../packages/sessions/modelfit.mjs";
import { baselineLogLoss, compare, evaluate, PREDICTORS } from "../packages/sessions/fitmodel.mjs";

const HOME = process.env.TOLLGATE_HOME ?? join(homedir(), ".tollgate");
const SELF = fileURLToPath(import.meta.url);
// popup is the default, also when only its flags are given (`node tollgate.mjs --no-open`)
const argv = process.argv.slice(2);
const [cmd = "popup", ...rest] = argv[0]?.startsWith("--") && !["--help"].includes(argv[0]) ? ["popup", ...argv] : argv;

process.env.TOLLGATE_RUNS ??= join(HOME, "runs.jsonl");
process.env.TOLLGATE_CANARY_CMD ??= `node "${SELF}" canary`;

// ~/.tollgate/.env: KEY=VALUE lines, only the names Tollgate uses; never overrides the real environment
const ENV_ALLOWED = new Set(["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]);
const envFile = join(HOME, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && ENV_ALLOWED.has(m[1]) && !line.trim().startsWith("#") && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

// what the popup needs to set up checks and start-at-login for this copy
const setup = { node: setupLib.stableNode(), script: SELF, envFile, dataDir: HOME };
const PORT = 7457;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (path) => fetch(BASE + path, { signal: AbortSignal.timeout(1500) }).then((r) => (r.ok ? r.text() : null)).catch(() => null);
// the running server's per-run token is in ~/.tollgate/popup-<port>.token (0600); an older server has none and doesn't need it
const post = (path) => {
  let token = "";
  try { token = readFileSync(join(HOME, tokenFile(PORT)), "utf8").trim(); } catch { /* older server, or not running */ }
  return fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json", "x-tollgate": "1", "x-tollgate-token": token, origin: BASE }, body: "{}", signal: AbortSignal.timeout(1500) }).catch(() => null);
};
const kickstart = () => spawnSync("launchctl", ["kickstart", `gui/${process.getuid()}/${setupLib.LOGIN_LABEL}`], { stdio: "ignore" }).status === 0;

/**
 * What double-clicking the Mac app does: make sure Tollgate starts at login, make sure the
 * server running now is this version (an update replaces an older one), then open the window.
 * With { login: false } (`open`, what the Claude Code plugin runs) it adds no login item, and it
 * replaces a running server only when that one is older, so a newer download keeps running.
 */
async function runApp({ login = true } = {}) {
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  if (login) setupLib.installLogin(setup); // on macOS this also starts the server the first time
  let running = await get("/api/ping") === "tollgate-popup";
  const theirs = running ? await get("/api/version") : null;
  if (running && theirs !== VERSION && (login || isOlder(theirs, VERSION))) {
    await post("/api/quit");
    for (let i = 0; i < 20 && running; i++) { await sleep(250); running = await get("/api/ping") === "tollgate-popup"; }
  }
  if (!running && !(login && process.platform === "darwin" && kickstart())) {
    spawn(process.execPath, [SELF, "popup", "--no-open"], { detached: true, stdio: "ignore" }).unref();
  }
  for (let i = 0; i < 40; i++) {
    if (await get("/api/ping") === "tollgate-popup") { openWindow(BASE); return; }
    await sleep(250);
  }
  console.error(`Tollgate didn't start. See ${join(HOME, "popup.log")}.`);
  process.exit(1);
}

/** Versions are build times (ISO strings); "dev" and unknown ones are never replaced by `open`. */
function isOlder(theirs, ours) {
  const a = Date.parse(theirs ?? ""), b = Date.parse(ours);
  return Number.isFinite(a) && Number.isFinite(b) && a < b;
}

const has = (name) => rest.includes(`--${name}`);
const withDefaults = (args, defaults) => {
  const out = [...args];
  for (const [k, v] of Object.entries(defaults)) if (!has(k)) out.push(`--${k}`, v);
  return out;
};

const HELP = `Tollgate: see what your Claude Code and Cowork sessions cost, and whether your model's behavior changed.

  node tollgate.mjs                 open the popup window (same as: popup)
  node tollgate.mjs statusline      status line for Claude Code, with Pro/Max plan limits (see below)
  node tollgate.mjs canary          run the canary tests once (needs an Anthropic API key)
  node tollgate.mjs analyze         print the drift report for your canary runs
  node tollgate.mjs app             start at login, then open the window (what the Mac app runs)
  node tollgate.mjs open            start in the background if needed and open the window (no login item)
  node tollgate.mjs stop            stop the background server (start-at-login, if on, starts it again next login)
  node tollgate.mjs uninstall       stop it, and remove its login item, scheduled checks, model hint and switch guard
  node tollgate.mjs feedback        open a GitHub issue to report a problem or suggest something
  node tollgate.mjs hint tip        before a prompt is sent, say when a cheaper model would do (see below)
  node tollgate.mjs hint ask        the same, but hold the prompt back once so you can switch first
  node tollgate.mjs hint off        turn the model hint off
  node tollgate.mjs guard on        when you /model mid-session, say what the switch costs and when it pays off
  node tollgate.mjs guard off       turn the switch guard off
  node tollgate.mjs fit             what your last week of prompts says about which model to use
  node tollgate.mjs fit check       how often the hint would have been right on your past prompts

Popup options: --port 7457, --no-open (server only; open the printed URL yourself)
Canary options: --model claude-haiku-5-5 (default; cheapest), --budget 0.25 (hard cap per run, USD)

Status line: add this to ~/.claude/settings.json
  "statusLine": { "type": "command", "command": "node ${SELF} statusline" }

Model hint: adds a prompt hook to ~/.claude/settings.json (a backup is saved next to it).
It learns from your own Claude Code logs on this machine; only a verb from a fixed list,
a size and yes/no flags are saved, never your prompts. It can't switch models for you: type /model.

Switch guard: adds a model-switch hook to the same file. Switching models mid-session makes the
new model re-cache the whole conversation; the guard puts that cost, and after how many turns it
pays off, into Claude Code's "Switch model?" question. Cheap switches go straight through.

API key for canaries: put ANTHROPIC_API_KEY=sk-ant-... in ${envFile}
Your data: ${HOME}. Everything stays on this machine.`;

switch (cmd) {
  case "popup":
    startPopup(rest, { setup });
    break;
  case "app":
    await runApp();
    break;
  case "open":
    await runApp({ login: false });
    break;
  case "stop": {
    const running = await get("/api/ping") === "tollgate-popup";
    if (running) await post("/api/quit");
    console.log(running ? "Stopped the Tollgate dashboard." : "The Tollgate dashboard wasn't running.");
    break;
  }
  case "uninstall":
    setupLib.removeChecks();
    setupLib.removeLogin();
    try { setupLib.removeHint(); setupLib.removeGuard(); } catch { /* unreadable settings: nothing of ours we can remove */ }
    await post("/api/quit");
    console.log(`Removed Tollgate's login item, scheduled checks, model hint and switch guard, and stopped it.\nYour data is still in ${HOME}; delete that folder and ${SELF} to remove everything.`);
    break;
  case "statusline":
    runStatusline();
    break;
  case "feedback": {
    const facts = diagnostics({ version: VERSION, dataDir: HOME, envFile });
    const url = feedbackUrl(facts);
    console.log(`Opening a GitHub issue with these filled in (delete anything you'd rather not share):\n${facts.map(([k, v]) => `  ${k}: ${v}`).join("\n")}\n\nNothing is sent unless you press Submit on GitHub. If no browser opens, use:\n${url}`);
    if (process.platform === "darwin") spawnSync("open", [url]);
    else if (process.platform === "win32") spawnSync("cmd", ["/c", "start", "", url.replace(/&/g, "^&")]);
    else spawnSync("xdg-open", [url], { stdio: "ignore" });
    break;
  }
  case "hint": {
    const mode = rest[0];
    if (!mode && !process.stdin.isTTY) { runHint({ dataDir: HOME, learnArgs: [SELF, "learn"] }); break; } // what Claude Code runs
    if (mode === "tip" || mode === "on" || mode === "ask") {
      const command = `"${setup.node}" "${SELF}" hint`;
      try { setupLib.installHint({ command }); } catch (e) {
        console.error(`Couldn't update ${setupLib.claudeSettingsPath()}: ${e instanceof Error ? e.message : e}\nFix that file (it must be valid JSON) and try again.`);
        process.exit(1);
      }
      writeConfig(HOME, { hint: mode === "ask" ? "ask" : "tip" });
      const idx = learn({ dataDir: HOME });
      const n = Object.values(idx.verbs).reduce((a, v) => a + v.n, 0);
      console.log(`Model hint is on (${mode === "ask" ? "ask first: a prompt that a cheaper model could handle is held back once and put back in the box; press Enter to send it unchanged" : "tip: a one-line tip appears when a cheaper model would do"}).
Learned from ${n} of your prompts in the last 30 days. Takes effect in new Claude Code sessions.
Works best with Tollgate's status line on (it tells the hint which model you're on).
Turn off: node ${SELF} hint off`);
      break;
    }
    if (mode === "off") {
      try { setupLib.removeHint(); } catch { /* broken settings: nothing of ours to remove */ }
      writeConfig(HOME, { hint: "off" });
      console.log("Model hint is off.");
      break;
    }
    console.log(`Model hint: ${{ off: "off", tip: "on (tip)", ask: "on (ask first)" }[hintMode(HOME)]}${setupLib.hintInstalled() ? "" : " (hook not installed)"}\nnode ${SELF} hint tip|ask|off`);
    break;
  }
  case "guard": {
    const mode = rest[0];
    if (!mode && !process.stdin.isTTY) { runGuard({ dataDir: HOME }); break; } // what Claude Code runs
    if (mode === "on") {
      try { setupLib.installGuard({ command: `"${setup.node}" "${SELF}" guard` }); } catch (e) {
        console.error(`Couldn't update ${setupLib.claudeSettingsPath()}: ${e instanceof Error ? e.message : e}\nFix that file (it must be valid JSON) and try again.`);
        process.exit(1);
      }
      writeConfig(HOME, { guard: "on" });
      console.log(`Switch guard is on. When you /model mid-session, Claude Code's "Switch model?" question will say what
switching costs and after how many turns it pays off; a switch that costs next to nothing goes straight through.
Takes effect in new Claude Code sessions. Turn off: node ${SELF} guard off`);
      break;
    }
    if (mode === "off") {
      try { setupLib.removeGuard(); } catch { /* broken settings: nothing of ours to remove */ }
      writeConfig(HOME, { guard: "off" });
      console.log("Switch guard is off.");
      break;
    }
    const w = switchSummary(HOME);
    console.log(`Switch guard: ${guardOn(HOME) ? "on" : "off"}${guardOn(HOME) && !setupLib.guardInstalled() ? " (hook not installed)" : ""}`
      + (w.asked || w.allowed ? `\nLast 7 days: asked about ${w.asked} switch${w.asked === 1 ? "" : "es"} (~$${w.askedUsd.toFixed(2)} at API prices), let ${w.allowed} cheap one${w.allowed === 1 ? "" : "s"} through.` : "")
      + `\nnode ${SELF} guard on|off`);
    break;
  }
  case "learn":
    learn({ dataDir: HOME });
    break;
  case "fit": {
    if (rest[0] === "check") {
      // replay past prompts oldest first; each is predicted only from the ones before it
      const outs = collectOutcomes({ since: Date.now() - 90 * 86_400_000 });
      const res = evaluate(outs, { predictors: { guess: PREDICTORS.rules(), counts: PREDICTORS.table(), model: PREDICTORS.logistic({ lambda: LAMBDA }) } });
      const m = res.model, pct = (x) => `${Math.round(x * 100)}%`;
      if (!m || m.n < 20) { console.log(`Only ${m?.n ?? 0} past prompts on Opus or Fable: too few to check yet.`); break; }
      console.log(`Checked on ${m.n} past Opus/Fable prompts, each judged only from the ones before it. ${pct(m.base)} were quick.`);
      for (const [k, name] of [["guess", "Built-in guess"], ["counts", "Counts (v0.4)"], ["model", "Learned model (now)"]]) {
        const r = res[k];
        console.log(`  ${name.padEnd(20)} ${r.flagged ? `would have hinted ${r.flagged}×, right ${r.right} (${pct(r.precision)})` : "would not have hinted"} · log loss ${r.logLoss.toFixed(3)}`);
      }
      const c = compare(res.model, res.counts);
      console.log(`Log loss: lower is better; always guessing ${pct(m.base)} scores ${baselineLogLoss(m.base).toFixed(3)}.`);
      console.log(`The learned model beat the counts in ${pct(c.wins)} of resamples.${m.flagged ? "" : " It stays quiet until your history makes a prompt very likely quick (75%+)."}`);
      break;
    }
    const f = fitSummary(learn({ dataDir: HOME }), hintMode(HOME));
    if (!f.built) break;
    const usd = (x) => `$${x.toFixed(2)}`;
    console.log(`Last 7 days: ${f.prompts} prompts, ${f.bigPrompts} on Opus or Fable.`);
    if (f.bigPrompts) console.log(`${f.smallBig} of those were quick (≤3 calls, short answer, no subagents): ${usd(f.smallBigUsd)} at API prices; about ${usd(f.onSonnetUsd)} on Sonnet.`);
    if (f.hints.scored) console.log(`Hints: right ${f.hints.right} of the last ${f.hints.scored}.${f.quiet ? " That's too often wrong, so hints are paused until they improve." : ""}`);
    console.log(`Model hint: ${{ off: "off (turn on: hint tip)", tip: "on (tip)", ask: "on (ask first)" }[f.mode]}`);
    break;
  }
  case "canary":
  case "analyze": {
    mkdirSync(HOME, { recursive: true, mode: 0o700 });
    const mock = rest.includes("mock");
    const args = cmd === "canary"
      ? withDefaults(rest, mock ? { data: process.env.TOLLGATE_RUNS } : { provider: "anthropic", model: "claude-haiku-5-5", budget: "0.25", data: process.env.TOLLGATE_RUNS })
      : withDefaults(rest, { data: process.env.TOLLGATE_RUNS });
    if (cmd === "canary" && !mock && !process.env.ANTHROPIC_API_KEY) {
      console.error(`No ANTHROPIC_API_KEY. Put ANTHROPIC_API_KEY=sk-ant-... in ${envFile} (or set it in your shell), then try again.`);
      process.exit(1);
    }
    // the canary CLI reads process.argv when it loads
    process.argv = [process.argv[0], process.argv[1], cmd === "canary" ? "run" : "analyze", ...args];
    await import("../packages/canary/src/cli.ts");
    break;
  }
  case "help":
  case "--help":
  case "-h":
    console.log(HELP);
    break;
  default:
    console.log(`Unknown command "${cmd}".\n\n${HELP}`);
    process.exit(1);
}

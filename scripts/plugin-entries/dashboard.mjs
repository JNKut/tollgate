/**
 * /tollgate:tollgate-dashboard: the optional dashboard, for people who want more than the plugin.
 *
 *   dashboard.mjs              start it in the background if needed and open the window
 *   dashboard.mjs stop         stop it
 *   dashboard.mjs statusline   print the status line setting for ~/.claude/settings.json
 *
 * The plugin ships the single-file Tollgate (plugin/dashboard/tollgate.mjs, the same program as
 * tollgate-download) but runs nothing from it unless this command is used. It runs a copy in the
 * Tollgate data folder (~/.tollgate/tollgate.mjs): the plugin's own folder changes with every plugin
 * version, and the dashboard's start-at-login setting and the status line need a path that stays put.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultDataDir } from "../../packages/sessions/limits.mjs";

const URL_ = "http://127.0.0.1:7457";
const bundled = join(dirname(fileURLToPath(import.meta.url)), "..", "dashboard", "tollgate.mjs");
const home = defaultDataDir();
const stable = join(home, "tollgate.mjs");
const arg = String(process.argv[2] ?? "").trim().toLowerCase();
const cmd = arg === "" || arg === "open" ? "open" : arg;

/** Put the plugin's copy at the stable path when it's missing or different. True when it changed. */
function install() {
  const ours = readFileSync(bundled);
  let current = null;
  try { current = readFileSync(stable); } catch { /* first use */ }
  if (current && current.equals(ours)) return false;
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const tmp = `${stable}.${process.pid}.tmp`;
  writeFileSync(tmp, ours, { mode: 0o600 });
  renameSync(tmp, stable);
  return true;
}

const run = (sub) => spawnSync(process.execPath, [stable, sub], { encoding: "utf8", timeout: 20_000 });

try {
  if (!["open", "stop", "statusline"].includes(cmd)) {
    console.log("Tollgate dashboard: use no argument to open it, `stop` to stop it, or `statusline` for the status line setting.");
  } else if (!existsSync(bundled)) {
    console.log("Tollgate: this copy of the plugin has no dashboard. Reinstall the plugin, or get it from https://github.com/JNKut/tollgate-download");
  } else if (cmd === "stop") {
    if (!existsSync(stable)) console.log("The Tollgate dashboard wasn't running.");
    else { const r = run("stop"); console.log((r.stdout || r.stderr || "").trim() || "Tollgate: couldn't reach the dashboard."); }
  } else if (cmd === "statusline") {
    install();
    console.log([
      "Add this to ~/.claude/settings.json for Tollgate's status line (context, cost, cache and plan limits under each reply).",
      "It also gives the plugin live plan-limit data, so its warnings and the agents-at-once estimate use your real 5-hour limit:",
      "",
      `"statusLine": { "type": "command", "command": ${JSON.stringify(`node "${stable}" statusline`)} }`,
    ].join("\n"));
  } else {
    const updated = install();
    const r = run("open");
    if (r.status === 0) {
      console.log([
        `Tollgate dashboard: ${URL_}${updated ? " (installed the plugin's version)" : ""}`,
        "It runs in the background and reads only the logs on this machine. `/tollgate:tollgate-dashboard stop` stops it.",
      ].join("\n"));
    } else {
      console.log(`Tollgate: the dashboard didn't start. ${(r.stderr || r.stdout || "").trim().split("\n").slice(-2).join(" ")}`.trim());
    }
  }
} catch (e) {
  console.log(`Tollgate: couldn't run the dashboard (${e instanceof Error ? e.message : "error"}).`);
}

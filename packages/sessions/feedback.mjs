/**
 * "Send feedback": opens a new GitHub issue with a few facts about the setup filled in.
 * Nothing is sent by Tollgate; the person reads the issue and decides whether to submit it.
 *
 * Only yes/no facts and versions: no paths, project or session names, prompts, costs or keys.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { arch, homedir, release } from "node:os";
import { join } from "node:path";
import { defaultAppDir, defaultDataDir, readLimits } from "./limits.mjs";
import { guardOn, hintMode } from "./modelfit.mjs";
import * as setupLib from "./setup.mjs";

export const FEEDBACK_REPO = "JNKut/tollgate-download";

function osName() {
  if (process.platform === "darwin") {
    const v = spawnSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).stdout?.trim();
    return `macOS ${v || release()} (${arch()})`;
  }
  return `${process.platform === "win32" ? "Windows" : process.platform === "linux" ? "Linux" : process.platform} ${release()} (${arch()})`;
}

/** Which status line Claude Code runs: Tollgate's, another one, or none. Never the command itself. */
function statusLineKind(claudeDir) {
  try {
    const cmd = JSON.parse(readFileSync(join(claudeDir, "settings.json"), "utf8"))?.statusLine?.command;
    if (!cmd) return "off";
    return /tollgate|statusline\.mjs/i.test(String(cmd)) ? "Tollgate's" : "another one";
  } catch {
    return "off";
  }
}

const yn = (b) => (b ? "yes" : "no");

/** The facts that go in the issue, as [label, value] pairs. */
export function diagnostics({
  version = "dev",
  dataDir = defaultDataDir(),
  envFile = join(dataDir, ".env"),
  appDir = defaultAppDir(),
  claudeDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"),
} = {}) {
  let limits = null;
  try { limits = readLimits({ dataDir, appDir }); } catch { /* shown as "none" */ }
  const model = setupLib.scheduledModel();
  return [
    ["Tollgate build", version],
    ["System", osName()],
    ["Node", process.versions.node.split(".")[0]],
    ["Claude Code logs found", yn(existsSync(join(claudeDir, "projects")))],
    ["Desktop app sessions found", yn(existsSync(join(appDir, "claude-code-sessions")))],
    ["Cowork sessions found", yn(existsSync(process.env.TOLLGATE_COWORK_DIR ?? join(appDir, "local-agent-mode-sessions")))],
    ["Status line", statusLineKind(claudeDir)],
    ["Starts at login", yn(setupLib.loginInstalled())],
    ["API key saved", yn(setupLib.hasKey(envFile))],
    ["Automatic checks", model ? model.replace(/^claude-/, "") : "off"],
    ["Model hint", { off: "off", tip: "tip", ask: "ask first" }[hintMode(dataDir)] + (hintMode(dataDir) !== "off" && !setupLib.hintInstalled({ path: join(claudeDir, "settings.json") }) ? " (hook missing)" : "")],
    ["Switch guard", (guardOn(dataDir) ? "on" : "off") + (guardOn(dataDir) && !setupLib.guardInstalled({ path: join(claudeDir, "settings.json") }) ? " (hook missing)" : "")],
    ["Plan limits", limits ? (limits.source === "claude-code" ? "from Claude Code" : "from the Claude app") : "none"],
  ];
}

/** A link to a new issue on the download repo, with the facts below a space for the message. */
export function feedbackUrl(facts, repo = FEEDBACK_REPO) {
  const body = [
    "**What happened, or what would make Tollgate better?**",
    "",
    "",
    "",
    "---",
    "<sub>Filled in by Tollgate so it's easier to help. Delete anything you'd rather not share.</sub>",
    "",
    ...facts.map(([k, v]) => `- ${k}: ${v}`),
  ].join("\n");
  const q = new URLSearchParams({ title: "Feedback: ", body });
  return `https://github.com/${repo}/issues/new?${q}`;
}

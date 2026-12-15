/**
 * Setup the popup can do for people who don't use a terminal: save the Anthropic API key,
 * start Tollgate at login, and run the canary checks twice a day.
 *
 *   macOS: LaunchAgents in ~/Library/LaunchAgents (launchd also runs a missed check once after wake)
 *   Linux: an XDG autostart entry for login, a crontab line for the checks
 *   Windows: key only for now; the popup says so
 *
 * Labels differ from scripts/schedule-canary.sh (com.tollgate.canary, the repo's own schedule),
 * so installing the shareable build never replaces a developer's setup.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const LOGIN_LABEL = "com.tollgate.app.popup";
export const CHECKS_LABEL = "com.tollgate.app.canary";
export const CHECK_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
const KEY_RE = /^sk-ant-[A-Za-z0-9_-]{20,200}$/;
const CRON_TAG = "# tollgate-app-checks";

const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A launchd property list. `calendar` is [{ Hour, Minute }]; `keepAlive` restarts it after a crash. */
export function launchAgentPlist({ label, args, runAtLoad = false, keepAlive = false, calendar = null, log = null }) {
  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0"><dict>`,
    `  <key>Label</key><string>${xml(label)}</string>`,
    `  <key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join("")}</array>`,
  ];
  if (runAtLoad) lines.push(`  <key>RunAtLoad</key><true/>`);
  // only after a crash: a clean exit (e.g. "already running") must not loop
  if (keepAlive) lines.push(`  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>`);
  if (calendar) lines.push(`  <key>StartCalendarInterval</key><array>${calendar.map((c) => `<dict>${Object.entries(c).map(([k, v]) => `<key>${k}</key><integer>${v}</integer>`).join("")}</dict>`).join("")}</array>`);
  if (log) lines.push(`  <key>StandardOutPath</key><string>${xml(log)}</string>`, `  <key>StandardErrorPath</key><string>${xml(log)}</string>`);
  lines.push(`</dict></plist>`, "");
  return lines.join("\n");
}

/**
 * The node binary to write into a login item. Homebrew's process.execPath points into a
 * versioned Cellar folder that disappears on upgrade, so prefer its stable symlink.
 */
export function stableNode(execPath = process.execPath) {
  if (execPath.includes("/Cellar/")) {
    for (const p of ["/opt/homebrew/bin/node", "/usr/local/bin/node"]) if (existsSync(p)) return p;
  }
  return execPath;
}

export function hasKey(envFile) {
  if (process.env.ANTHROPIC_API_KEY) return true;
  try { return /^\s*ANTHROPIC_API_KEY\s*=\s*\S/m.test(readFileSync(envFile, "utf8")); } catch { return false; }
}

export const validKeyShape = (key) => typeof key === "string" && KEY_RE.test(key.trim());

/** Writes ANTHROPIC_API_KEY into the .env file (keeping its other lines), readable only by you. */
export function saveKey(envFile, key) {
  key = key.trim();
  if (!validKeyShape(key)) throw new Error("That doesn't look like an Anthropic API key (it starts with sk-ant-).");
  mkdirSync(dirname(envFile), { recursive: true });
  let lines = [];
  try { lines = readFileSync(envFile, "utf8").split(/\r?\n/).filter((l) => !/^\s*ANTHROPIC_API_KEY\s*=/.test(l)); } catch { /* new file */ }
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  writeFileSync(envFile, [...lines, `ANTHROPIC_API_KEY=${key}`, ""].join("\n"), { mode: 0o600 });
  chmodSync(envFile, 0o600);
  process.env.ANTHROPIC_API_KEY = key;
}

/** Asks Anthropic whether the key works, using the free model-list endpoint. */
export async function checkKey(key, fetchImpl = fetch) {
  try {
    const r = await fetchImpl("https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": key.trim(), "anthropic-version": "2023-06-01" } });
    if (r.ok) return { ok: true };
    if (r.status === 401 || r.status === 403) return { ok: false, error: "Anthropic didn't accept that key. Copy it again from console.anthropic.com." };
    return { ok: false, error: `Anthropic answered ${r.status}; try again in a minute.` };
  } catch {
    return { ok: false, error: "Couldn't reach Anthropic to check the key. Are you online?" };
  }
}

const launchd = (home) => ({
  dir: join(home, "Library", "LaunchAgents"),
  domain: `gui/${process.getuid?.() ?? 501}`,
});
const loaded = (domain, label) => spawnSync("launchctl", ["print", `${domain}/${label}`], { stdio: "ignore" }).status === 0;

/** Writes a LaunchAgent and makes launchd pick it up. Returns true if it was (re)loaded now. */
function putAgent(home, label, plist, { reload }) {
  const { dir, domain } = launchd(home);
  const path = join(dir, `${label}.plist`);
  mkdirSync(dir, { recursive: true });
  const same = existsSync(path) && readFileSync(path, "utf8") === plist;
  if (!same) writeFileSync(path, plist);
  const isLoaded = loaded(domain, label);
  if (isLoaded && (same || !reload)) return false; // a changed login item takes effect at next login
  if (isLoaded) spawnSync("launchctl", ["bootout", `${domain}/${label}`], { stdio: "ignore" });
  const r = spawnSync("launchctl", ["bootstrap", domain, path], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`launchctl couldn't load ${label}: ${(r.stderr || "").trim()}`);
  return true;
}

function dropAgent(home, label) {
  const { dir, domain } = launchd(home);
  spawnSync("launchctl", ["bootout", `${domain}/${label}`], { stdio: "ignore" });
  rmSync(join(dir, `${label}.plist`), { force: true });
}

const desktopEntry = (node, script) => `[Desktop Entry]\nType=Application\nName=Tollgate\nComment=Claude session costs and model health\nExec="${node}" "${script}" popup --no-open\nX-GNOME-Autostart-enabled=true\nNoDisplay=true\n`;
const autostartPath = (home) => join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "autostart", "tollgate.desktop");

/**
 * Start the popup server (no window) at login. On macOS this also starts it now if it
 * isn't loaded yet. `platform` is overridable for tests.
 */
export function installLogin({ node, script, home = homedir(), dataDir, platform = process.platform }) {
  if (platform === "darwin") {
    const plist = launchAgentPlist({ label: LOGIN_LABEL, args: [node, script, "popup", "--no-open"], runAtLoad: true, keepAlive: true, log: join(dataDir, "popup.log") });
    putAgent(home, LOGIN_LABEL, plist, { reload: false });
    return true;
  }
  if (platform === "linux") {
    const p = autostartPath(home);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, desktopEntry(node, script));
    return true;
  }
  return false;
}

export function removeLogin({ home = homedir(), platform = process.platform } = {}) {
  if (platform === "darwin") dropAgent(home, LOGIN_LABEL);
  if (platform === "linux") rmSync(autostartPath(home), { force: true });
}

export function loginInstalled({ home = homedir(), platform = process.platform } = {}) {
  if (platform === "darwin") return existsSync(join(launchd(home).dir, `${LOGIN_LABEL}.plist`));
  if (platform === "linux") return existsSync(autostartPath(home));
  return false;
}

const checkArgs = (node, script, model) => [node, script, "canary", "--model", model, "--min-gap-hours", "5"];
const readCrontab = () => { const r = spawnSync("crontab", ["-l"], { encoding: "utf8" }); return r.status === 0 ? r.stdout : ""; };
const writeCrontab = (text) => execFileSync("crontab", ["-"], { input: text });
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Canary checks at 9:00 and 21:00 for one model. Replaces any earlier schedule from this app. */
export function installChecks({ node, script, model, home = homedir(), dataDir, platform = process.platform }) {
  if (!CHECK_MODELS.includes(model)) throw new Error(`Unknown model ${model}`);
  const log = join(dataDir, "canary.log");
  if (platform === "darwin") {
    const plist = launchAgentPlist({ label: CHECKS_LABEL, args: checkArgs(node, script, model), calendar: [{ Hour: 9, Minute: 0 }, { Hour: 21, Minute: 0 }], log });
    putAgent(home, CHECKS_LABEL, plist, { reload: true });
    return true;
  }
  if (platform === "linux") {
    const keep = readCrontab().split("\n").filter((l) => l && !l.includes(CRON_TAG));
    keep.push(`0 9,21 * * * ${checkArgs(node, script, model).map(shq).join(" ")} >> ${shq(log)} 2>&1 ${CRON_TAG}`);
    writeCrontab(keep.join("\n") + "\n");
    return true;
  }
  return false;
}

export function removeChecks({ home = homedir(), platform = process.platform } = {}) {
  if (platform === "darwin") dropAgent(home, CHECKS_LABEL);
  if (platform === "linux") {
    const text = readCrontab();
    if (text.includes(CRON_TAG)) writeCrontab(text.split("\n").filter((l) => l && !l.includes(CRON_TAG)).join("\n") + "\n");
  }
}

/** The model the scheduled checks run, or null if none are scheduled by this app. */
export function scheduledModel({ home = homedir(), platform = process.platform } = {}) {
  let text = "";
  if (platform === "darwin") { try { text = readFileSync(join(launchd(home).dir, `${CHECKS_LABEL}.plist`), "utf8"); } catch { return null; } }
  else if (platform === "linux") text = readCrontab().split("\n").find((l) => l.includes(CRON_TAG)) ?? "";
  else return null;
  return CHECK_MODELS.find((m) => text.includes(m)) ?? null;
}

export const canSchedule = (platform = process.platform) => platform === "darwin" || platform === "linux";

// ---- Claude Code hooks: the model hint (UserPromptSubmit) and switch guard (PreModelSwitch) ----

export const claudeSettingsPath = () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "settings.json");

/** Which of our hooks a settings entry is: `tollgate*.mjs hint` / `guard`, or the dev scripts. */
const OURS = {
  hint: { event: "UserPromptSubmit", re: /(tollgate[^\s"']*\.mjs["']?\s+hint\b|hint\.mjs["']?\s*$)/ },
  guard: { event: "PreModelSwitch", re: /(tollgate[^\s"']*\.mjs["']?\s+guard\b|hint\.mjs["']?\s+guard\b)/ },
};
const isOurs = (kind, h) => typeof h?.command === "string" && OURS[kind].re.test(h.command);

function readSettings(path) {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8");
  if (!text.trim()) return {};
  const s = JSON.parse(text); // a broken settings file is left alone: the caller reports the error
  if (!s || typeof s !== "object" || Array.isArray(s)) throw new Error(`${path} isn't a JSON object`);
  return s;
}

/** Settings with every Tollgate hook of this kind taken out (and emptied groups dropped). */
function without(kind, s) {
  const event = OURS[kind].event;
  const groups = s.hooks?.[event];
  if (!Array.isArray(groups)) return s;
  const kept = groups.map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(kind, h)) })).filter((g) => g.hooks.length);
  const hooks = { ...s.hooks };
  if (kept.length) hooks[event] = kept; else delete hooks[event];
  const out = { ...s, hooks };
  if (!Object.keys(hooks).length) delete out.hooks;
  return out;
}

/**
 * Save Claude Code's settings: the first version Tollgate ever touched is kept once as
 * `<path>.tollgate-backup` (0600, never overwritten), and the new file replaces the old one
 * atomically (temp file in the same folder, then rename) with the old file's permissions.
 */
export function writeSettings(path, s) {
  mkdirSync(dirname(path), { recursive: true });
  let mode = 0o600;
  if (existsSync(path)) {
    mode = statSync(path).mode & 0o777;
    try { writeFileSync(`${path}.tollgate-backup`, readFileSync(path), { flag: "wx", mode: 0o600 }); } catch (e) { if (e?.code !== "EEXIST") throw e; }
  }
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n", { flag: "wx", mode });
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

function installHook(kind, command, path) {
  const event = OURS[kind].event;
  const s = readSettings(path);
  const groups = s.hooks?.[event];
  if (Array.isArray(groups) && groups.some((g) => (g.hooks ?? []).some((h) => isOurs(kind, h) && h.command === command))) return false;
  const base = without(kind, s);
  const hooks = { ...(base.hooks ?? {}) };
  hooks[event] = [...(hooks[event] ?? []), { hooks: [{ type: "command", command, timeout: 5 }] }];
  writeSettings(path, { ...base, hooks });
  return true;
}

function hookInstalled(kind, path) {
  try {
    const groups = readSettings(path).hooks?.[OURS[kind].event];
    return Array.isArray(groups) && groups.some((g) => (g.hooks ?? []).some((h) => isOurs(kind, h)));
  } catch {
    return false;
  }
}

function removeHook(kind, path) {
  if (!hookInstalled(kind, path)) return false;
  writeSettings(path, without(kind, readSettings(path)));
  return true;
}

/**
 * Add the hint hook (`command`, e.g. `"/usr/local/bin/node" "/Users/x/tollgate.mjs" hint`).
 * Keeps every other setting and hook, replaces an earlier Tollgate hint, saves a backup first.
 * Returns false if it was already exactly there.
 */
export const installHint = ({ command, path = claudeSettingsPath() }) => installHook("hint", command, path);
export const removeHint = ({ path = claudeSettingsPath() } = {}) => removeHook("hint", path);
export const hintInstalled = ({ path = claudeSettingsPath() } = {}) => hookInstalled("hint", path);

/** The same for the switch guard (`... tollgate.mjs" guard`), a PreModelSwitch hook. */
export const installGuard = ({ command, path = claudeSettingsPath() }) => installHook("guard", command, path);
export const removeGuard = ({ path = claudeSettingsPath() } = {}) => removeHook("guard", path);
export const guardInstalled = ({ path = claudeSettingsPath() } = {}) => hookInstalled("guard", path);

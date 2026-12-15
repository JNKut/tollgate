/**
 *   npm run sessions                      # report over ~/.claude/projects → data/sessions-report.md
 *   npm run sessions -- --days 30         # only the last 30 days
 *   npm run sessions -- --dir <folder> --out <file.md>
 *
 * Reads Claude Code's local session logs and nothing else. Nothing is sent anywhere.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { buildReport, loadSessions, renderReport } from "./report";

const args = process.argv.slice(2);
const flag = (name: string, fallback?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};

const dir = flag("dir", join(homedir(), ".claude", "projects"))!;
const out = flag("out", "data/sessions-report.md")!;
const days = flag("days");
const since = days ? Date.now() - Number(days) * 86400_000 : 0;

const sessions = loadSessions(dir, since);
if (!sessions.length) {
  console.error(`No Claude Code sessions with token usage found in ${dir}.`);
  process.exit(1);
}
const md = renderReport(buildReport(sessions));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, md + "\n");
console.log(md);
console.log(`\nSaved to ${out}`);

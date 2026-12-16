import { homedir } from "node:os";
import { join } from "node:path";
import { formatSummary, projectKey, runSummary } from "../../packages/sessions/runs.mjs";
import { defaultDataDir, readLimits } from "../../packages/sessions/limits.mjs";
import { efficiencySummary, formatEfficiency, refreshCalib } from "../../packages/sessions/efficiency.mjs";

// usage: run-summary.mjs [--hours N]   (project = current directory)
try {
  const i = process.argv.indexOf("--hours");
  const hours = i > 0 ? Math.min(24 * 30, Math.max(0.1, Number(process.argv[i + 1]) || 6)) : 6;
  const project = projectKey(process.cwd());
  if (!project) console.log("Tollgate: can't resolve the current directory.");
  else {
    const dataDir = defaultDataDir(), now = Date.now();
    const s = runSummary({ project, since: now - hours * 3_600_000, now });
    try { refreshCalib({ dataDir, claudeHome: process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), limits: readLimits({ dataDir, now }), now }); } catch { /* optional */ }
    console.log(formatSummary(s) + "\n" + formatEfficiency(s, efficiencySummary(s, { dataDir, now })) + (i > 0 ? "" : `\n\n(window: last ${hours} hours; pass --hours N to change)`));
  }
} catch (e) {
  console.log(`Tollgate: couldn't build the summary (${e instanceof Error ? e.message : "error"}).`);
}

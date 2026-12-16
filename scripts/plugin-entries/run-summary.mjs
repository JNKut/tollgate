import { formatSummary, projectKey, runSummary } from "../../packages/sessions/runs.mjs";

// usage: run-summary.mjs [--hours N]   (project = current directory)
try {
  const i = process.argv.indexOf("--hours");
  const hours = i > 0 ? Math.min(24 * 30, Math.max(0.1, Number(process.argv[i + 1]) || 6)) : 6;
  const project = projectKey(process.cwd());
  if (!project) console.log("Tollgate: can't resolve the current directory.");
  else console.log(formatSummary(runSummary({ project, since: Date.now() - hours * 3_600_000 })) + (i > 0 ? "" : `\n(window: last ${hours} hours; pass --hours N to change)`));
} catch (e) {
  console.log(`Tollgate: couldn't build the summary (${e instanceof Error ? e.message : "error"}).`);
}

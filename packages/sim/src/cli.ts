/**
 *   npm run sim                 # full run (300 reps per scenario)
 *   npm run sim -- --reps 50    # quick run
 *   npm run sim -- --family 4   # each metric gets 1/4 of the budget, so a 4-metric suite
 *                               # stays at ≈ 1 false alarm per 90 days → docs/simulation-per-suite.md
 * Prints a table and writes docs/simulation.md.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { DEFAULT_CONFIG, runAll, SCENARIOS } from "./index";

const args = process.argv.slice(2);
const repsArg = args.indexOf("--reps");
const famArg = args.indexOf("--family");
const cfg = {
  ...DEFAULT_CONFIG,
  reps: repsArg >= 0 ? Number(args[repsArg + 1]) : DEFAULT_CONFIG.reps,
  familySize: famArg >= 0 ? Number(args[famArg + 1]) : DEFAULT_CONFIG.familySize,
};
const out = cfg.familySize > 1 ? "docs/simulation-per-suite.md" : "docs/simulation.md";

const t0 = performance.now();
const results = runAll(cfg);
const secs = ((performance.now() - t0) / 1000).toFixed(1);

const fmt = (v: number | null, d = 2) => (v === null ? "—" : v.toFixed(d));
const lines: string[] = [];
lines.push(`# Drift detector simulation`, "");
lines.push(`${cfg.reps} simulated streams per scenario · ${cfg.runs} canary runs each (2/day, ${cfg.runs / 2} days) · ` +
  `baseline = first ${cfg.baselineRuns} runs · change at run 120 · a detection more than ${cfg.maxDelayRuns / 2} days late counts as a miss.`, "");
lines.push(cfg.familySize > 1
  ? `Every detector's threshold is **calibrated** on no-change data to ≤ ${(cfg.targetFalseAlarmsPer100Days / cfg.familySize).toFixed(2)} false alarms per 100 days **per metric**, so a suite watching ${cfg.familySize} metrics stays at ≈ 1 false alarm per 90 days in total. Then each is evaluated at that threshold.`
  : `Every detector's threshold is **calibrated** on no-change data to ≤ ${cfg.targetFalseAlarmsPer100Days.toFixed(2)} false alarms per 100 days (≈ 1 per 90 days), then evaluated at that threshold.`, "");
lines.push("Scenarios:", ...SCENARIOS.map((s) => `- \`${s.name}\`: ${s.description}`), "");

for (const kind of ["rate", "continuous"] as const) {
  lines.push(`## ${kind === "rate" ? "Rate metrics (refusal / judge-fail rate)" : "Continuous metrics (mean answer length)"}`, "");
  lines.push("| detector | threshold | scenario | false alarms / 100 days | detected | median delay (days) |", "|---|---|---|---|---|---|");
  for (const r of results.filter((x) => x.kind === kind)) {
    for (const row of r.rows) {
      lines.push(`| ${r.detector} | ${r.threshold} | ${row.scenario} | ${fmt(row.falseAlarmsPer100Days)} | ${row.detectionRate === null ? "—" : (row.detectionRate * 100).toFixed(0) + "%"} | ${fmt(row.medianDelayDays, 1)} |`);
    }
    if (r.naiveDefault) {
      lines.push(`| ${r.detector} | **1.96 (p<0.05, uncalibrated)** | ${r.naiveDefault.scenario} | **${fmt(r.naiveDefault.falseAlarmsPer100Days)}** | — | — |`);
    }
  }
  lines.push("");
}
lines.push(`_Generated in ${secs}s by \`npm run sim\`._`);

const md = lines.join("\n");
console.log(md);
mkdirSync("docs", { recursive: true });
writeFileSync(out, md + "\n");
console.error(`\nwrote ${out} (${secs}s)`);

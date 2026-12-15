#!/usr/bin/env node
/**
 * How good is the model hint on your own logs? Replays every past prompt oldest first; each is
 * predicted from only the prompts before it. Compares the built-in rules, the count table (what
 * v0.4 ships) and the logistic model. Reads ~/.claude/projects; writes nothing.
 *
 *   node scripts/fit-eval.mjs [--days 90] [--threshold 0.75] [--json]
 */
import { collectOutcomes } from "../packages/sessions/modelfit.mjs";
import { baselineLogLoss, compare, evaluate, PREDICTORS } from "../packages/sessions/fitmodel.mjs";

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? Number(process.argv[i + 1]) : dflt; };
const days = arg("days", 90), threshold = arg("threshold", 0.75);
const outcomes = collectOutcomes({ since: Date.now() - days * 86_400_000 });
const predictors = {
  rules: PREDICTORS.rules(),
  table: PREDICTORS.table(),
  "logistic λ=1": PREDICTORS.logistic({ lambda: 1 }),
  "logistic λ=2": PREDICTORS.logistic({ lambda: 2 }),
  "logistic λ=5": PREDICTORS.logistic({ lambda: 5 }),
};
const res = evaluate(outcomes, { predictors, threshold });
if (process.argv.includes("--json")) { console.log(JSON.stringify(res, (k, v) => (k === "rows" ? undefined : v), 2)); process.exit(0); }

const pct = (x) => (x == null ? "  –  " : `${Math.round(x * 100)}%`.padStart(5));
const num = (x) => (x == null ? "  –  " : x.toFixed(3));
const any = Object.values(res)[0];
console.log(`${outcomes.length} prompts in the last ${days} days; ${any.n} were sent to Opus/Fable and scored. ${pct(any.base).trim()} of those were small.`);
console.log(`Always guessing that rate scores log loss ${num(baselineLogLoss(any.base))}; lower is better.\n`);
console.log(`${"".padEnd(14)} log loss  Brier   hints  right  precision  recall   (hint when p ≥ ${threshold})`);
for (const [k, r] of Object.entries(res)) {
  console.log(`${k.padEnd(14)} ${num(r.logLoss)}    ${num(r.brier)}  ${String(r.flagged).padStart(5)}  ${String(r.right).padStart(5)}  ${pct(r.precision)}      ${pct(r.recall)}`);
}
console.log("\nCalibration (does a 70% guess come true 70% of the time?):");
for (const [k, r] of Object.entries(res)) {
  console.log(`  ${k.padEnd(14)} ` + r.bins.map((b) => `${b.range}: ${b.n ? `${pct(b.meanP).trim()}→${pct(b.actual).trim()} (${b.n})` : "–"}`).join("   "));
}
console.log("\nIs the difference real? (paired bootstrap on log loss vs the table; 'wins' = share of resamples it's better)");
for (const k of Object.keys(res).filter((k) => k !== "table")) {
  const c = compare(res[k], res.table);
  console.log(`  ${k.padEnd(14)} ${c.mean >= 0 ? "better" : "worse "} by ${Math.abs(c.mean).toFixed(3)}  wins ${pct(c.wins)}  90% interval ${c.lo.toFixed(3)} to ${c.hi.toFixed(3)}`);
}

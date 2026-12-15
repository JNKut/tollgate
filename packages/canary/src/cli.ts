/**
 *   npm run canary -- --provider mock --runs 60 --mock-drift-at 40     # demo, no key
 *   npm run canary -- --provider anthropic --model claude-haiku-5-5 --budget 0.05
 *   npm run canary -- --provider openai --model gpt-4o-mini --budget 0.05
 *   npm run analyze
 *   npm run share       # numbers-only summary → data/share.json, to send to someone
 *
 * Options: --suite <id|all>  --runs N  --budget USD  --effort low|medium|high
 *          --min-gap-hours H  (skip, spending nothing, if this model ran less than H hours ago;
 *                              keeps scheduled runs spread out, see scripts/schedule-canary.sh)
 *          --suites-dir my-suites   (your own suite JSON files; kept out of the repo)
 *          --price-in X --price-out Y (USD/1M tokens, for models not in pricing.ts)
 *          --data data/runs.jsonl
 *
 * API keys are read from the environment, or from a `.env` file in the repo
 * folder (or $TOLLGATE_HOME) (ANTHROPIC_API_KEY=..., OPENAI_API_KEY=...). `.env` is gitignored and
 * nothing in Tollgate writes the key anywhere.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyze, renderReport } from "./analyze";
import { PRICING } from "./pricing";
import { AnthropicProvider, isFatalAnthropicError } from "./providers/anthropic";
import { MockProvider } from "./providers/mock";
import { isFatalOpenAIError, OpenAIProvider } from "./providers/openai";
import { appendRun, readRuns, runSuite } from "./runner";
import { buildShareReport, installId, writeShareReport } from "./share";
import type { Provider, Suite } from "./types";

const here = dirname(fileURLToPath(import.meta.url));
const [command, ...rest] = process.argv.slice(2);
const flag = (name: string, fallback?: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : fallback;
};
const dataPath = flag("data", "data/runs.jsonl")!;

/** The only variables a .env file may set: a .env must not be able to redirect the API (ANTHROPIC_BASE_URL) or inject NODE_OPTIONS. */
const ENV_ALLOWED = new Set(["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]);

/** Minimal .env loader: KEY=VALUE lines, # comments, optional quotes. Only ENV_ALLOWED names; never overrides the real environment. */
function loadDotEnv(path: string) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith("#") || !ENV_ALLOWED.has(m[1]!)) continue;
    const value = m[2]!.replace(/^(['"])(.*)\1$/, "$2");
    if (process.env[m[1]!] === undefined) process.env[m[1]!] = value;
  }
}
// the repo's .env (or $TOLLGATE_HOME/.env), never the current directory's; the single-file build loads ~/.tollgate/.env itself
if (typeof __TOLLGATE_SUITES__ === "undefined") loadDotEnv(join(process.env.TOLLGATE_HOME ?? join(here, "..", "..", ".."), ".env"));

function readSuiteDir(dir: string): Suite[] {
  return readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => {
    const s = JSON.parse(readFileSync(join(dir, f), "utf8")) as Suite;
    if (!s.id || !Array.isArray(s.cases) || !s.cases.length) throw new Error(`${join(dir, f)} is not a valid suite (needs "id" and a non-empty "cases" array)`);
    return s;
  });
}

// the single-file build (npm run bundle) embeds the built-in suites
declare const __TOLLGATE_SUITES__: Suite[] | undefined;

function loadSuites(which: string): Suite[] {
  const all = typeof __TOLLGATE_SUITES__ !== "undefined" ? structuredClone(__TOLLGATE_SUITES__) : readSuiteDir(join(here, "..", "suites"));
  const extra = flag("suites-dir");
  if (extra) {
    if (!existsSync(extra)) throw new Error(`--suites-dir ${extra} does not exist`);
    all.push(...readSuiteDir(extra));
  }
  return which === "all" ? all : all.filter((s) => s.id === which);
}

async function run() {
  const providerName = flag("provider", "mock")!;
  const model = flag("model", providerName === "mock" ? "mock-1" : undefined);
  if (!model) throw new Error("--model is required for real providers");
  const price = flag("price-in") && flag("price-out")
    ? { input: Number(flag("price-in")), output: Number(flag("price-out")) }
    : PRICING[model];
  if (!price) throw new Error(`No price for ${model}. Add it to pricing.ts or pass --price-in/--price-out (USD per 1M tokens).`);

  const suites = loadSuites(flag("suite", "all")!);
  if (!suites.length) throw new Error("no suites matched");
  const runs = Number(flag("runs", "1"));
  const budget = { limitUsd: Number(flag("budget", providerName === "mock" ? "100" : "0.05")), spentUsd: 0 };
  const effort = flag("effort") as "low" | "medium" | "high" | undefined;
  const existing = readRuns(dataPath).filter((r) => r.provider === providerName && r.model === model);
  const priorRunCount = Math.max(0, ...suites.map((s) => existing.filter((r) => r.suite === s.id).length));
  const minGapH = flag("min-gap-hours");
  if (minGapH && existing.length) {
    const last = Math.max(...existing.map((r) => Date.parse(r.at)));
    const ageH = (Date.now() - last) / 3600_000;
    if (ageH < Number(minGapH)) {
      console.log(`${new Date().toISOString()} skipped: last ${providerName}/${model} run was ${ageH.toFixed(1)} h ago (--min-gap-hours ${minGapH}); nothing spent.`);
      return;
    }
  }

  for (let i = 0; i < runs; i++) {
    const runIndex = priorRunCount + i;
    const provider: Provider = providerName === "anthropic" ? new AnthropicProvider(effort)
      : providerName === "openai" ? new OpenAIProvider()
      : new MockProvider({ runIndex, driftAtRun: flag("mock-drift-at") ? Number(flag("mock-drift-at")) : undefined });
    const isFatal = providerName === "anthropic" ? isFatalAnthropicError : providerName === "openai" ? isFatalOpenAIError : undefined;
    for (const suite of suites) {
      const rec = await runSuite({ provider, model, suite, price, budget, effort, isFatal });
      if (rec.results.length > 0 && rec.metrics.errors === rec.results.length) {
        // every call failed (missing key, network down, wrong model id): don't pollute the series
        throw new Error(`All ${rec.results.length} calls failed for ${suite.id}; nothing saved. First error: ${rec.results[0]!.error}`);
      }
      if (providerName === "mock") {
        // spread mock runs 12h apart so the series looks like 2 runs/day
        rec.at = new Date(Date.UTC(2026, 0, 1) + runIndex * 12 * 3600_000).toISOString();
      }
      appendRun(dataPath, rec);
      const m = rec.metrics;
      if (runs <= 5 || i % 10 === 0 || i === runs - 1) {
        console.log(`run ${runIndex} ${suite.id}: ${m.cases} cases, ${m.refusals} refused, ${m.failures} failed, ${m.errors} errors, ` +
          `${m.meanWords.toFixed(0)} words avg, $${m.costUsd.toFixed(5)}${rec.complete ? "" : " [INCOMPLETE: budget reached]"}`);
      }
      if (!rec.complete) { console.log(`Budget $${budget.limitUsd} reached; stopping.`); return; }
    }
  }
  console.log(`Total spent this invocation: $${budget.spentUsd.toFixed(5)} (limit $${budget.limitUsd})`);
}

function analyzeCmd() {
  const statuses = analyze(readRuns(dataPath), Number(flag("baseline", "20")));
  const md = renderReport(statuses);
  writeFileSync(join(dirname(dataPath), "report.md"), md + "\n");
  console.log(md);
}

function shareCmd() {
  const runs = readRuns(dataPath);
  if (!runs.length) throw new Error(`No runs in ${dataPath} yet. Run some canaries first.`);
  const report = buildShareReport(runs, installId(dirname(dataPath)));
  const out = flag("out", join(dirname(dataPath), "share.json"))!;
  writeShareReport(out, report);
  const totalRuns = report.series.reduce((a, s) => a + s.runs.length, 0);
  console.log(`Wrote ${out}: ${report.series.length} series, ${totalRuns} runs.\n`);
  console.log("It contains: model names, built-in suite names, per-run counts and averages, drift findings,");
  console.log("and a random install id. It does NOT contain prompts, answers, your custom suite names,");
  console.log("costs, file paths or API keys. Open the file to check before you send it.");
}

const commands: Record<string, () => Promise<void> | void> = { run, analyze: analyzeCmd, share: shareCmd };
const main = async () => {
  const fn = commands[command ?? ""];
  if (!fn) { console.log("usage: cli.ts run|analyze|share [options]"); return; }
  await fn();
};
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });

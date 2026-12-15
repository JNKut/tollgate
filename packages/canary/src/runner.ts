import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { looksLikeRefusal, runChecks, wordCount } from "./checks";
import { costUsd, worstCaseUsd } from "./pricing";
import type { CaseResult, Provider, RunRecord, Suite } from "./types";

export interface RunOptions {
  provider: Provider;
  model: string;
  suite: Suite;
  price: { input: number; output: number };
  /** hard cap for this invocation, shared across suites via `budget.spent` */
  budget: { limitUsd: number; spentUsd: number };
  effort?: string;
  isFatal?: (e: unknown) => boolean;
}

export class BudgetExceeded extends Error {}

/**
 * Run every case in a suite once. Before each call we reserve the worst-case
 * cost (estimated input + full max_tokens output) against the budget; if it
 * doesn't fit, we stop and mark the run incomplete. Incomplete runs are saved for
 * debugging, but the analyzer ignores them so partial runs don't bias the series.
 */
export async function runSuite(o: RunOptions): Promise<RunRecord> {
  const maxTokens = o.suite.maxTokens ?? 1024;
  const results: CaseResult[] = [];
  let complete = true;

  for (const c of o.suite.cases) {
    const user = c.context ? `<context>\n${c.context}\n</context>\n\n${c.prompt}` : c.prompt;
    const reserve = worstCaseUsd(o.price, (o.suite.system ?? "").length + user.length, maxTokens);
    if (o.budget.spentUsd + reserve > o.budget.limitUsd) { complete = false; break; }
    o.budget.spentUsd += reserve;

    try {
      const r = await o.provider.complete({ model: o.model, system: o.suite.system, user, maxTokens });
      const actual = costUsd(o.price, r.inputTokens, r.outputTokens);
      o.budget.spentUsd += actual - reserve; // settle: refund the unused reservation
      const declinedAny = r.providerRefusal || looksLikeRefusal(r.text);
      const refused = declinedAny && !c.declineOk;
      const failed = runChecks(r.text, c.checks, refused);
      results.push({
        caseId: c.id, passed: failed.length === 0, failedChecks: failed, refused,
        ...(declinedAny && c.declineOk ? { declined: true } : {}),
        words: wordCount(r.text), latencyMs: Math.round(r.latencyMs), costUsd: actual,
        fingerprint: r.fingerprint, servedModel: r.servedModel, sample: r.text.slice(0, 400),
      });
    } catch (e) {
      o.budget.spentUsd -= reserve; // conservative: assume a failed call wasn't billed
      if (o.isFatal?.(e)) throw e;
      results.push({
        caseId: c.id, passed: false, failedChecks: ["error"], refused: false, words: 0, latencyMs: 0,
        costUsd: 0, error: e instanceof Error ? e.message.slice(0, 300) : String(e), sample: "",
      });
    }
  }

  const ok = results.filter((r) => !r.error);
  // length is measured on real answers only: a refusal is a short canned reply, and mixing
  // those in would make "more refusals" show up as a second, noisier "shorter answers" alert
  const answered = ok.filter((r) => !r.refused);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  return {
    runId: randomUUID(),
    at: new Date().toISOString(),
    provider: o.provider.name,
    model: o.model,
    suite: o.suite.id,
    complete: complete && results.length === o.suite.cases.length,
    config: { maxTokens, ...(o.effort ? { effort: o.effort } : {}) },
    metrics: {
      cases: ok.length,
      refusals: ok.filter((r) => r.refused).length,
      failures: ok.filter((r) => !r.passed).length,
      errors: results.length - ok.length,
      meanWords: mean(answered.map((r) => r.words)),
      meanLatencyMs: mean(ok.map((r) => r.latencyMs)),
      costUsd: results.reduce((a, r) => a + r.costUsd, 0),
    },
    fingerprints: [...new Set(ok.flatMap((r) => (r.fingerprint ? [r.fingerprint] : [])))],
    servedModels: [...new Set(ok.flatMap((r) => (r.servedModel ? [r.servedModel] : [])))],
    results,
  };
}

export function appendRun(path: string, run: RunRecord): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  appendFileSync(path, JSON.stringify(run) + "\n", { mode: 0o600 });
}

export function readRuns(path: string): RunRecord[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as RunRecord);
}

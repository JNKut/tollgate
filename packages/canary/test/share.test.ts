import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildShareReport, runSuite, SHARE_SCHEMA, type RunRecord, type Suite } from "../src";
import { MockProvider } from "../src/providers/mock";

const builtin = JSON.parse(readFileSync(join(__dirname, "..", "suites", "rag-grounding.json"), "utf8")) as Suite;
const secretSuite: Suite = {
  id: "acme-internal-billing-bot",
  description: "private",
  system: "SECRET SYSTEM PROMPT do-not-leak",
  cases: [{ id: "c1", prompt: "What is customer 4417's balance? SECRET-PROMPT", checks: [{ type: "notRefused" }] }],
};

async function runs(suite: Suite, n: number, driftAt?: number): Promise<RunRecord[]> {
  const out: RunRecord[] = [];
  for (let i = 0; i < n; i++) {
    const rec = await runSuite({ provider: new MockProvider({ runIndex: i, driftAtRun: driftAt, seed: 2 }), model: "mock-1", suite, price: { input: 1, output: 2 }, budget: { limitUsd: 10, spentUsd: 0 } });
    rec.at = new Date(Date.UTC(2026, 0, 1) + i * 12 * 3600_000).toISOString();
    out.push(rec);
  }
  return out;
}

describe("share report", () => {
  it("contains numbers only: no prompts, answers, fingerprints, costs or custom suite names", async () => {
    const report = buildShareReport([...(await runs(builtin, 30)), ...(await runs(secretSuite, 30))], "00000000-0000-4000-8000-000000000000");
    const text = JSON.stringify(report);
    expect(report.schema).toBe(SHARE_SCHEMA);
    for (const leak of ["SECRET", "acme-internal", "do-not-leak", "4417", "fp_mock", "Acme Bikes", "According to our policy", "costUsd", "sample", "prompt"]) {
      expect(text).not.toContain(leak);
    }
    const custom = report.series.find((s) => s.customSuite)!;
    expect(custom.suite).toMatch(/^custom-[0-9a-f]{10}$/);
    expect(report.series.find((s) => !s.customSuite)!.suite).toBe("rag-grounding");
    const run = report.series[0]!.runs[0]!;
    expect(Object.keys(run).sort()).toEqual(["c", "d", "e", "f", "fp", "l", "r", "w"]);
    expect(run.d).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}$/);
  });

  it("carries drift findings and marks the fingerprint change", async () => {
    const report = buildShareReport(await runs(builtin, 60, 40), "00000000-0000-4000-8000-000000000000");
    const s = report.series[0]!;
    expect(s.status).toBe("drift");
    expect(s.findings.length).toBeGreaterThan(0);
    expect(s.runs[40]!.fp).toBe(1);
    expect(s.runs.filter((r) => r.fp === 1)).toHaveLength(1);
  });
});

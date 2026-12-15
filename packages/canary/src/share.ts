/**
 * Build a privacy-safe summary of your canary results to send to someone else.
 *
 * What it CONTAINS: provider and model names, built-in suite names, and per-run
 * NUMBERS (cases, refusals, failures, errors, mean words, mean latency, whether
 * the backend fingerprint changed), plus the analyzer's findings, and a random
 * install id that isn't linked to you.
 *
 * What it NEVER contains: prompts, system prompts, answers or answer samples,
 * fingerprint values, costs, file paths, your custom suites' names (they're
 * replaced by a short hash), or API keys. Tollgate never puts your API key
 * in this file or in the share report. It lives only in your environment or
 * in your own .env (mode 0600), and is read at run time.
 *
 * The receiving dashboard re-validates every field against the same schema and
 * drops anything that doesn't match.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "./analyze";
import type { RunRecord } from "./types";

export const SHARE_SCHEMA = "tollgate-share/1";
export const BUILTIN_SUITES = new Set(["rag-grounding", "refusal-boundary", "format-following"]);
const MAX_RUNS_PER_SERIES = 400;

export interface ShareRun {
  /** run time, truncated to the hour, UTC: "2026-11-12T09" */
  d: string;
  /** cases scored */ c: number;
  /** refusals */ r: number;
  /** failed checks */ f: number;
  /** errors */ e: number;
  /** mean words (non-refused answers), 1 decimal */ w: number;
  /** mean latency ms, integer */ l: number;
  /** 1 if the backend fingerprint or served model changed since the previous run */ fp: 0 | 1;
}

export interface ShareFinding {
  metric: string;
  direction: "up" | "down";
  alarmRun: number;
  startRun: number | null;
  probability: number | null;
}

export interface ShareSeries {
  provider: string;
  model: string;
  suite: string;
  customSuite: boolean;
  status: "collecting-baseline" | "ok" | "drift";
  runs: ShareRun[];
  findings: ShareFinding[];
}

export interface ShareReport {
  schema: typeof SHARE_SCHEMA;
  installId: string;
  generatedAt: string;
  series: ShareSeries[];
}

/** A random id kept in the data folder so repeated shares from one install line up. */
export function installId(dataDir: string): string {
  const file = join(dataDir, "install-id");
  if (existsSync(file)) {
    const id = readFileSync(file, "utf8").trim();
    if (/^[0-9a-f-]{36}$/.test(id)) return id;
  }
  const id = randomUUID();
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(file, id + "\n", { mode: 0o600 });
  return id;
}

export function suiteLabel(suite: string): { suite: string; customSuite: boolean } {
  if (BUILTIN_SUITES.has(suite)) return { suite, customSuite: false };
  return { suite: "custom-" + createHash("sha256").update(suite).digest("hex").slice(0, 10), customSuite: true };
}

const SAFE_NAME = /^[A-Za-z0-9._:\-/]{1,80}$/;

export function buildShareReport(allRuns: RunRecord[], id: string, now = new Date()): ShareReport {
  const statuses = new Map(analyze(allRuns).map((s) => [s.series, s]));
  const groups = new Map<string, RunRecord[]>();
  for (const r of allRuns.filter((r) => r.complete && r.metrics.cases > 0)) {
    const key = `${r.provider}/${r.model} · ${r.suite}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
  }

  const series: ShareSeries[] = [];
  for (const [key, runs] of groups) {
    runs.sort((a, b) => a.at.localeCompare(b.at));
    const first = runs[0]!;
    if (!SAFE_NAME.test(first.provider) || !SAFE_NAME.test(first.model)) continue;
    const kept = runs.slice(-MAX_RUNS_PER_SERIES);
    const offset = runs.length - kept.length; // findings use indexes into the full series
    const shareRuns: ShareRun[] = kept.map((r, i) => {
      const prev = i > 0 ? kept[i - 1] : offset > 0 ? runs[offset - 1] : undefined;
      const changed = prev !== undefined && (
        r.fingerprints.some((f) => !prev.fingerprints.includes(f)) ||
        r.servedModels.some((m) => !prev.servedModels.includes(m)));
      return {
        d: r.at.slice(0, 13),
        c: r.metrics.cases, r: r.metrics.refusals, f: r.metrics.failures, e: r.metrics.errors,
        w: Math.round(r.metrics.meanWords * 10) / 10,
        l: Math.round(r.metrics.meanLatencyMs),
        fp: changed ? 1 : 0,
      };
    });
    const st = statuses.get(key);
    series.push({
      provider: first.provider,
      model: first.model,
      ...suiteLabel(first.suite),
      status: st?.status ?? "collecting-baseline",
      runs: shareRuns,
      // findings index into the full series; shift into the kept window and drop any that fall before it
      findings: (st?.findings ?? []).filter((f) => f.alarmRun - offset >= 0).map((f) => ({
        metric: f.metric,
        direction: f.direction,
        alarmRun: f.alarmRun - offset,
        startRun: f.estimatedStartRun === null || f.estimatedStartRun - offset < 0 ? null : f.estimatedStartRun - offset,
        probability: f.probability === null ? null : Math.round(f.probability * 1000) / 1000,
      })),
    });
  }
  return { schema: SHARE_SCHEMA, installId: id, generatedAt: now.toISOString().slice(0, 10), series };
}

export function writeShareReport(path: string, report: ShareReport): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(report, null, 1) + "\n", { mode: 0o600 });
}

/**
 * Turn stored canary runs into drift findings.
 *
 * For each (provider/model, suite) series and each metric:
 *   - CUSUM decides whether to ALERT. It was the most robust detector in the
 *     simulation when runs vary more than binomial (see docs/simulation.md);
 *     thresholds come from that calibration (≈ 1 false alarm per 90 days per suite,
 *     across all four metrics).
 *   - The beta-binomial posterior gives the human-readable confidence
 *     ("P(refusal rate rose by > 2 points) = 0.98").
 *   - Page's estimator (last time the CUSUM statistic was zero) dates the change.
 *     BOCPD did this poorly on sparse per-run counts, so it stays in the stats
 *     package for the simulation and dense metrics, not here.
 *   - Fingerprint / served-model changes are attached as likely causes.
 */
import { Cusum, meanSd, probShift, rateSummary } from "@tollgate/stats";
import type { RunRecord } from "./types";

// CUSUM thresholds from `npm run sim -- --family 4` (docs/simulation-per-suite.md): each of the
// 4 metrics gets a quarter of the false-alarm budget, so a whole suite stays at ≈ 1 per 90 days.
// (Per-metric calibration was rateH 5.5 / continuousH 6.5: faster, but ≈ 4 false alarms per 90 days per suite.)
export const CALIBRATED = { rateH: 10, continuousH: 12, k: 0.5, betaWindow: 6, betaDelta: 0.02 };

export interface Finding {
  series: string;
  metric: string;
  direction: "up" | "down";
  alarmRun: number;
  alarmAt: string;
  estimatedStartRun: number | null;
  estimatedStartAt: string | null;
  baseline: string;
  recent: string;
  confidence: string | null;
  /** numeric form of `confidence` for rate metrics, null for continuous ones */
  probability: number | null;
  causes: string[];
}

export interface SeriesStatus {
  series: string;
  runs: number;
  status: "collecting-baseline" | "ok" | "drift";
  findings: Finding[];
}

type MetricDef = { name: string; kind: "rate"; num: (r: RunRecord) => number } | { name: string; kind: "continuous"; val: (r: RunRecord) => number };

const METRICS: MetricDef[] = [
  { name: "refusal rate", kind: "rate", num: (r) => r.metrics.refusals },
  { name: "check failure rate", kind: "rate", num: (r) => r.metrics.failures },
  { name: "mean answer length (words)", kind: "continuous", val: (r) => r.metrics.meanWords },
  { name: "mean latency (ms)", kind: "continuous", val: (r) => r.metrics.meanLatencyMs },
];

export function analyze(allRuns: RunRecord[], baselineRuns = 20): SeriesStatus[] {
  const groups = new Map<string, RunRecord[]>();
  for (const r of allRuns.filter((r) => r.complete && r.metrics.cases > 0)) {
    const key = `${r.provider}/${r.model} · ${r.suite}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
  }

  const out: SeriesStatus[] = [];
  for (const [series, runs] of groups) {
    runs.sort((a, b) => a.at.localeCompare(b.at));
    if (runs.length < baselineRuns + 2) {
      out.push({ series, runs: runs.length, status: "collecting-baseline", findings: [] });
      continue;
    }
    const findings: Finding[] = [];
    for (const m of METRICS) {
      const f = m.kind === "rate" ? rateFinding(series, m, runs, baselineRuns) : continuousFinding(series, m, runs, baselineRuns);
      if (f) findings.push({ ...f, causes: causesNear(runs, f.estimatedStartRun ?? f.alarmRun) });
    }
    out.push({ series, runs: runs.length, status: findings.length ? "drift" : "ok", findings });
  }
  return out;
}

function rateFinding(series: string, m: Extract<MetricDef, { kind: "rate" }>, runs: RunRecord[], B: number): Omit<Finding, "causes"> | null {
  const rates = runs.map((r) => m.num(r) / r.metrics.cases);
  const { mean, sd } = meanSd(rates.slice(0, B));
  // floor the sd: a perfectly flat baseline (e.g. 0 refusals every run) would otherwise make any blip infinite
  const n = runs[0]!.metrics.cases;
  const sdFloor = Math.sqrt(Math.max(mean, 0.5 / n) * (1 - Math.max(mean, 0.5 / n)) / n);
  const cusum = new Cusum(mean, Math.max(sd, sdFloor), { k: CALIBRATED.k, h: CALIBRATED.rateH });
  // Page's estimator: the change began right after the CUSUM statistic last sat at zero
  let alarm = -1, lastZero = B - 1;
  for (let t = B; t < runs.length; t++) {
    const s = cusum.update(rates[t]!);
    if (s.alarm === "up") { alarm = t; break; }
    if (s.upper === 0) lastZero = t;
  }
  if (alarm < 0) return null;
  const start = lastZero + 1;

  const base = { successes: runs.slice(0, B).reduce((a, r) => a + m.num(r), 0), trials: runs.slice(0, B).reduce((a, r) => a + r.metrics.cases, 0) };
  const recentRuns = runs.slice(Math.max(B, alarm - CALIBRATED.betaWindow + 1), alarm + 1);
  const cur = { successes: recentRuns.reduce((a, r) => a + m.num(r), 0), trials: recentRuns.reduce((a, r) => a + r.metrics.cases, 0) };
  const p = probShift(base, cur, CALIBRATED.betaDelta, "increase");
  const pct = (c: { successes: number; trials: number }) => { const s = rateSummary(c); return `${(s.mean * 100).toFixed(1)}% (95% CI ${(s.lower * 100).toFixed(1)}–${(s.upper * 100).toFixed(1)}%)`; };
  return {
    series, metric: m.name, direction: "up", alarmRun: alarm, alarmAt: runs[alarm]!.at,
    estimatedStartRun: start, estimatedStartAt: start !== null ? runs[start]!.at : null,
    baseline: pct(base), recent: pct(cur),
    confidence: `P(rose by more than ${CALIBRATED.betaDelta * 100} points) = ${p.toFixed(3)}`,
    probability: p,
  };
}

function continuousFinding(series: string, m: Extract<MetricDef, { kind: "continuous" }>, runs: RunRecord[], B: number): Omit<Finding, "causes"> | null {
  const vals = runs.map(m.val);
  const { mean, sd } = meanSd(vals.slice(0, B));
  if (!(sd > 0)) return null;
  const cusum = new Cusum(mean, sd, { k: CALIBRATED.k, h: CALIBRATED.continuousH });
  let alarm = -1, dir: "up" | "down" = "up", lastZeroUp = B - 1, lastZeroDown = B - 1;
  for (let t = B; t < vals.length; t++) {
    const s = cusum.update(vals[t]!);
    if (s.alarm) { alarm = t; dir = s.alarm; break; }
    if (s.upper === 0) lastZeroUp = t;
    if (s.lower === 0) lastZeroDown = t;
  }
  if (alarm < 0) return null;
  const start = (dir === "up" ? lastZeroUp : lastZeroDown) + 1;
  const recent = vals.slice(Math.max(B, alarm - 5), alarm + 1);
  return {
    series, metric: m.name, direction: dir, alarmRun: alarm, alarmAt: runs[alarm]!.at,
    estimatedStartRun: start, estimatedStartAt: start !== null ? runs[start]!.at : null,
    baseline: `${mean.toFixed(1)} ± ${sd.toFixed(1)}`,
    recent: `${(recent.reduce((a, b) => a + b, 0) / recent.length).toFixed(1)}`,
    confidence: null,
    probability: null,
  };
}

function causesNear(runs: RunRecord[], around: number): string[] {
  const causes: string[] = [];
  for (let t = Math.max(1, around - 3); t <= Math.min(runs.length - 1, around + 3); t++) {
    const prev = runs[t - 1]!, cur = runs[t]!;
    const fpNew = cur.fingerprints.filter((f) => !prev.fingerprints.includes(f));
    if (fpNew.length) causes.push(`backend fingerprint changed at run ${t} (${prev.fingerprints.join(",") || "none"} → ${cur.fingerprints.join(",")})`);
    const mNew = cur.servedModels.filter((x) => !prev.servedModels.includes(x));
    if (mNew.length) causes.push(`served model changed at run ${t} (→ ${mNew.join(",")})`);
    if (JSON.stringify(prev.config) !== JSON.stringify(cur.config)) causes.push(`run config changed at run ${t}`);
  }
  return causes;
}

export function renderReport(statuses: SeriesStatus[]): string {
  const lines = ["# Canary drift report", "", `Generated ${new Date().toISOString()}`, ""];
  for (const s of statuses) {
    const badge = s.status === "drift" ? "DRIFT" : s.status === "ok" ? "ok" : `collecting baseline (${s.runs} runs)`;
    lines.push(`## ${s.series}: ${badge}`, "");
    for (const f of s.findings) {
      lines.push(`- **${f.metric} ${f.direction === "up" ? "rose" : "fell"}**: baseline ${f.baseline} → recent ${f.recent}`);
      lines.push(`  - alert at run ${f.alarmRun} (${f.alarmAt})${f.estimatedStartRun !== null ? `; change likely began at run ${f.estimatedStartRun} (${f.estimatedStartAt})` : ""}`);
      if (f.confidence) lines.push(`  - ${f.confidence}`);
      for (const c of f.causes) lines.push(`  - possible cause: ${c}`);
    }
    if (s.findings.length) lines.push("");
  }
  return lines.join("\n");
}

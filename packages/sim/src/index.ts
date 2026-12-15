/**
 * Simulation harness: how good is each drift detector, honestly?
 *
 * We generate canary-run metric streams with KNOWN change points and measure:
 *   - false alarms per 100 days when nothing changed
 *   - detection rate and median detection delay (days) when something did
 *
 * Each detector's threshold is first CALIBRATED on no-change streams to a target
 * false-alarm budget (default: ≤ 1 per 90 days), then evaluated on change
 * scenarios at that threshold. That way detectors are compared fairly at the
 * same false-alarm rate, which is what naive trackers skip.
 */
import { BetaBinomialModel, Bocpd, Cusum, meanSd, NormalGamma, probShift, Rng } from "@tollgate/stats";

export const RUNS_PER_DAY = 2;

// ---------- scenarios ----------

export type Obs = { k: number; n: number } | { x: number };

export interface Scenario {
  name: string;
  kind: "rate" | "continuous";
  description: string;
  /** index of the first changed run, or null for no change */
  changeAt: number | null;
  generate(rng: Rng, runs: number): Obs[];
}

/** Bad-event rate per run, e.g. refusals out of `n` canary cases. */
function rateScenario(name: string, description: string, opts: {
  n: number; p0: number; p1?: number; changeAt?: number; overdispersion?: number; judgeFlip?: number;
}): Scenario {
  const changeAt = opts.p1 === undefined ? null : (opts.changeAt ?? 120);
  return {
    name, kind: "rate", description, changeAt,
    generate(rng, runs) {
      const out: Obs[] = [];
      for (let t = 0; t < runs; t++) {
        let p = changeAt !== null && t >= changeAt ? opts.p1! : opts.p0;
        // Overdispersion: real runs vary more than binomial (provider load, sampling
        // nondeterminism, the same 50 prompts every time). Jitter p per run on the logit scale.
        if (opts.overdispersion) {
          const logit = Math.log(p / (1 - p)) + rng.normal(0, opts.overdispersion);
          p = 1 / (1 + Math.exp(-logit));
        }
        // A noisy LLM judge flips some verdicts, which shrinks the visible effect.
        if (opts.judgeFlip) p = p * (1 - opts.judgeFlip) + (1 - p) * opts.judgeFlip;
        out.push({ k: rng.binomial(opts.n, p), n: opts.n });
      }
      return out;
    },
  };
}

/** Continuous metric per run, e.g. mean answer length (words) across the suite. */
function continuousScenario(name: string, description: string, opts: {
  mean: number; sd: number; shiftSd?: number; changeAt?: number;
}): Scenario {
  const changeAt = opts.shiftSd === undefined ? null : (opts.changeAt ?? 120);
  return {
    name, kind: "continuous", description, changeAt,
    generate(rng, runs) {
      const out: Obs[] = [];
      for (let t = 0; t < runs; t++) {
        const shift = changeAt !== null && t >= changeAt ? opts.shiftSd! * opts.sd : 0;
        out.push({ x: rng.normal(opts.mean + shift, opts.sd) });
      }
      return out;
    },
  };
}

export const SCENARIOS: Scenario[] = [
  rateScenario("rate/none", "refusal rate 10%, 50 cases/run, no change", { n: 50, p0: 0.1 }),
  rateScenario("rate/none-overdispersed", "same, but run-to-run jitter (realistic)", { n: 50, p0: 0.1, overdispersion: 0.25 }),
  rateScenario("rate/small", "10% → 15%", { n: 50, p0: 0.1, p1: 0.15 }),
  rateScenario("rate/large", "10% → 25%", { n: 50, p0: 0.1, p1: 0.25 }),
  rateScenario("rate/low-traffic", "10% → 25% with only 10 cases/run", { n: 10, p0: 0.1, p1: 0.25 }),
  rateScenario("rate/noisy-judge", "pass 90% → 80% seen through a judge that flips 10% of verdicts", { n: 50, p0: 0.1, p1: 0.2, judgeFlip: 0.1 }),
  rateScenario("rate/small-overdispersed", "10% → 15% with run-to-run jitter", { n: 50, p0: 0.1, p1: 0.15, overdispersion: 0.25 }),
  continuousScenario("length/none", "mean length 120 words, run sd 6, no change", { mean: 120, sd: 6 }),
  continuousScenario("length/0.5sd", "shift of 3 words (0.5 sd)", { mean: 120, sd: 6, shiftSd: 0.5 }),
  continuousScenario("length/1sd", "shift of 6 words (1 sd)", { mean: 120, sd: 6, shiftSd: 1 }),
  continuousScenario("length/2sd", "shift of 12 words (2 sd)", { mean: 120, sd: 6, shiftSd: 2 }),
];

// ---------- detectors ----------

export interface Detector {
  name: string;
  kind: "rate" | "continuous";
  /** thresholds to search during calibration, from most to least sensitive */
  thresholds: number[];
  /** alarm run indices (after the baseline period) for a given threshold */
  alarms(obs: Obs[], baselineRuns: number, threshold: number): number[];
}

const isRate = (o: Obs): o is { k: number; n: number } => "k" in o;

/** turn a statistic series into alarms, suppressing repeats for `cooldown` runs */
function thresholdAlarms(stat: (number | null)[], threshold: number, cooldown: number): number[] {
  const out: number[] = [];
  let last = -Infinity;
  stat.forEach((s, t) => {
    if (s !== null && s > threshold && t - last > cooldown) { out.push(t); last = t; }
  });
  return out;
}

// statistic series are threshold-independent, so cache them per observation array
const cache = new WeakMap<Obs[], Map<string, (number | null)[]>>();
function cached(obs: Obs[], key: string, compute: () => (number | null)[]) {
  let m = cache.get(obs);
  if (!m) { m = new Map(); cache.set(obs, m); }
  let v = m.get(key);
  if (!v) { v = compute(); m.set(key, v); }
  return v;
}

/** What naive trackers do: test each run against the baseline at a fixed p-value. */
const naiveRate: Detector = {
  name: "naive z-test per run", kind: "rate",
  thresholds: [1.64, 1.96, 2.33, 2.58, 3.09, 3.29, 3.72],
  alarms(obs, B, z) {
    const stat = cached(obs, "naiveRate", () => {
      const base = obs.slice(0, B) as { k: number; n: number }[];
      const p0 = base.reduce((a, o) => a + o.k, 0) / base.reduce((a, o) => a + o.n, 0);
      return obs.map((o, t) => {
        if (t < B || !isRate(o)) return null;
        return (o.k / o.n - p0) / Math.sqrt((p0 * (1 - p0)) / o.n);
      });
    });
    return thresholdAlarms(stat, z, 0);
  },
};

/** Bayesian: pooled baseline vs a rolling window of recent runs. */
function betaWindow(window: number, delta: number): Detector {
  return {
    name: `beta-binomial window=${window} δ=${delta}`, kind: "rate",
    thresholds: [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.99, 0.995, 0.999, 0.9999, 0.99999],
    alarms(obs, B, thr) {
      const stat = cached(obs, `beta${window}/${delta}`, () => {
        const base = obs.slice(0, B) as { k: number; n: number }[];
        const baseline = { successes: base.reduce((a, o) => a + o.k, 0), trials: base.reduce((a, o) => a + o.n, 0) };
        return obs.map((_, t) => {
          if (t < B + window - 1) return null;
          const recent = obs.slice(t - window + 1, t + 1) as { k: number; n: number }[];
          const current = { successes: recent.reduce((a, o) => a + o.k, 0), trials: recent.reduce((a, o) => a + o.n, 0) };
          return probShift(baseline, current, delta, "increase", undefined, 200);
        });
      });
      return thresholdAlarms(stat, thr, window);
    },
  };
}

/** CUSUM on the per-run value, standardized with the baseline's EMPIRICAL sd. */
function cusum(kind: "rate" | "continuous", k = 0.5): Detector {
  return {
    name: `CUSUM k=${k}`, kind,
    thresholds: [2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 10, 12, 15],
    alarms(obs, B, h) {
      const vals = obs.map((o) => (isRate(o) ? o.k / o.n : o.x));
      const { mean, sd } = meanSd(vals.slice(0, B));
      const c = new Cusum(mean, Math.max(sd, 1e-9), { k, h });
      const out: number[] = [];
      for (let t = B; t < vals.length; t++) {
        const step = c.update(vals[t]!);
        // rates: only "got worse" (up) counts; lengths: either direction is a behavior change
        if (step.alarm && (kind === "continuous" || step.alarm === "up")) out.push(t);
      }
      return out;
    },
  };
}

function bocpd(kind: "rate" | "continuous"): Detector {
  return {
    name: "BOCPD", kind,
    thresholds: [0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.99],
    alarms(obs, B, thr) {
      const stat = cached(obs, `bocpd-${kind}`, () => {
        if (kind === "rate") {
          const det = new Bocpd(new BetaBinomialModel(), { lambda: 400, window: 6, threshold: 2, warmup: 0 });
          return obs.map((o, t) => { const s = det.update(o as { k: number; n: number }); return t < B ? null : s.recentChangeProb; });
        }
        // standardize with the baseline so the Normal-Gamma prior (0, 1) is sensible
        const vals = obs.map((o) => (o as { x: number }).x);
        const { mean, sd } = meanSd(vals.slice(0, B));
        const det = new Bocpd(new NormalGamma({ mu: 0, kappa: 1, alpha: 2, beta: 2 }), { lambda: 400, window: 6, threshold: 2, warmup: 0 });
        return vals.map((x, t) => { const s = det.update((x - mean) / sd); return t < B ? null : s.recentChangeProb; });
      });
      return thresholdAlarms(stat, thr, 6);
    },
  };
}

const naiveContinuous: Detector = {
  name: "naive z-test per run", kind: "continuous",
  thresholds: [1.64, 1.96, 2.33, 2.58, 3.09, 3.29, 3.72],
  alarms(obs, B, z) {
    const stat = cached(obs, "naiveCont", () => {
      const vals = obs.map((o) => (o as { x: number }).x);
      const { mean, sd } = meanSd(vals.slice(0, B));
      return vals.map((x, t) => (t < B ? null : Math.abs(x - mean) / sd));
    });
    return thresholdAlarms(stat, z, 0);
  },
};

export const DETECTORS: Detector[] = [
  naiveRate, betaWindow(6, 0.02), cusum("rate"), bocpd("rate"),
  naiveContinuous, cusum("continuous"), bocpd("continuous"),
];

// ---------- evaluation ----------

export interface SimConfig {
  reps: number;
  runs: number;           // total runs per stream (2/day)
  baselineRuns: number;   // runs used to estimate the baseline
  maxDelayRuns: number;   // a detection later than this counts as a miss
  targetFalseAlarmsPer100Days: number;
  /**
   * How many metrics share the false-alarm budget. Each canary suite watches 4 metrics, and
   * any one of them alarming is an alert for the suite, so each metric gets target / familySize
   * (Bonferroni on the alarm rate; conservative, because the metrics are correlated).
   */
  familySize: number;
  seed: number;
}

export const DEFAULT_CONFIG: SimConfig = {
  reps: 300, runs: 200, baselineRuns: 20, maxDelayRuns: 40,
  targetFalseAlarmsPer100Days: 100 / 90, familySize: 1, seed: 1234,
};

export interface Row {
  detector: string;
  scenario: string;
  threshold: number;
  falseAlarmsPer100Days: number;
  detectionRate: number | null;
  medianDelayDays: number | null;
}

function streams(s: Scenario, cfg: SimConfig): Obs[][] {
  // seed depends only on scenario + rep, so every detector sees identical data
  return Array.from({ length: cfg.reps }, (_, r) => s.generate(new Rng(cfg.seed + 7919 * r + hash(s.name)), cfg.runs));
}

function evaluate(d: Detector, s: Scenario, data: Obs[][], thr: number, cfg: SimConfig): Row {
  let falseAlarms = 0, monitoredRuns = 0, detected = 0;
  const delays: number[] = [];
  for (const obs of data) {
    const alarms = d.alarms(obs, cfg.baselineRuns, thr);
    const end = s.changeAt ?? cfg.runs;
    falseAlarms += alarms.filter((t) => t < end).length;
    monitoredRuns += end - cfg.baselineRuns;
    if (s.changeAt !== null) {
      const hit = alarms.find((t) => t >= s.changeAt! && t < s.changeAt! + cfg.maxDelayRuns);
      if (hit !== undefined) { detected++; delays.push((hit - s.changeAt + 1) / RUNS_PER_DAY); }
    }
  }
  delays.sort((a, b) => a - b);
  return {
    detector: d.name, scenario: s.name, threshold: thr,
    falseAlarmsPer100Days: (falseAlarms / monitoredRuns) * 100 * RUNS_PER_DAY,
    detectionRate: s.changeAt === null ? null : detected / data.length,
    medianDelayDays: delays.length ? delays[Math.floor(delays.length / 2)]! : null,
  };
}

/** Most sensitive threshold whose false-alarm rate on the null scenario meets the target. */
export function calibrate(d: Detector, nullScenario: Scenario, cfg: SimConfig) {
  const data = streams(nullScenario, cfg);
  const tried: Row[] = [];
  for (const thr of d.thresholds) {
    const row = evaluate(d, nullScenario, data, thr, cfg);
    tried.push(row);
    if (row.falseAlarmsPer100Days <= cfg.targetFalseAlarmsPer100Days / cfg.familySize) return { threshold: thr, tried };
  }
  return { threshold: d.thresholds[d.thresholds.length - 1]!, tried };
}

export function runAll(cfg: SimConfig = DEFAULT_CONFIG) {
  const results: { detector: string; kind: string; threshold: number; naiveDefault?: Row; rows: Row[] }[] = [];
  const dataCache = new Map<string, Obs[][]>();
  const dataFor = (s: Scenario) => {
    let v = dataCache.get(s.name);
    if (!v) { v = streams(s, cfg); dataCache.set(s.name, v); }
    return v;
  };
  for (const d of DETECTORS) {
    const nullScenario = SCENARIOS.find((s) => s.kind === d.kind && s.name.endsWith("/none"))!;
    const { threshold } = calibrate(d, nullScenario, cfg);
    const rows = SCENARIOS.filter((s) => s.kind === d.kind).map((s) => evaluate(d, s, dataFor(s), threshold, cfg));
    // what you'd get with the textbook p < 0.05 threshold (no calibration)
    const naiveDefault = d.name.startsWith("naive") ? evaluate(d, nullScenario, dataFor(nullScenario), 1.96, cfg) : undefined;
    results.push({ detector: d.name, kind: d.kind, threshold, naiveDefault, rows });
  }
  return results;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

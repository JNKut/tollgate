import { describe, expect, it } from "vitest";
import {
  benjaminiHochberg, BetaBinomialModel, betaCdf, Bocpd, Cusum, logBeta, logGamma,
  NormalGamma, probShift, rateSummary, Rng,
} from "../src";

describe("special functions", () => {
  it("logGamma matches known values", () => {
    expect(logGamma(5)).toBeCloseTo(Math.log(24), 10);
    expect(logGamma(0.5)).toBeCloseTo(0.5 * Math.log(Math.PI), 10);
    expect(logGamma(100)).toBeCloseTo(359.13420536957540, 8);
  });

  it("betaCdf matches the binomial identity I_x(a, n-a+1) = P(Bin(n,x) >= a)", () => {
    // P(Bin(4, 0.4) >= 2) = 1 - 0.6^4 - 4*0.4*0.6^3 = 0.5248
    expect(betaCdf(0.4, 2, 3)).toBeCloseTo(0.5248, 10);
    expect(betaCdf(0.3, 1, 1)).toBeCloseTo(0.3, 12);
    expect(betaCdf(0.5, 7, 7)).toBeCloseTo(0.5, 10);
  });
});

describe("probShift (Bayesian rate comparison)", () => {
  // Evan Miller's closed form for P(p_B > p_A) with Beta posteriors (integer alpha_B)
  function closedForm(aA: number, bA: number, aB: number, bB: number): number {
    let total = 0;
    for (let i = 0; i < aB; i++) {
      total += Math.exp(logBeta(aA + i, bA + bB) - Math.log(bB + i) - logBeta(1 + i, bB) - logBeta(aA, bA));
    }
    return total;
  }

  it("agrees with the closed form when delta = 0", () => {
    const base = { successes: 12, trials: 100 }, cur = { successes: 21, trials: 100 };
    const exact = closedForm(1 + 12, 1 + 88, 1 + 21, 1 + 79);
    expect(probShift(base, cur, 0, "increase")).toBeCloseTo(exact, 5);
  });

  it("is 0.5 for identical data and ~1 for a large shift", () => {
    const same = { successes: 10, trials: 100 };
    expect(probShift(same, same)).toBeCloseTo(0.5, 4);
    expect(probShift({ successes: 10, trials: 1000 }, { successes: 100, trials: 1000 })).toBeGreaterThan(0.999);
  });

  it("stays uncertain with little data (no crying wolf on small apps)", () => {
    // 1/10 -> 3/10 looks like a tripling, but with 10 samples it is weak evidence
    const p = probShift({ successes: 1, trials: 10 }, { successes: 3, trials: 10 }, 0.05);
    expect(p).toBeGreaterThan(0.5);
    expect(p).toBeLessThan(0.9);
  });

  it("handles 'decrease' for good rates and respects delta", () => {
    const base = { successes: 90, trials: 100 }, cur = { successes: 75, trials: 100 };
    const p0 = probShift(base, cur, 0, "decrease");
    const p10 = probShift(base, cur, 0.1, "decrease");
    expect(p0).toBeGreaterThan(0.99);
    expect(p10).toBeLessThan(p0);
  });

  it("rateSummary gives a sensible interval", () => {
    const s = rateSummary({ successes: 50, trials: 100 });
    expect(s.mean).toBeCloseTo(0.5, 6);
    expect(s.lower).toBeGreaterThan(0.39);
    expect(s.upper).toBeLessThan(0.61);
  });
});

describe("CUSUM", () => {
  it("rarely alarms on in-control data and quickly alarms on a 2-sigma shift", () => {
    const rng = new Rng(7);
    const c = new Cusum(0, 1, { k: 0.5, h: 5 });
    let falseAlarms = 0;
    for (let t = 0; t < 200; t++) if (c.update(rng.normal()).alarm) falseAlarms++;
    expect(falseAlarms).toBeLessThanOrEqual(1);
    c.reset();
    let delay = -1;
    for (let t = 0; t < 50; t++) {
      if (c.update(rng.normal(2, 1)).alarm === "up") { delay = t + 1; break; }
    }
    expect(delay).toBeGreaterThan(0);
    expect(delay).toBeLessThanOrEqual(10);
  });
});

describe("BOCPD", () => {
  it("finds a planted mean shift in a continuous series and dates it", () => {
    const rng = new Rng(3);
    const det = new Bocpd(new NormalGamma({ mu: 0, kappa: 1, alpha: 1, beta: 1 }), { lambda: 100, window: 5, threshold: 0.8 });
    const alarms: { t: number; map: number }[] = [];
    for (let t = 1; t <= 200; t++) {
      const step = det.update(rng.normal(t <= 100 ? 0 : 3, 1));
      if (step.alarm) alarms.push({ t, map: step.mapRunLength });
    }
    expect(alarms.filter((a) => a.t <= 100)).toHaveLength(0);
    const first = alarms.find((a) => a.t > 100)!;
    expect(first.t).toBeLessThanOrEqual(106);
    expect(first.t - first.map).toBeGreaterThanOrEqual(99); // dates the change near t=100
    expect(first.t - first.map).toBeLessThanOrEqual(102);
  });

  it("finds a rate change in binomial counts (refusals out of 50 cases per run)", () => {
    const rng = new Rng(11);
    const det = new Bocpd(new BetaBinomialModel(), { lambda: 100, window: 5, threshold: 0.8 });
    let first = -1;
    for (let t = 1; t <= 200; t++) {
      const p = t <= 100 ? 0.1 : 0.3;
      if (det.update({ k: rng.binomial(50, p), n: 50 }).alarm && first < 0) first = t;
    }
    expect(first).toBeGreaterThan(100);
    expect(first).toBeLessThanOrEqual(106);
  });
});

describe("Benjamini-Hochberg", () => {
  it("matches a hand-computed example", () => {
    const { adjusted, reject } = benjaminiHochberg([0.01, 0.04, 0.03, 0.005], 0.05);
    expect(adjusted.map((a) => +a.toFixed(4))).toEqual([0.02, 0.04, 0.04, 0.02]);
    expect(reject).toEqual([true, true, true, true]);
    expect(benjaminiHochberg([0.01, 0.2, 0.5], 0.05).reject).toEqual([true, false, false]);
  });
});

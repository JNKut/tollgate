/**
 * Bayesian comparison of two rates (refusal rate, groundedness pass rate, ...).
 *
 * With a Beta(α0, β0) prior and binomial data, each rate's posterior is
 * Beta(α0 + successes, β0 + failures). We want
 *
 *     P(p_current > p_baseline + δ)      ("got worse by more than δ", for bad-event rates)
 *
 * which is  ∫ f_base(x) · (1 − F_cur(x + δ)) dx. We integrate numerically with
 * Simpson's rule on a fine grid instead of Monte Carlo, so the answer is
 * deterministic and testable.
 *
 * Why this suits small apps: with little data both posteriors are wide and
 * the probability stays near 0.5, so the detector stays quiet instead of
 * crying wolf.
 */
import { betaCdf, betaPdf } from "./special";

export interface Counts {
  successes: number; // number of "events" (e.g. refusals, or passes)
  trials: number;
}

export interface BetaPrior {
  alpha: number;
  beta: number;
}

export const UNIFORM: BetaPrior = { alpha: 1, beta: 1 };

/**
 * Probability that the current rate exceeds the baseline rate by more than `delta`.
 * For "good" rates (pass rate) call with direction "decrease".
 */
export function probShift(
  baseline: Counts,
  current: Counts,
  delta = 0,
  direction: "increase" | "decrease" = "increase",
  prior: BetaPrior = UNIFORM,
  gridSize = 2000,
): number {
  const a0 = prior.alpha + baseline.successes, b0 = prior.beta + baseline.trials - baseline.successes;
  const a1 = prior.alpha + current.successes, b1 = prior.beta + current.trials - current.successes;

  // tail(x) = P(p_cur beyond x shifted by delta in the "worse" direction)
  const tail = direction === "increase"
    ? (x: number) => 1 - betaCdf(Math.min(1, x + delta), a1, b1)
    : (x: number) => betaCdf(Math.max(0, x - delta), a1, b1);

  // Simpson's rule over where the baseline posterior actually has mass
  // (mean ± 12 sd). With lots of data the posterior is a narrow spike, and a
  // uniform grid over (0, 1) would put only a few points on it.
  const mean0 = a0 / (a0 + b0);
  const sd0 = Math.sqrt((a0 * b0) / ((a0 + b0) ** 2 * (a0 + b0 + 1)));
  const lo = Math.max(0, mean0 - 12 * sd0), hi = Math.min(1, mean0 + 12 * sd0);
  const n = gridSize % 2 === 0 ? gridSize : gridSize + 1;
  const h = (hi - lo) / n;
  let sum = 0;
  for (let i = 0; i <= n; i++) {
    const x = Math.min(Math.max(lo + i * h, 1e-12), 1 - 1e-12);
    const w = i === 0 || i === n ? 1 : i % 2 === 1 ? 4 : 2;
    sum += w * betaPdf(x, a0, b0) * tail(x);
  }
  return Math.min(1, Math.max(0, (sum * h) / 3));
}

/** Posterior mean and a central credible interval for a rate. */
export function rateSummary(c: Counts, level = 0.95, prior: BetaPrior = UNIFORM) {
  const a = prior.alpha + c.successes, b = prior.beta + c.trials - c.successes;
  const q = (p: number) => {
    let lo = 0, hi = 1;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (betaCdf(mid, a, b) < p) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  };
  return { mean: a / (a + b), lower: q((1 - level) / 2), upper: q(1 - (1 - level) / 2) };
}

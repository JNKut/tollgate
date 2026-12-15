/**
 * Bayesian Online Change-Point Detection (Adams & MacKay, 2007).
 *
 * Maintains a posterior over the "run length" rₜ = steps since the last change.
 * Each step:
 *   growth:      P(rₜ = r+1) ∝ P(rₜ₋₁ = r) · π_r(xₜ) · (1 − H)
 *   change:      P(rₜ = 0)   ∝ Σ_r P(rₜ₋₁ = r) · π_r(xₜ) · H
 * where π_r is the posterior predictive of xₜ given the last r observations
 * (conjugate model, so it's closed-form) and H is the constant hazard 1/λ.
 *
 * Detection statistic: P(rₜ < w), the probability that a change happened within
 * the last w steps. Once the data actually supports a change, this jumps toward 1.
 * We also report the MAP run length, which dates the change ("about 6 runs ago").
 *
 * Two conjugate models are provided:
 *   - NormalGamma: continuous metrics (length, latency); Student-t predictive
 *   - BetaBinomial: k events out of n trials per run (refusals out of 50 cases)
 */
import { betaBinomialLogPmf, studentTLogPdf } from "./special";

export interface ConjugateModel<X> {
  /** log predictive density of x for every current run-length hypothesis */
  logPredictive(x: X): number[];
  /** posterior update: shift hypotheses, prepend the prior for r = 0 */
  update(x: X): void;
  /** drop hypotheses beyond index `keep` (for truncation) */
  truncate(keep: number): void;
}

export class NormalGamma implements ConjugateModel<number> {
  private mu: number[]; private kappa: number[]; private alpha: number[]; private beta: number[];
  constructor(private readonly prior = { mu: 0, kappa: 1, alpha: 1, beta: 1 }) {
    this.mu = [prior.mu]; this.kappa = [prior.kappa]; this.alpha = [prior.alpha]; this.beta = [prior.beta];
  }
  logPredictive(x: number): number[] {
    return this.mu.map((mu, i) => {
      const k = this.kappa[i]!, a = this.alpha[i]!, b = this.beta[i]!;
      return studentTLogPdf(x, 2 * a, mu, Math.sqrt((b * (k + 1)) / (a * k)));
    });
  }
  update(x: number): void {
    const mu = [this.prior.mu], kappa = [this.prior.kappa], alpha = [this.prior.alpha], beta = [this.prior.beta];
    for (let i = 0; i < this.mu.length; i++) {
      const m = this.mu[i]!, k = this.kappa[i]!, a = this.alpha[i]!, b = this.beta[i]!;
      mu.push((k * m + x) / (k + 1));
      kappa.push(k + 1);
      alpha.push(a + 0.5);
      beta.push(b + (k * (x - m) ** 2) / (2 * (k + 1)));
    }
    this.mu = mu; this.kappa = kappa; this.alpha = alpha; this.beta = beta;
  }
  truncate(keep: number): void {
    this.mu.length = Math.min(this.mu.length, keep); this.kappa.length = Math.min(this.kappa.length, keep);
    this.alpha.length = Math.min(this.alpha.length, keep); this.beta.length = Math.min(this.beta.length, keep);
  }
}

export interface BinomialObs { k: number; n: number }

export class BetaBinomialModel implements ConjugateModel<BinomialObs> {
  private a: number[]; private b: number[];
  constructor(private readonly prior = { alpha: 1, beta: 1 }) {
    this.a = [prior.alpha]; this.b = [prior.beta];
  }
  logPredictive(x: BinomialObs): number[] {
    return this.a.map((a, i) => betaBinomialLogPmf(x.k, x.n, a, this.b[i]!));
  }
  update(x: BinomialObs): void {
    const a = [this.prior.alpha], b = [this.prior.beta];
    for (let i = 0; i < this.a.length; i++) { a.push(this.a[i]! + x.k); b.push(this.b[i]! + x.n - x.k); }
    this.a = a; this.b = b;
  }
  truncate(keep: number): void {
    this.a.length = Math.min(this.a.length, keep); this.b.length = Math.min(this.b.length, keep);
  }
}

export interface BocpdStep {
  t: number;
  /** P(change within the last `window` steps) */
  recentChangeProb: number;
  /** most probable run length */
  mapRunLength: number;
  alarm: boolean;
}

export interface BocpdOptions {
  /** expected steps between changes (hazard = 1/lambda) */
  lambda?: number;
  /** window for the recent-change probability */
  window?: number;
  /** alarm threshold on recentChangeProb */
  threshold?: number;
  /** cap on tracked run lengths (keeps it O(maxRunLength) per step) */
  maxRunLength?: number;
  /** don't alarm before this many observations */
  warmup?: number;
}

export class Bocpd<X> {
  private logR: number[] = [0]; // log P(r_t = i)
  private t = 0;
  private readonly hazard: number;
  private readonly window: number;
  private readonly threshold: number;
  private readonly maxRunLength: number;
  private readonly warmup: number;
  private lastAlarmT = -Infinity;

  constructor(private readonly model: ConjugateModel<X>, opts: BocpdOptions = {}) {
    this.hazard = 1 / (opts.lambda ?? 200);
    this.window = opts.window ?? 5;
    this.threshold = opts.threshold ?? 0.9;
    this.maxRunLength = opts.maxRunLength ?? 400;
    this.warmup = opts.warmup ?? 10;
  }

  update(x: X): BocpdStep {
    this.t++;
    const logPred = this.model.logPredictive(x);
    const logH = Math.log(this.hazard), log1mH = Math.log(1 - this.hazard);
    const growth = this.logR.map((lr, i) => lr + logPred[i]! + log1mH);
    const change = logSumExp(this.logR.map((lr, i) => lr + logPred[i]! + logH));
    let next = [change, ...growth];
    const norm = logSumExp(next);
    next = next.map((v) => v - norm);
    this.model.update(x);
    if (next.length > this.maxRunLength) {
      next.length = this.maxRunLength;
      this.model.truncate(this.maxRunLength);
      const renorm = logSumExp(next);
      next = next.map((v) => v - renorm);
    }
    this.logR = next;

    // P(r_t < window), excluding r_t = 0 itself: with a constant hazard,
    // P(r_t = 0) always equals H and carries no information.
    let recent = 0;
    for (let i = 1; i < Math.min(this.window, next.length); i++) recent += Math.exp(next[i]!);
    let map = 0;
    for (let i = 1; i < next.length; i++) if (next[i]! > next[map]!) map = i;

    // one alarm per change: suppress repeats while the same change is still "recent"
    const alarm = this.t > this.warmup && recent > this.threshold && this.t - this.lastAlarmT > this.window;
    if (alarm) this.lastAlarmT = this.t;
    return { t: this.t, recentChangeProb: recent, mapRunLength: map, alarm };
  }
}

function logSumExp(xs: number[]): number {
  let m = -Infinity;
  for (const x of xs) if (x > m) m = x;
  if (m === -Infinity) return -Infinity;
  let s = 0;
  for (const x of xs) s += Math.exp(x - m);
  return m + Math.log(s);
}

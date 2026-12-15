/**
 * Two-sided tabular CUSUM (Page, 1954) for a continuous metric such as mean
 * answer length per canary run.
 *
 * Values are standardized against a baseline (mean μ0, sd σ0). Then
 *   S⁺ₜ = max(0, S⁺ₜ₋₁ + zₜ − k)    accumulates evidence of an upward shift
 *   S⁻ₜ = max(0, S⁻ₜ₋₁ − zₜ − k)    accumulates evidence of a downward shift
 * and an alarm fires when either crosses h.
 *
 * k ≈ half the shift (in σ units) you care about detecting; h trades false
 * alarms against detection delay. The classic k=0.5, h=5 is only a starting
 * point: the simulation harness calibrates h to a target false-alarm rate,
 * because the baseline μ0/σ0 are themselves estimated from limited data.
 */

export interface CusumOptions {
  k?: number;
  h?: number;
}

export interface CusumStep {
  z: number;
  upper: number;
  lower: number;
  alarm: "up" | "down" | null;
}

export class Cusum {
  readonly k: number;
  readonly h: number;
  private upper = 0;
  private lower = 0;

  constructor(private readonly mean: number, private readonly sd: number, opts: CusumOptions = {}) {
    if (!(sd > 0)) throw new Error("Cusum needs a positive baseline standard deviation");
    this.k = opts.k ?? 0.5;
    this.h = opts.h ?? 5;
  }

  static fromBaseline(values: number[], opts: CusumOptions = {}): Cusum {
    const { mean, sd } = meanSd(values);
    return new Cusum(mean, sd, opts);
  }

  update(x: number): CusumStep {
    const z = (x - this.mean) / this.sd;
    this.upper = Math.max(0, this.upper + z - this.k);
    this.lower = Math.max(0, this.lower - z - this.k);
    let alarm: CusumStep["alarm"] = null;
    if (this.upper > this.h) alarm = "up";
    else if (this.lower > this.h) alarm = "down";
    const step = { z, upper: this.upper, lower: this.lower, alarm };
    if (alarm) this.reset();
    return step;
  }

  reset(): void {
    this.upper = 0;
    this.lower = 0;
  }
}

export function meanSd(values: number[]): { mean: number; sd: number } {
  const n = values.length;
  if (n < 2) throw new Error("need at least 2 baseline values");
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  return { mean, sd: Math.sqrt(variance) };
}

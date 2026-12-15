import type { Features, Outcome } from "./modelfit.mjs";
type Row = { p: number; y: number };
export type Predictor = { add(o: Outcome): void; p(o: Outcome): number };
export type EvalResult = {
  n: number; base: number | null; logLoss: number | null; brier: number | null;
  flagged: number; right: number; precision: number | null; recall: number | null;
  bins: { range: string; n: number; meanP: number | null; actual: number | null }[];
  rows: Row[];
};
export const NAMES: string[];
export function vectorize(o: { features: Features; context?: number; gap?: number | null; prevSmall?: boolean | null }): number[];
export function priorWeights(): number[];
export function predict(w: number[], x: number[]): number;
export function fitLogistic(outcomes: Pick<Outcome, "features" | "small" | "context" | "gap" | "prevSmall">[], o?: { prior?: number[]; lambda?: number; iters?: number; rate?: number; w0?: number[] | null }): number[];
export function packModel(w: number[], n: number): { names: string[]; w: number[]; n: number };
export function unpackModel(m: unknown): number[] | null;
export const PREDICTORS: {
  rules(): Predictor;
  table(): Predictor;
  logistic(o?: { lambda?: number; refitEvery?: number }): Predictor;
};
export function evaluate(outcomes: Outcome[], o?: { predictors?: Record<string, Predictor>; threshold?: number; warmup?: number }): Record<string, EvalResult>;
export function compare(a: EvalResult, b: EvalResult, o?: { rounds?: number; seed?: number }): { n: number; mean: number; wins: number; lo: number; hi: number } | null;
export function baselineLogLoss(base: number | null): number;

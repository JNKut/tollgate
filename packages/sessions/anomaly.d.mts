import type { Outcome } from "./modelfit.mjs";
import type { Parsed } from "./src/core.mjs";
export type CallBaseline = { n: number; medLog: number; scale: number; medCtx: number; medUsd: number };
export type SessionCheck = {
  shift: { ratio: number; cause: "cache" | "context" | "model" | "other"; text: string } | null;
  misses: { count: number; usd: number };
};
export function callBaseline(outcomes: Outcome[]): CallBaseline | null;
export function sessionCheck(parsed: Parsed, baseline: CallBaseline | null | undefined): SessionCheck;

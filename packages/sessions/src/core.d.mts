export interface Price { input: number; output: number; cacheRead: number; write5m: number; write1h: number }
export interface Call {
  id: string; ts: number; model: string; sidechain: boolean;
  /** cache lifetime in ms (300 000 or 3 600 000) */
  ttl: number;
  input: number; read: number; w5m: number; w1h: number; output: number; thinking: number;
  /** tokens sent this turn: input + cache read + cache write */
  context: number;
  /** tool calls in this message, and how many of them start a subagent (Agent/Task) */
  tools: number; agents: number;
}
export interface Prompt { ts: number; text: string }
export interface Compaction { ts: number; trigger: string; pre: number; post: number }
export interface CostState { totalUsd: number; modelUsage: Record<string, { costUSD?: number }> }
export interface Parsed {
  sessionId: string | null; cwd: string | null; title: string | null; costState: CostState | null;
  /** which app wrote it: "cli", "claude-desktop", "local-agent" (Cowork), ... */
  entrypoint: string | null;
  calls: Call[]; prompts: Prompt[]; compactions: Compaction[];
}
/** "Terminal" | "Desktop app" | "Cowork" | "Claude Code" (other entrypoints) | null (unknown) */
export function appName(entrypoint: string | null | undefined): string | null;
export interface CostParts { priced: boolean; input: number; cacheRead: number; cacheWrite: number; output: number; total: number }
export interface Miss { call: Call; gapMs: number; cause: "idle" | "compaction" | "other"; rewritten: number; excessUsd: number }
export interface WhatIf { threshold: number; resets: number; savedUsd: number; resetCostUsd: number; netUsd: number }
export type Live =
  | { empty: true; sessionUsd: number }
  | {
      empty: false; model: string; context: number; sessionUsd: number; promptUsd: number;
      nextWarmUsd: number | null; nextColdUsd: number | null;
      cacheExpiresAt: number; cacheWarm: boolean; lastMiss: Miss | null;
      /** set when the session was compacted after its last model call; `context` is then `post` */
      compacted: { pre: number; post: number } | null;
    };

export const PRICES: Record<string, { input: number; output: number; cacheRead: number; long?: { above: number; input: number; output: number; cacheRead: number } }>;
export function normalizeModel(id: string): string;
export function priceFor(model: string, context?: number): Price | null;
export function callCost(c: Call): CostParts;
export function parseTranscript(text: string): Parsed;
export function findMisses(calls: Call[], compactions?: Compaction[]): Miss[];
export function compactionWhatIf(calls: Call[], threshold: number, resetTo?: number, summaryTokens?: number): WhatIf;
export function liveStatus(parsed: Parsed, now?: number): Live;
export interface Advice { kind: "cold" | "rebuilt" | "big"; text: string }
export function fmtUsd(x: number | null | undefined): string;
export function fmtK(n: number): string;
export function advice(s: Live, ctxWarn?: number): Advice | null;

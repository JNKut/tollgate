import type { Advice } from "./runs.mjs";

export const CARDS_FILE: string;
export const REREAD_MIN: number;
export const RETRY_MIN: number;
export const POLL_MIN: number;
export const BIG_REPORT_TOKENS: number;
export const BIG_CONTEXT: number;
export const LOW_CACHE: number;
export const FIT_MIN_RUNS: number;
export const FIT_READONLY_SHARE: number;
export const FIT_DECLINES_STOP: number;
export const HISTORY_MS: number;
export const CALIB_FRESH_MS: number;
export const LIMIT_FRESH: number;
export const MAX_AT_ONCE: number;
export const DEFAULT_AGENT_USD: number;

export type Flag = { kind: "reread" | "retry" | "poll" | "bigreport" | "bigcontext" | "lowcache"; text: string };
export type Grade = "good" | "fair" | "poor";
export type Profile = {
  calls: { ts: number; model: string; input: number; read: number; w5m: number; w1h: number; created: number; output: number; context: number }[];
  uses: { id: string; name: string; input: Record<string, any>; ts: number; result: { error: boolean; chars: number } | null }[];
  prompt: string | null; lastText: string; t0: number | null; t1: number | null;
};
export type Card = {
  model: string | null; requests: number; usd: number; haikuUsd: number;
  tokens: { input: number; cacheWrite: number; cacheRead: number; output: number };
  cacheShare: number; startCtx: number; peakCtx: number; durationMs: number | null; toolCalls: number; tools: Record<string, number>;
  readOnly: boolean; resultTokens: number; files: string[]; flags: Flag[]; fit: { model: "haiku"; usd: number; saves: number } | null; grade: Grade; why: string;
};
export type CardRecord = {
  v: 1; t: number; kind: "card"; agent: string; session: string; project: string; type: string; model: string | null; requests: number;
  usd: number | null; haikuUsd: number | null; durationMs: number | null; readOnly: boolean; grade: Grade; flags: Flag["kind"][];
  cacheShare: number | null; peakCtx: number; resultTokens: number;
};
export type Settings = { models: boolean; brief: boolean; fold: boolean };
export type Sibling = { agent: string; type: string; t: number; session?: string; prompt: string; files: string[] };
export type Fit = { suggest: boolean; why: string; estUsd?: number | null; estHaikuUsd?: number | null };
export type SuggestionHistory = { suggested: number; accepted: number; declined: number; declinedHere: number; hurt: number };
export type Capacity = { more: number; perAgentPct: number; pace?: boolean };
export type LaunchAdvice = {
  verdict: "alongside" | "fold" | "wait" | "too-many"; ask: boolean; suggest: "haiku" | null; overlapWith: string | null; shared: string[];
  lines: string[]; head: string; note: string; capacity: number | null;
};

export function readTranscript(path: string): string | null;
export function subagentTranscript(parentTranscript: unknown, agentId: unknown): string | null;
export function readMeta(transcriptPath: string): Record<string, any> | null;
/** True when every part of a Bash command (split on &&, ||, ;, |) is a read command or a `cd`, and nothing in it writes. */
export function readOnlyBash(command: unknown): boolean;
export function profileTranscript(text: string): Profile;
export function agentCard(p: Profile): Card;
export function cardRecord(card: Card, ids: { agent: string; session: string; project: string; type: string }): Omit<CardRecord, "v" | "t">;
export function readCards(dataDir: string): CardRecord[];
export function saveCard(dataDir: string, card: Card, ids: { agent: string | null; session: string | null; project: string; type: string | null }, now?: number): boolean;
export function cardForFile(path: string | null): { card: Card; prompt: string | null; meta: Record<string, any> | null } | null;
export function saveCalib(dataDir: string, x: { pct: number; usd: number }, now?: number): boolean;
export function readCalib(dataDir: string, now?: number): number | null;
export function windowUsd(claudeHome: string, start: number, end?: number): number;
export const DEFAULT_SETTINGS: Settings;
export function readSettings(dataDir: string): Settings;
export function writeSettings(dataDir: string, s: Partial<Settings>): Settings;
export function typeStats(cards: CardRecord[], type: string | null, now?: number): { runs: number; medianUsd: number | null; medianMs: number | null; readOnlyShare: number | null; nonHaikuRuns: number; poorShare: number | null };
export function suggestionHistory(x: { decisions: any[]; agents: any[]; cards: CardRecord[]; type: string; session?: string | null; now?: number }): SuggestionHistory;
export function modelFit(x: { toolInput: Record<string, any>; parentModel?: unknown; cards: CardRecord[]; history: SuggestionHistory; now?: number }): Fit;
export function pathTokens(text: unknown): string[];
export function overlapWith(newPrompt: string, running: { prompt: string; files: string[] }): { shared: string[]; strong: boolean };
export function capacity(x: { pct: number | null | undefined; pctPerUsd: number | null; agentUsd: number; ceiling?: number; runsOutBeforeReset?: boolean }): Capacity | null;
export function runsOut(w: { eta?: number | null; resetsAt?: number | null } | null | undefined, now?: number): boolean;
export function money(x: number | null | undefined): string;
export function modelName(m: unknown): string;
export function launchAdvice(x: { limit: Advice; running: Sibling[]; toolInput: Record<string, any>; fit: Fit | null; cap: Capacity | null; settings?: Settings; canAsk?: boolean; now?: number }): LaunchAdvice;
export function askReason(a: LaunchAdvice, o?: { question?: boolean }): string;
export function startBrief(x: { type: string; siblings: Sibling[]; cards: CardRecord[]; now?: number }): string;
export function planSplit(tasks: { name?: string; prompt?: string; paths?: string[]; edits?: boolean }[], o?: { cap?: Capacity | null; fallbackAtOnce?: number }): {
  groups: { tasks: string[]; shared: string[]; model: "haiku" | null; edits: boolean }[]; atOnce: number; queued: number; why: string;
};
export function hash(s: unknown): string;
export function isHaiku(m: unknown): boolean;
export function median(xs: number[]): number | null;
export function liveSiblings(runningEvents: { agent: string; session: string; type: string; t: number }[], parentTranscript: unknown, o?: { max?: number }): Sibling[];
export function backfillCards(dataDir: string, claudeHome: string, projectOf: (cwd: string) => string | null, now?: number, o?: { max?: number }): number;
export function refreshCalib(x: { dataDir: string; claudeHome: string; limits: any; now?: number }): number | null;
export function efficiencySummary(summary: any, o: { dataDir: string; now?: number }): {
  cards: Map<string, Card>; pairs: { a: any; b: any; files: string[] }[]; saves: number; suggestions: number; tookHaiku: number; verdicts: Record<string, number>; grades: Record<Grade, number>;
};
export function formatEfficiency(summary: any, eff: ReturnType<typeof efficiencySummary>): string;

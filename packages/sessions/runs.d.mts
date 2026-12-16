import type { Limits } from "./limits.mjs";

export type AgentEvent = { v: 1; t: number; ev: "start" | "stop"; project: string; session: string; agent: string; type: string };
export type CheckDecision = {
  v: 1; t: number; kind: "check"; id: string | null; project: string; session: string | null; running: number;
  fiveHourPct: number | null; etaMs: number | null; resetsAt: number | null; source: "exact" | "estimated" | "none"; tripped: boolean; reason: string;
};
export type OutcomeDecision = { v: 1; t: number; kind: "outcome"; id: string; outcome: "launched" };
export type Decision = CheckDecision | OutcomeDecision;
export type Advice = Pick<CheckDecision, "fiveHourPct" | "etaMs" | "resetsAt" | "source" | "tripped" | "reason">;

export const AGENTS_FILE: string;
export const DECISIONS_FILE: string;
export const RUNS_DIR: string;
export const STALE_MS: number;
export const HELD_AFTER_MS: number;
export const PCT_TRIP: number;
export const RUNNING_FALLBACK: number;
export const LIMIT_FRESH_MS: number;
export const MAX_BYTES: number;
export const KEEP_MS: number;

export function runsDir(dataDir?: string): string;
export function cleanId(v: unknown): string | null;
export function cleanType(v: unknown): string | null;
export function projectKey(cwd: unknown): string | null;
export function readJsonl(dataDir: string, file: string): any[];
export function readAgents(dataDir?: string): AgentEvent[];
export function readDecisions(dataDir?: string): Decision[];
export function appendEntry(dataDir: string, file: string, entry: Record<string, unknown>, now?: number): void;
export function logAgentEvent(dataDir: string, e: { ev: "start" | "stop"; project: string; session: unknown; agent: unknown; type: unknown }, now?: number): boolean;
export function logCheck(dataDir: string, c: { id: unknown; project: string; session: unknown; running: number; advice: Advice; extra?: { type?: unknown; verdict?: string; capacity?: number | null; suggest?: "haiku" | null; overlap?: number } | null }, now?: number): void;
export function logOutcome(dataDir: string, o: { id: unknown; outcome?: "launched"; model?: unknown; agent?: unknown }, now?: number): boolean;
export function runningAgents(events: AgentEvent[], o: { project: string; now?: number }): string[];
export function queueAdvice(o: { running: number; limits: Limits | null; now?: number; opts?: { pctTrip?: number; fallback?: number; freshMs?: number } }): Advice;
export function adviceNow(o: { dataDir?: string; project: string; appDir?: string; now?: number }): { running: number; advice: Advice };
export function decisionStats(decisions: Decision[], o?: { project?: string; since?: number; now?: number }): { checks: number; warnings: number; held: number; pending: number };

export type AgentRun = { agent: string; session: string; type: string; start: number; stop: number | null; durationMs: number | null; status: "running" | "done" | "no stop seen"; usd: number | null; calls: number | null; unpriced: number; file: string | null };
export type RunSummary = {
  scope: { project?: string; session?: string }; since: number; now: number; agents: AgentRun[];
  parent: { usd: number; calls: number } | null;
  subagents: { usd: number; count: number; costed: number };
  combined: { usd: number; complete: boolean };
  warnings: number; held: number; pending: number; checks: number;
  limit: { source: "claude-code" | "claude-app"; ageMs: number; fiveHourPct: number; resetsAt: number | null; etaMs: number | null } | null;
};
export function runSummary(o: { project?: string; session?: string; since?: number; dataDir?: string; appDir?: string; claudeHome?: string; now?: number }): RunSummary;
export function formatSummary(s: RunSummary): string;

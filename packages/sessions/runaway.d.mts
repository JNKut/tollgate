export type ToolEvent =
  | { kind: "call"; ts: number; id: string; name: string; key: string }
  | { kind: "result"; ts: number; id: string; error: boolean; declined: boolean; sig: string }
  | { kind: "prompt"; ts: number };
export type RunawaySignal =
  | { kind: "repeat"; tool: string; count: number; how: string; since: number; failing: number; id: string }
  | { kind: "errors"; count: number; since: number; id: string }
  | { kind: "burn"; perMin: number; usual: number | null; multiple: number | null; minutes: number; id: string };
export type Runaway = { active: false } | { active: true; signal: RunawaySignal; title: string; body: string; id: string };
export const REPEAT_IN_A_ROW: number, REPEAT_IN_WINDOW: number, REPEAT_WINDOW: number, REPEAT_MAX_DISTINCT_RESULTS: number;
export const POLLING_TOOLS: Set<string>;
export const ERROR_STREAK: number, BURN_WINDOW_MS: number, BURN_RECENT_MS: number, BURN_FLOOR_USD_PER_MIN: number;
export const BURN_FLOOR_NO_HISTORY_USD_PER_MIN: number, BURN_MULTIPLE: number, BURN_MIN_HISTORY_WINDOWS: number, BURN_MIN_CALLS: number, LIVE_MS: number;
export function parseToolEvents(transcript: string): ToolEvent[];
export function windowRates(calls: { ts: number; usd: number }[], until?: number): number[];
export function detectRunaway(input?: { events?: ToolEvent[]; calls?: { ts: number; usd: number }[]; history?: number[]; now?: number }): Runaway;
export function toolEventsFile(file: string, st: { mtimeMs: number; size: number }): ToolEvent[];

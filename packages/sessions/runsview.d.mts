export type RunEvent = { t: number; ev: "start" | "stop"; project: string; session?: string; agent: string; type: string };
export type RunningAgent = { agent: string; type: string; t: number; session: string | null };
export type RunsDecision = { t: number; reason: string; running: number | null; fiveHourPct: number | null; etaMs: number | null; resetsAt: number | null; source: string };
export type RunsState = { project: string; running: RunningAgent[]; decision: RunsDecision | null; today: { warnings: number; held: number } };
export const STALE_AGENT_MS: number;
export const RECENT_CHECK_MS: number;
export function projectKey(cwd: string | null | undefined): string | null;
export function runningAgents(events: Record<string, unknown>[], opts: { project: string; now?: number }): RunningAgent[];
export function runsState(opts?: { dataDir?: string; project?: string | null; now?: number }): RunsState | null;

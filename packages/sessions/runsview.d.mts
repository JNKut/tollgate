export type RunningAgent = { agent: string; type: string; t: number };
export type RunsDecision = { t: number; reason: string; running: number | null; fiveHourPct: number | null; etaMs: number | null; resetsAt: number | null; source: string };
export type RunsState = { project: string; running: RunningAgent[]; decision: RunsDecision | null; today: { warnings: number; held: number; pending: number } };
export function projectKey(cwd: unknown): string | null;
export function runsState(opts?: { dataDir?: string; project?: string | null; now?: number }): RunsState | null;

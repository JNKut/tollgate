export type RunningAgent = { agent: string; type: string; t: number };
export type RunsDecision = { t: number; reason: string; running: number | null; fiveHourPct: number | null; etaMs: number | null; resetsAt: number | null; source: string };
export type RecentCard = { agent: string; type: string; model: string; grade: "good" | "fair" | "poor"; flags: string[]; usd: number | null; t: number };
export type RunsState = { project: string; running: RunningAgent[]; decision: RunsDecision | null; today: { warnings: number; held: number; pending: number }; recent: RecentCard[]; room: { more: number; perAgentPct: number; pace?: boolean } | null };
export function projectKey(cwd: unknown): string | null;
export function runsState(opts?: { dataDir?: string; project?: string | null; now?: number; limits?: any; attribution?: any }): RunsState | null;

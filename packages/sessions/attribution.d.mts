import type { Limits } from "./limits.mjs";
export type AttribWindow = { key?: string; start: number; end: number; resetsAt?: number | null; pct: number | null; approx?: boolean };
export type AttribCall = { ts: number; usd: number };
export type AttribEntry = { session: string; label?: string | null; project: string; app?: string | null; sub?: boolean; calls: AttribCall[] };
export type Part = { usd: number; share: number; points: number | null };
export type SessionShare = Part & { id: string; label: string; project: string; app: string | null; subUsd: number; turns: number };
export type ProjectShare = Part & { project: string; sessions: number };
export type Others = Part & { count: number };
export type WindowAttribution = {
  start: number; end: number; resetsAt: number | null; approx: boolean; pct: number | null;
  totalUsd: number; sessionCount: number; projectCount: number;
  sessions: SessionShare[]; othersSessions: Others | null; projects: ProjectShare[]; othersProjects: Others | null;
};
export type Attribution = { hasLimits: boolean; fiveHour: WindowAttribution; sevenDay: WindowAttribution };
export const WINDOW_MS: { fiveHour: number; sevenDay: number };
export function windowsFrom(limits: Pick<Limits, "fiveHour" | "sevenDay"> | null | undefined, now?: number): { fiveHour: AttribWindow; sevenDay: AttribWindow };
export function attribute(entries: AttribEntry[], win: AttribWindow, opts?: { top?: number }): WindowAttribution;
export function attributeAll(entries: AttribEntry[], limits: Pick<Limits, "fiveHour" | "sevenDay"> | null | undefined, now?: number, opts?: { top?: number }): Attribution;

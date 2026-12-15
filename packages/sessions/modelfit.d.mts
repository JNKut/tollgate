import type { Call, Parsed } from "./src/core.mjs";

export type Features = { verb: string; group: "quick" | "big" | "follow" | "other"; size: "xs" | "s" | "m" | "l"; code: boolean; paths: number; key: string };
export type Outcome = { ts: number; session: string | null; features: Features; model: string; calls: Call[]; small: boolean; tiny: boolean; context?: number; gap?: number | null; prevSmall?: boolean | null };
export type Counts = { n: number; small: number; tiny: number };
export type FitIndex = {
  version: 1 | 2; builtAt: number; keys: Record<string, Counts>; verbs: Record<string, Counts>;
  model?: FitModel | null;
  baseline?: import("./anomaly.mjs").CallBaseline | null;
  week: { prompts: number; bigPrompts: number; smallBig: number; smallBigUsd: number; onSonnetUsd: number };
  hints: { given: number; scored: number; right: number; followed?: number; backedOut?: number }; quiet: boolean;
};
export type FitModel = { names: string[]; w: number[]; n: number };
export type SessionCtx = { context?: number; gap?: number | null; prevSmall?: boolean | null };
export type Hint = { t: number; session: string | null; to: "sonnet" | "haiku"; key: string; mode?: string; p?: number };
export type Suggestion = { to: "sonnet" | "haiku"; p: number; n: number; similar: Counts; features: Features };
export type Decision = { to: "sonnet" | "haiku"; p: number; cost: number; features: Features; text: string };
export type HintMode = "off" | "tip" | "ask";
export type FitSummary =
  | { mode: HintMode; built: false }
  | { mode: HintMode; built: true; builtAt: number; prompts: number; bigPrompts: number; smallBig: number; smallBigUsd: number; onSonnetUsd: number; hints: Required<FitIndex["hints"]>; by: "model" | "table"; quiet: boolean };

export const INDEX_FILE: string;
export const HINTS_FILE: string;
export const CONFIG_FILE: string;
export const STALE_MS: number;
export const VERBS: { quick: string[]; big: string[]; follow: string[] };
export const TARGETS: { sonnet: string; haiku: string };
export function features(text: string): Features;
export function promptOutcomes(parsed: Parsed): Outcome[];
export function defaultProjectsDir(): string;
export function buildIndex(o?: { roots?: string[]; hints?: Hint[]; now?: number; outcomes?: Outcome[] | null }): FitIndex;
export function collectOutcomes(o?: { roots?: string[]; since?: number }): Outcome[];
export function addOutcome<T extends { keys: Record<string, Counts>; verbs: Record<string, Counts> }>(index: T, o: Outcome): T;
export const LAMBDA: number;
export function rulesP(f: Features): number;
export function tableP(f: Features, index: { keys?: Record<string, Counts>; verbs?: Record<string, Counts> } | null): { p: number; v: Counts; kk: Counts };
export function smallP(f: Features, index: FitIndex | null, ctx?: SessionCtx): { p: number; v: Counts; kk: Counts; by: "model" | "table" };
export function readIndex(dataDir: string): FitIndex | null;
export function readHints(dataDir: string): Hint[];
export function logHint(dataDir: string, entry: Hint): void;
export function learn(o: { dataDir: string; roots?: string[]; now?: number }): FitIndex;
export function learnIfStale(o: { dataDir: string; roots?: string[]; now?: number }): boolean;
export function readConfig(dataDir: string): Record<string, unknown>;
export function writeConfig(dataDir: string, patch: Record<string, unknown>): void;
export function hintMode(dataDir: string): HintMode;
export function suggest(text: string, o: { model: string; index?: FitIndex | null; ctx?: SessionCtx }): Suggestion | null;
export function switchCost(o: { from: string; to: string; context?: number; warm?: boolean; ttl?: number }): number;
export function decide(o: { prompt: string; model: string; context?: number; warm?: boolean; ttl?: number; index?: FitIndex | null; gap?: number | null; prevSmall?: boolean | null }): Decision | null;
export function fitSummary(index: FitIndex | null, mode: HintMode): FitSummary;
export type SwitchAdvice = { decision: "ask" | "allow"; cost: number; perTurn: number | null; turns: number | null; text: string };
export const SWITCHES_FILE: string;
export function guardOn(dataDir: string): boolean;
export function switchAdvice(o: { from: string; to: string; context?: number; warm?: boolean; ttl?: number; estimate?: number | null }): SwitchAdvice | null;
export function logSwitch(dataDir: string, entry: { t: number; session: string | null; from: string; to: string; context: number; cost: number; decision: "ask" | "allow" }): void;
export function switchSummary(dataDir: string, now?: number): { asked: number; askedUsd: number; allowed: number };

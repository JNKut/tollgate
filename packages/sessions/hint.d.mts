export const CURRENT_FILE: string;
export function readCurrent(dataDir: string): Record<string, { model: string; at: number }>;
export function saveCurrent(dataDir: string, sessionId: string | undefined, model: string | undefined, now?: number): boolean;
export type HookInput = { prompt?: unknown; source?: string; session_id?: string; transcript_path?: string; cwd?: string };
export type HookOutput = { systemMessage: string } | { decision: "block"; reason: string };
export function hintOutput(input: HookInput, o?: { dataDir?: string; now?: number; relearn?: (() => void) | null }): HookOutput | null;
export function spawnLearn(dataDir: string, args: string[]): void;
export function runHint(o?: { dataDir?: string; learnArgs?: string[] }): void;
export type SwitchInput = {
  hook_event_name?: string; session_id?: string; from_model?: string; to_model?: string; requested_model?: string | null;
  source?: string; context_tokens?: number; prompt_cache_warm?: boolean; cache_ttl?: "5m" | "1h"; estimated_cache_write_usd?: number;
};
export type SwitchOutput = {
  hookSpecificOutput: { hookEventName: "PreModelSwitch"; permissionDecision: "ask" | "allow"; permissionDecisionReason?: string };
  systemMessage?: string;
};
export function guardOutput(input: SwitchInput, o?: { dataDir?: string; now?: number }): SwitchOutput | null;
export function runGuard(o?: { dataDir?: string }): void;

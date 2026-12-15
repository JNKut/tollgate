export type PromptCacheRecord = {
  t?: number; warm: boolean; cachingObserved: boolean; ttl: "5m" | "1h" | null; expiresAt: number | null;
  requests: number | null; misses: number | null; expectedRebuilds: number | null; hitRatio: number | null;
  cacheWriteTokens: number | null; missRecacheTokens: number | null; lastMissAt: number | null;
  lastMiss: { causes: string[]; toolsAdded: string[]; toolsRemoved: string[]; systemCharDelta: number | null } | null;
  missCauses: { name: string; count: number }[]; recacheTokensIfCold: number | null;
};
export type ExactCache = {
  recordedAt: number; ttl: "5m" | "1h" | null; ttlMs: number | null; expiresAt: number | null; warm: boolean;
  coldUsd: number | null; recacheTokensIfCold: number | null; hitRatio: number | null; requests: number | null;
  misses: number | null; expectedRebuilds: number | null; missRecacheTokens: number | null; lastMissAt: number | null;
  lastMissIsLatest: boolean; lastMiss: { causes: { name: string; text: string }[]; text: string | null } | null;
  missCauses: { name: string; label: string; count: number }[];
};
export const CACHE_DIR: string;
export const STALE_MARGIN_MS: number;
export function parsePromptCache(raw: unknown): PromptCacheRecord | null;
export function recordPromptCache(dataDir: string, sessionId: unknown, promptCache: unknown, now?: number): boolean;
export function readPromptCache(dataDir: string, sessionId: unknown): (PromptCacheRecord & { t: number }) | null;
export function usable(record: { t: number } | null | undefined, lastCallAt: number | null | undefined): boolean;
export function causeText(name: string): string;
export function causeLabel(name: string): string;
export function describeMiss(lastMiss: PromptCacheRecord["lastMiss"]): string | null;
export function exactCache(record: (PromptCacheRecord & { t: number }) | null, opts: { model: string; lastCallAt: number }): ExactCache | null;

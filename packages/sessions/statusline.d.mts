export type RateWindow = { used_percentage?: number; resets_at?: number };
export function render(
  input: { transcript_path?: string; session_id?: string; model?: { id?: string; display_name?: string }; rate_limits?: { five_hour?: RateWindow; seven_day?: RateWindow } | null; prompt_cache?: Record<string, unknown> | null },
  now?: number,
  opts?: { dataDir?: string },
): string;
export function runStatusline(): void;

export const FEEDBACK_REPO: string;
export function diagnostics(opts?: { version?: string; dataDir?: string; envFile?: string; appDir?: string; claudeDir?: string }): [string, string][];
export function feedbackUrl(facts: [string, string][], repo?: string): string;

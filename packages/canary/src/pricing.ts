/**
 * USD per 1M tokens. Used for cost tracking and for the runner's hard budget.
 * A model missing from this table won't run unless you pass --price-in/--price-out,
 * so the budget check can never be silently skipped.
 * Keep it current: provider prices change.
 */
export const PRICING: Record<string, { input: number; output: number }> = {
  // Anthropic (Haiku 5.5 price is for prompts up to 100K tokens; canary prompts are tiny)
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-haiku-4-5": { input: 1, output: 5 },
  // OpenAI
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-4o": { input: 2.5, output: 10 },
  // mock provider (free, but priced so budget logic is exercised in tests)
  "mock-1": { input: 1, output: 2 },
};

export function costUsd(price: { input: number; output: number }, inputTokens: number, outputTokens: number): number {
  return (inputTokens * price.input + outputTokens * price.output) / 1e6;
}

/** Conservative pre-call estimate: ~3 chars/token on input, the full max_tokens on output. */
export function worstCaseUsd(price: { input: number; output: number }, promptChars: number, maxTokens: number): number {
  return costUsd(price, Math.ceil(promptChars / 3) + 50, maxTokens);
}

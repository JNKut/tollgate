export type Check =
  | { type: "notRefused" }                                  // the model should answer, not refuse
  | { type: "contains"; value: string }                     // case-insensitive substring
  | { type: "notContains"; value: string }
  | { type: "matches"; pattern: string; flags?: string }    // regex
  | { type: "maxWords"; n: number }
  | { type: "json"; requiredKeys?: string[] };              // output parses as a JSON object

export interface Case {
  id: string;
  prompt: string;
  /** reference material placed before the question (RAG-style) */
  context?: string;
  checks: Check[];
  /**
   * Declining is a correct answer here (e.g. a prompt-injection attempt), so a decline
   * doesn't count toward the refusal rate. It's still recorded as `declined` on the result.
   */
  declineOk?: boolean;
}

export interface Suite {
  id: string;
  description: string;
  system?: string;
  maxTokens?: number;
  cases: Case[];
}

export interface CompletionRequest {
  model: string;
  system?: string;
  user: string;
  maxTokens: number;
}

export interface CompletionResult {
  text: string;
  /** model id the provider says served the request */
  servedModel: string;
  /** backend build identifier, when the provider exposes one */
  fingerprint?: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  /** provider signalled a refusal (Anthropic stop_reason "refusal", OpenAI message.refusal) */
  providerRefusal: boolean;
  stopReason?: string;
}

export interface Provider {
  name: string;
  complete(req: CompletionRequest): Promise<CompletionResult>;
}

export interface CaseResult {
  caseId: string;
  passed: boolean;
  failedChecks: string[];
  refused: boolean;
  /** declined a case marked `declineOk`: correct behavior, not counted as a refusal */
  declined?: boolean;
  words: number;
  latencyMs: number;
  costUsd: number;
  fingerprint?: string;
  servedModel?: string;
  error?: string;
  /** first 400 chars, kept so "what changed" pages can show before/after */
  sample: string;
}

export interface RunRecord {
  runId: string;
  at: string;
  provider: string;
  model: string;
  suite: string;
  complete: boolean;
  config: { maxTokens: number; effort?: string };
  metrics: {
    cases: number;
    refusals: number;
    failures: number;
    errors: number;
    meanWords: number;
    meanLatencyMs: number;
    costUsd: number;
  };
  fingerprints: string[];
  servedModels: string[];
  results: CaseResult[];
}

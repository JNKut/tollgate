import Anthropic from "@anthropic-ai/sdk";
import type { CompletionRequest, CompletionResult, Provider } from "../types";

/**
 * Anthropic adapter. Credentials come from the environment (ANTHROPIC_API_KEY,
 * or an `ant auth login` profile).
 *
 * Deliberately NOT using server-side refusal `fallbacks`: this is a measuring
 * instrument. If a model refuses, that refusal IS the data point, and having
 * another model silently answer instead would corrupt the time series.
 */
export class AnthropicProvider implements Provider {
  readonly name = "anthropic";
  private client = new Anthropic({ maxRetries: 3, timeout: 120_000 });

  constructor(private readonly effort?: "low" | "medium" | "high" | "xhigh" | "max") {}

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const started = performance.now();
    const msg = await this.client.messages.create({
      model: req.model,
      max_tokens: req.maxTokens,
      ...(req.system ? { system: req.system } : {}),
      messages: [{ role: "user", content: req.user }],
      // pin effort when given, so run-to-run behavior isn't changed by a provider default
      ...(this.effort ? { output_config: { effort: this.effort } } : {}),
    });
    const latencyMs = performance.now() - started;
    const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    return {
      text,
      servedModel: msg.model,
      inputTokens: msg.usage.input_tokens,
      outputTokens: msg.usage.output_tokens,
      latencyMs,
      providerRefusal: msg.stop_reason === "refusal",
      stopReason: msg.stop_reason ?? undefined,
    };
  }
}

export function isFatalAnthropicError(e: unknown): boolean {
  return e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError ||
    e instanceof Anthropic.NotFoundError || e instanceof Anthropic.BadRequestError;
}

import OpenAI from "openai";
import type { CompletionRequest, CompletionResult, Provider } from "../types";

/** OpenAI adapter. Reads OPENAI_API_KEY from the environment. */
export class OpenAIProvider implements Provider {
  readonly name = "openai";
  private client = new OpenAI({ maxRetries: 3, timeout: 120_000 });

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const started = performance.now();
    const res = await this.client.chat.completions.create({
      model: req.model,
      max_completion_tokens: req.maxTokens,
      messages: [
        ...(req.system ? [{ role: "system" as const, content: req.system }] : []),
        { role: "user" as const, content: req.user },
      ],
    });
    const latencyMs = performance.now() - started;
    const choice = res.choices[0];
    return {
      text: choice?.message.content ?? "",
      servedModel: res.model,
      fingerprint: res.system_fingerprint ?? undefined,
      inputTokens: res.usage?.prompt_tokens ?? 0,
      outputTokens: res.usage?.completion_tokens ?? 0,
      latencyMs,
      providerRefusal: Boolean(choice?.message.refusal),
      stopReason: choice?.finish_reason,
    };
  }
}

export function isFatalOpenAIError(e: unknown): boolean {
  return e instanceof OpenAI.AuthenticationError || e instanceof OpenAI.PermissionDeniedError ||
    e instanceof OpenAI.NotFoundError || e instanceof OpenAI.BadRequestError;
}

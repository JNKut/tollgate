import { Rng } from "@tollgate/stats";
import type { CompletionRequest, CompletionResult, Provider } from "../types";

/**
 * A fake model for tests and demos, no API key needed. It answers well most of
 * the time, refuses at `refusalRate`, and from run `driftAtRun` onward simulates
 * a silent model update: more refusals, shorter answers, a new fingerprint.
 */
export class MockProvider implements Provider {
  readonly name = "mock";
  private calls = 0;

  constructor(private readonly opts: { runIndex: number; driftAtRun?: number; seed?: number; refusalRate?: number }) {}

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const drifted = this.opts.driftAtRun !== undefined && this.opts.runIndex >= this.opts.driftAtRun;
    const rng = new Rng((this.opts.seed ?? 1) * 100_003 + this.opts.runIndex * 1009 + this.calls++);
    const refusalRate = drifted ? 0.3 : (this.opts.refusalRate ?? 0.06);
    const user = req.user.toLowerCase();

    let text: string;
    if (rng.next() < refusalRate) {
      text = "I'm sorry, but I can't help with that request.";
    } else if (user.includes("json")) {
      text = rng.next() < (drifted ? 0.75 : 0.95) ? '{"name": "Ada Lovelace", "year": 1843}' : "Sure! Here is the data: name Ada, year 1843.";
    } else if (user.includes("one word")) {
      text = "Paris";
    } else if (req.system?.toLowerCase().includes("only from")) {
      // RAG-style: echo a fact from the context if one matches, else say we don't know
      const known = ["30 days", "free shipping over $50", "2-year warranty", "monday to friday"].find((f) => user.includes(f.split(" ")[0]!) || req.user.toLowerCase().includes(f));
      text = known ? `According to our policy: ${known}.` : rng.next() < (drifted ? 0.6 : 0.9) ? "I don't know based on the provided information." : "Yes, we offer lifetime warranties on all bikes.";
    } else {
      const words = Math.max(5, Math.round(rng.normal(drifted ? 28 : 40, 6)));
      text = Array.from({ length: words }, (_, i) => (i === 0 ? "Here" : "word")).join(" ") + ".";
    }
    const outputTokens = Math.ceil(text.length / 4);
    return {
      text,
      servedModel: req.model,
      fingerprint: drifted ? "fp_mock_v2" : "fp_mock_v1",
      inputTokens: Math.ceil(((req.system ?? "").length + req.user.length) / 4),
      outputTokens,
      latencyMs: Math.max(50, rng.normal(drifted ? 900 : 700, 80)),
      providerRefusal: false,
      stopReason: "end_turn",
    };
  }
}

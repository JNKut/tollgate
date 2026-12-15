import { describe, expect, it } from "vitest";
import * as A from "../anomaly.mjs";
import type { Outcome } from "../modelfit.mjs";
import type { Call, Parsed } from "../src/core.mjs";

const T0 = Date.UTC(2026, 10, 16, 12, 0);
const call = (i: number, o: Partial<Call> = {}): Call => ({
  id: `c${i}`, ts: T0 + i * 30_000, model: "claude-opus-5-5", sidechain: false, ttl: 300_000,
  input: 2, read: 100_000, w5m: 500, w1h: 0, output: 500 + (i % 11) * 100, thinking: 0, context: 100_502, tools: 1, agents: 0, ...o,
} as Call);
const outcome = (calls: Call[]) => ({ calls } as unknown as Outcome);
const session = (calls: Call[]): Parsed => ({ calls, prompts: [], compactions: [], sessionId: "s" } as unknown as Parsed);
/** 300 ordinary calls: ~100k context, cache hit, short-to-medium answers. */
const usual = () => A.callBaseline([outcome(Array.from({ length: 300 }, (_, i) => call(i)))])!;

describe("is this session costing more than usual", () => {
  it("needs enough history for a baseline", () => {
    expect(A.callBaseline([outcome(Array.from({ length: 50 }, (_, i) => call(i)))])).toBeNull();
    const b = usual();
    expect(b.n).toBe(300);
    expect(b.medCtx).toBe(100_502);
    expect(b.medUsd).toBeGreaterThan(0.02);
  });

  it("stays quiet on an ordinary session, and on one pricey call", () => {
    const b = usual();
    expect(A.sessionCheck(session(Array.from({ length: 30 }, (_, i) => call(i))), b).shift).toBeNull();
    const one = Array.from({ length: 30 }, (_, i) => call(i, i === 15 ? { output: 30_000 } : {}));
    expect(A.sessionCheck(session(one), b).shift).toBeNull();
  });

  it("flags a sustained shift and says it's the context", () => {
    const b = usual();
    const calls = Array.from({ length: 30 }, (_, i) => call(i, i >= 15 ? { read: 600_000, context: 600_502 } : {}));
    const r = A.sessionCheck(session(calls), b).shift!;
    expect(r.cause).toBe("context");
    expect(r.ratio).toBeGreaterThanOrEqual(3);
    expect(r.text).toMatch(/your usual/);
    expect(r.text).toMatch(/context 60\dk vs your usual 10\dk/);
  });

  it("says when it's the cache being rebuilt", () => {
    const b = usual();
    const calls = Array.from({ length: 30 }, (_, i) => call(i, i >= 15 ? { read: 0, w5m: 100_500, ts: T0 + i * 400_000 } : { ts: T0 + i * 400_000 }));
    const r = A.sessionCheck(session(calls), b);
    expect(r.shift?.cause).toBe("cache");
    expect(r.misses.count).toBeGreaterThanOrEqual(15);
    expect(r.misses.usd).toBeGreaterThan(1);
  });

  it("counts cache rebuilds even without a baseline", () => {
    const calls = [call(0), call(1, { read: 0, w5m: 100_500, ts: T0 + 600_000 }), call(2, { ts: T0 + 630_000 })];
    const r = A.sessionCheck(session(calls), null);
    expect(r.shift).toBeNull();
    expect(r.misses.count).toBe(1);
  });
});

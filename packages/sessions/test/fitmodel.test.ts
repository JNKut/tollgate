import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as M from "../fitmodel.mjs";
import * as F from "../modelfit.mjs";
import type { Outcome } from "../modelfit.mjs";

const NOW = Date.UTC(2026, 10, 16, 12, 0);
const out = (text: string, small: boolean, o: Partial<Outcome> = {}): Outcome => ({
  ts: NOW, session: "s", features: F.features(text), model: "claude-opus-5-5", calls: [], small, tiny: false, context: 50_000, gap: null, prevSmall: null, ...o,
});

describe("learned model", () => {
  it("starts out agreeing with the built-in guess", () => {
    const w = M.priorWeights();
    for (const t of ["rename a to b", "yes do it", "design a new caching layer for the service with retries", "hmm the zebra thing"]) {
      const f = F.features(t);
      expect(Math.abs(M.predict(w, M.vectorize({ features: f, context: 0 })) - F.rulesP(f))).toBeLessThan(0.06);
    }
  });

  it("moves toward your history, and further with more of it", () => {
    // for this person, "yes"-style follow-ups kick off big work
    const few = Array.from({ length: 5 }, () => out("yes do it", false));
    const many = Array.from({ length: 60 }, () => out("yes do it", false));
    const f = { features: F.features("yes do it"), context: 50_000 };
    const p0 = M.predict(M.priorWeights(), M.vectorize(f));
    const p5 = M.predict(M.fitLogistic(few, { lambda: 5 }), M.vectorize(f));
    const p60 = M.predict(M.fitLogistic(many, { lambda: 5 }), M.vectorize(f));
    expect(p5).toBeLessThan(p0);
    expect(p60).toBeLessThan(p5);
    expect(p60).toBeLessThan(0.15);
  });

  it("saves only names and numbers, and reads an older file without mixing up features", () => {
    const m = M.packModel(M.fitLogistic([out("rename secretThing in /Users/bob/app.ts", true)]), 1);
    expect(JSON.stringify(m)).not.toMatch(/secret|bob|app/);
    const old = { names: ["bias", "quick"], w: [-1, 2] };
    const w = M.unpackModel(old)!;
    expect(w[0]).toBe(-1);
    expect(w[1]).toBe(2);
    expect(w[M.NAMES.indexOf("big")]).toBeCloseTo(M.priorWeights()[M.NAMES.indexOf("big")]!);
    expect(M.unpackModel(null)).toBeNull();
  });

  it("is scored only on what came before each prompt, and beats a predictor that's confidently wrong", () => {
    // follow-ups are always big here; the rules think they're coin flips
    const outs = Array.from({ length: 80 }, (_, i) => out(i % 2 ? "yes do it" : "rename a to b", i % 2 === 0, { ts: NOW + i }));
    const r = M.evaluate(outs, { predictors: { rules: M.PREDICTORS.rules(), logistic: M.PREDICTORS.logistic({ lambda: 2 }) } });
    const res = { rules: r.rules!, logistic: r.logistic! };
    expect(res.rules.n).toBe(80);
    expect(res.logistic.logLoss!).toBeLessThan(res.rules.logLoss!);
    const c = M.compare(res.logistic, res.rules)!;
    expect(c.mean).toBeGreaterThan(0);
    expect(c.wins).toBeGreaterThan(0.95);
    // calibration bins add up
    expect(res.logistic.bins.reduce((a, b) => a + b.n, 0)).toBe(80);
    // the first prompt was predicted before anything was learned: the prior's guess
    expect(res.logistic.rows[0]!.p).toBeCloseTo(M.predict(M.priorWeights(), M.vectorize(outs[0]!)), 5);
  });

  it("scores only prompts sent to a big model", () => {
    const outs = [out("rename a", true, { model: "claude-sonnet-5-5" }), out("rename b", true)];
    expect(M.evaluate(outs).table!.n).toBe(1);
  });
});

describe("the hint with a learned model", () => {
  it("the index carries the model, and suggest uses it", () => {
    const outs = Array.from({ length: 40 }, (_, i) => out("rename a to b", true, { ts: NOW - i * 60_000 }));
    const idx = F.buildIndex({ outcomes: outs, now: NOW });
    expect(idx.model?.n).toBe(40);
    expect(F.smallP(F.features("rename x to y"), idx).by).toBe("model");
    expect(F.suggest("rename x to y", { model: "claude-opus-5-5", index: idx })?.to).toBe("sonnet");
    // the same history says nothing about design prompts
    expect(F.suggest("design a new caching layer for the service", { model: "claude-opus-5-5", index: idx })).toBeNull();
  });

  it("knows when you took a hint and when you switched back", () => {
    const outs: Outcome[] = [
      out("rename a", true, { ts: NOW }),
      out("rename b", true, { ts: NOW + 60_000, model: "claude-sonnet-5-5" }),
      out("now design the cache", false, { ts: NOW + 120_000 }), // back on Opus
      out("rename c", true, { ts: NOW + 600_000 }),
      out("rename d", true, { ts: NOW + 660_000 }), // hint ignored
    ];
    const hints = [{ t: NOW, session: "s", to: "sonnet" as const, key: "k", mode: "tip" }, { t: NOW + 600_000, session: "s", to: "sonnet" as const, key: "k", mode: "tip" }];
    const idx = F.buildIndex({ outcomes: outs, hints, now: NOW + 3_600_000 });
    expect(idx.hints).toMatchObject({ given: 2, scored: 2, right: 2, followed: 1, backedOut: 1 });
  });
});

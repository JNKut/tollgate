import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mkdirSync } from "node:fs";
import { advice, buildReport, callCost, compactionWhatIf, findMisses, liveStatus, loadSessions, parseTranscript, renderReport } from "../src";
import * as popup from "../popup.mjs";
import { buildState, healthState } from "../popup.mjs";
import { render } from "../statusline.mjs";

const T0 = Date.UTC(2026, 10, 12, 9, 0, 0);
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

function assistant(id: string, min: number, u: { input?: number; read?: number; w1h?: number; w5m?: number; output?: number; thinking?: number }, model = "claude-opus-5-5") {
  return {
    type: "assistant", timestamp: at(min), sessionId: "s1", cwd: "/Users/x/myproj", promptCacheRequested: "1h",
    message: {
      id, model, role: "assistant", content: [{ type: "text", text: "hi" }],
      usage: {
        input_tokens: u.input ?? 2, cache_read_input_tokens: u.read ?? 0, output_tokens: u.output ?? 100,
        cache_creation_input_tokens: (u.w1h ?? 0) + (u.w5m ?? 0),
        cache_creation: { ephemeral_1h_input_tokens: u.w1h ?? 0, ephemeral_5m_input_tokens: u.w5m ?? 0 },
        output_tokens_details: { thinking_tokens: u.thinking ?? 0 },
      },
    },
  };
}
const user = (min: number, content: unknown) => ({ type: "user", timestamp: at(min), sessionId: "s1", message: { role: "user", content } });
const jsonl = (xs: object[]) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";

// A session: prompt, three warm turns growing to 300k, a 2-hour break, then a turn that rebuilds the cache.
const lines = [
  user(0, "<system-reminder>injected context</system-reminder>build me a thing"),
  assistant("m1", 1, { w1h: 50_000, output: 500 }),
  assistant("m1", 1, { w1h: 50_000, output: 500 }), // same response logged twice (one per content block)
  user(2, [{ type: "tool_result", tool_use_id: "t", content: "file contents" }]),
  assistant("m2", 2, { read: 50_000, w1h: 150_000, output: 200, thinking: 50 }),
  user(3, "[Request interrupted by user]"),
  user(4, "keep going"),
  assistant("m3", 4, { read: 200_000, w1h: 100_000, output: 300 }),
  user(130, "what next?"),
  assistant("m4", 131, { read: 0, w1h: 301_000, output: 400 }),
];
const text = jsonl(lines);

describe("transcript parsing and cost", () => {
  const p = parseTranscript(text);

  it("counts each response once and keeps only typed prompts", () => {
    expect(p.calls.map((c) => c.id)).toEqual(["m1", "m2", "m3", "m4"]);
    expect(p.prompts.map((x) => x.text)).toEqual(["build me a thing", "keep going", "what next?"]);
    expect(p.calls[2]!.context).toBe(300_002);
  });

  it("prices calls like Claude Code does (1h writes at 2x input, reads at the model's cache price)", () => {
    // m3: 2 input·$4 + 200k read·$0.20 + 100k 1h-write·$8 + 300 out·$20, per 1M tokens
    const c = callCost(p.calls[2]!);
    expect(c.total).toBeCloseTo((2 * 4 + 200_000 * 0.2 + 100_000 * 8 + 300 * 20) / 1e6, 10);
    expect(callCost({ ...p.calls[2]!, model: "some-unknown-model" }).priced).toBe(false);
  });

  it("flags the post-break turn as an idle cache miss and prices the excess", () => {
    const misses = findMisses(p.calls, p.compactions);
    expect(misses).toHaveLength(1);
    expect(misses[0]!.cause).toBe("idle");
    // ~300k tokens that should have been reads ($0.20) were written ($8)
    expect(misses[0]!.excessUsd).toBeCloseTo((300_002 * (8 - 0.2)) / 1e6, 2);
  });

  it("what-if compaction saves reads on later turns and charges for the compaction", () => {
    const w = compactionWhatIf(p.calls, 150_000, 35_000, 8_000);
    expect(w.resets).toBeGreaterThan(0);
    expect(w.savedUsd).toBeGreaterThan(0);
    expect(w.resetCostUsd).toBeGreaterThan(0);
    expect(compactionWhatIf(p.calls, 10_000_000).resets).toBe(0);
  });
});

describe("live status", () => {
  const p = parseTranscript(text);
  it("knows whether the cache is still warm and what the next turn costs", () => {
    const warm = liveStatus(p, T0 + 140 * 60_000);
    const cold = liveStatus(p, T0 + 300 * 60_000);
    if (warm.empty || cold.empty) throw new Error("expected calls");
    expect(warm.cacheWarm).toBe(true);
    expect(cold.cacheWarm).toBe(false);
    expect(warm.nextWarmUsd).toBeCloseTo((warm.context * 0.2) / 1e6, 10);
    expect(cold.nextColdUsd).toBeCloseTo((cold.context * 8) / 1e6, 10);
    expect(warm.lastMiss?.cause).toBe("idle");
    // the last prompt's calls only
    expect(warm.promptUsd).toBeCloseTo(callCost(p.calls[3]!).total, 10);
  });

  it("renders a status line with advice, and never throws on a missing log", () => {
    const dir = mkdtempSync(join(tmpdir(), "tg-"));
    const f = join(dir, "s1.jsonl");
    writeFileSync(f, text);
    process.env.NO_COLOR = "1";
    const cold = render({ transcript_path: f }, T0 + 300 * 60_000);
    expect(cold).toContain("ctx 301k");
    expect(cold).toContain("cache expired");
    expect(cold).toMatch(/new session or \/compact/);
    const warm = render({ transcript_path: f }, T0 + 140 * 60_000);
    expect(warm).toContain("rebuilt the cache");
    expect(render({ transcript_path: join(dir, "nope.jsonl") })).toContain("no session log");
  });

  it("after /compact, reports the compacted size instead of the old context", () => {
    const boundary = { type: "system", subtype: "compact_boundary", timestamp: at(200), compactMetadata: { trigger: "manual", preTokens: 301_002, postTokens: 19_000 } };
    const dir = mkdtempSync(join(tmpdir(), "tg-"));
    const f = join(dir, "s1.jsonl");
    writeFileSync(f, text + jsonl([boundary]));
    const s = liveStatus(parseTranscript(text + jsonl([boundary])), T0 + 210 * 60_000);
    if (s.empty) throw new Error("expected calls");
    expect(s.context).toBe(19_000);
    expect(s.compacted).toEqual({ pre: 301_002, post: 19_000 });
    expect(s.lastMiss).toBeNull();
    process.env.NO_COLOR = "1";
    const line = render({ transcript_path: f }, T0 + 210 * 60_000);
    expect(line).toContain("ctx 19k");
    expect(line).toContain("compacted 301k→19k");
    expect(line).not.toContain("⚠");
  });
});

describe("popup", () => {
  it("shares the status line's advice, most urgent first", () => {
    const p = parseTranscript(text);
    expect(advice(liveStatus(p, T0 + 300 * 60_000))?.kind).toBe("cold");
    expect(advice(liveStatus(p, T0 + 140 * 60_000))?.kind).toBe("rebuilt");
    expect(advice(liveStatus(p, T0 + 140 * 60_000), 1e9)?.kind).toBe("rebuilt");
    expect(advice({ empty: true, sessionUsd: 0 })).toBeNull();
  });

  it("builds the page state for the most recent session from a projects folder", () => {
    const root = mkdtempSync(join(tmpdir(), "tg-root-"));
    mkdirSync(join(root, "proj"));
    writeFileSync(join(root, "proj", "s1.jsonl"), text);
    const st = buildState(root, { now: T0 + 140 * 60_000 }) as any;
    expect(st.selected).toBe("s1");
    expect(st.sessions).toHaveLength(1);
    expect(st.session.project).toBe("myproj");
    expect(st.advice.kind).toBe("rebuilt");
    expect(st.misses.count).toBe(1);
    expect(st.breakdown.total).toBeCloseTo(st.live.sessionUsd, 10);
    // the post-break turn that rebuilt 301k of cache is the priciest; injected context is stripped
    expect(st.topPrompts.map((x: any) => x.text)).toEqual(["what next?", "build me a thing", "keep going"]);
    expect(JSON.stringify(st)).not.toContain("system-reminder");
    expect(buildState(join(root, "missing")).selected).toBeNull();
  });

  it("finds Cowork sessions next to desktop-app ones, labels the app, and adds subagent costs", () => {
    const tag = (xs: object[], entrypoint: string) => jsonl(xs.map((x) => ({ ...x, entrypoint })));
    // Claude Code (desktop app) writes to the normal projects folder
    const root = mkdtempSync(join(tmpdir(), "tg-root-"));
    mkdirSync(join(root, "proj"));
    writeFileSync(join(root, "proj", "desk.jsonl"), tag([user(0, "desktop task"), assistant("d1", 1, { w1h: 10_000 })], "claude-desktop"));
    // Cowork: <base>/<account>/<org>/local_<id>/.claude/projects/<project>/<session>.jsonl, metadata beside the folder
    const base = mkdtempSync(join(tmpdir(), "tg-cowork-"));
    const org = join(base, "acct", "org");
    const proj = join(org, "local_abc", ".claude", "projects", "-sessions-outputs");
    mkdirSync(join(proj, "cw1", "subagents"), { recursive: true });
    writeFileSync(join(org, "local_abc.json"), JSON.stringify({ title: "Plan the offsite", emailAddress: "someone@example.com", systemPrompt: "secret prompt" }));
    writeFileSync(join(proj, "cw1.jsonl"), tag([user(5, "plan it"), assistant("c1", 6, { w1h: 20_000 }, "claude-sonnet-4-6")], "local-agent"));
    writeFileSync(join(proj, "cw1", "subagents", "agent-1.jsonl"), tag([assistant("a1", 7, { w1h: 30_000, output: 1000 }, "claude-sonnet-4-6")], "local-agent"));
    // a non-session folder in the app data is ignored
    mkdirSync(join(org, "skills-plugin"));

    const { coworkRoots } = popup;
    const roots = [root, ...coworkRoots([base, join(base, "missing")])];
    expect(roots).toHaveLength(2);
    const st = buildState(roots, { now: T0 + 10 * 60_000 }) as any;
    expect(st.sessions.map((s: any) => [s.app, s.project, s.label])).toEqual([
      ["Cowork", "Cowork", "Plan the offsite"],
      ["Desktop app", "myproj", "desktop task"],
    ]);
    // Sonnet 4.6 is priced; the subagent's turn is reported on top of the main conversation
    expect(st.breakdown.unpriced).toEqual([]);
    expect(st.breakdown.total).toBeCloseTo((2 * 3 + 20_000 * 6 + 100 * 15) / 1e6, 10);
    expect(st.subagents.count).toBe(1);
    expect(st.subagents.usd).toBeCloseTo((2 * 3 + 30_000 * 6 + 1000 * 15) / 1e6, 10);
    // Cowork's internal working folder isn't shown, and only the title is read from the app's metadata
    expect(st.session.cwd).toBeNull();
    const json = JSON.stringify(st);
    expect(json).not.toContain("someone@example.com");
    expect(json).not.toContain("secret prompt");
    // subagent logs are never listed as sessions of their own
    expect(st.sessions).toHaveLength(2);
  });
});

describe("popup model health", () => {
  // canary runs 12h apart; refusals jump from 1 in 20 to 8 in 20 at run 25
  const run = (i: number, model = "claude-opus-5-5") => ({
    runId: `r${i}`, at: new Date(T0 + i * 12 * 3600_000).toISOString(), provider: "anthropic", model, suite: "refusal-boundary",
    complete: true, config: {}, fingerprints: [i < 25 ? "fp1" : "fp2"], servedModels: [model], results: [],
    metrics: { cases: 20, refusals: i < 25 ? 1 : 8, failures: 0, errors: 0, meanWords: 40, meanLatencyMs: 700, costUsd: 0 },
  });
  const file = (n: number) => {
    const f = join(mkdtempSync(join(tmpdir(), "tg-runs-")), "runs.jsonl");
    writeFileSync(f, jsonl(Array.from({ length: n }, (_, i) => run(i))));
    return f;
  };

  it("explains how to start when there are no runs yet", () => {
    const h = healthState(join(tmpdir(), "no-such-runs.jsonl"));
    expect(h.available).toBe(true);
    expect(h.series).toEqual([]);
  });

  it("shows baseline progress and the run spacing while collecting", () => {
    const h = healthState(file(9), { model: "claude-opus-5-5-20261001" });
    expect(h.series).toHaveLength(1);
    expect(h.series[0]).toMatchObject({ status: "collecting-baseline", runs: 9, needed: 22, yours: true, medianGapMs: 12 * 3600_000 });
  });

  it("reports drift on the model you're using, with the analyzer's findings", () => {
    const h = healthState(file(30), { model: "claude-opus-5-5" });
    const s = h.series[0];
    expect(s.status).toBe("drift");
    expect(s.yours).toBe(true);
    expect(s.findings[0].metric).toBe("refusal rate");
    expect(s.findings[0].causes.join(" ")).toContain("fp1");
    expect(healthState(file(30), { model: "claude-haiku-5-5" }).series[0].yours).toBe(false);
  });
});

describe("report", () => {
  it("builds from a folder of transcripts and suggests the right fixes", () => {
    const dir = mkdtempSync(join(tmpdir(), "tg-"));
    writeFileSync(join(dir, "s1.jsonl"), text);
    const sessions = loadSessions(dir);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.project).toBe("myproj");
    const r = buildReport(sessions);
    expect(r.total.usd).toBeCloseTo(sessions[0]!.calls.reduce((a, c) => a + callCost(c).total, 0), 10);
    const md = renderReport(r);
    expect(md).toContain("Long breaks cost you");
    expect(md).toContain("build me a thing");
  });
});

describe("popup side panel placement", () => {
  it("docks flush right at full usable height (menu bar on top, Dock below)", () => {
    const screen = { frame: { x: 0, y: 0, w: 1512, h: 982 }, visible: { x: 0, y: 73, w: 1512, h: 876 } };
    expect(popup.dockBounds(screen)).toEqual({ x: 1172, y: 33, w: 340, h: 876 });
    expect(popup.dockBounds(screen, 400)).toEqual({ x: 1112, y: 33, w: 400, h: 876 });
  });

  it("never asks for a window wider than the usable area, and handles a Dock on the side", () => {
    expect(popup.dockBounds({ frame: { x: 0, y: 0, w: 300, h: 600 }, visible: { x: 0, y: 0, w: 300, h: 575 } }))
      .toEqual({ x: 0, y: 25, w: 300, h: 575 });
    // Dock on the right: the usable area ends before it
    expect(popup.dockBounds({ frame: { x: 0, y: 0, w: 1440, h: 900 }, visible: { x: 0, y: 0, w: 1380, h: 875 } }))
      .toEqual({ x: 1040, y: 25, w: 340, h: 875 });
  });

  it("returns null for anything that isn't a screen", () => {
    expect(popup.dockBounds(null)).toBeNull();
    expect(popup.dockBounds({} as any)).toBeNull();
    expect(popup.dockBounds({ frame: { x: 0, y: 0, w: 0, h: 0 }, visible: { x: 0, y: 0, w: 0, h: 0 } })).toBeNull();
    expect(popup.dockBounds({ frame: { x: 0, y: 0, w: 1, h: NaN }, visible: { x: 0, y: 0, w: 1, h: 1 } })).toBeNull();
  });
});

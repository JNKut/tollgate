import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WINDOW_MS, attribute, attributeAll, windowsFrom } from "../attribution.mjs";
import { attributionState, buildState } from "../popup.mjs";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 10, 16, 12, 0);
const limits = (five: number | null, resetsIn = 2 * HOUR) => ({
  source: "claude-code" as const, at: NOW, ageMs: 0,
  fiveHour: five == null ? null : { pct: five, resetsAt: NOW + resetsIn, eta: null },
  sevenDay: { pct: 10, resetsAt: NOW + 3 * 24 * HOUR, eta: null },
});
const entry = (session: string, project: string, calls: [number, number][], extra: object = {}) =>
  ({ session, label: `${session} label`, project, app: "Terminal", calls: calls.map(([ts, usd]) => ({ ts, usd })), ...extra });

describe("limit windows", () => {
  it("starts the 5-hour window at resets_at minus 5 h and the weekly one at minus 7 d", () => {
    const w = windowsFrom(limits(40), NOW);
    expect(w.fiveHour).toMatchObject({ start: NOW + 2 * HOUR - 5 * HOUR, end: NOW, pct: 40, approx: false });
    expect(w.sevenDay.start).toBe(NOW + 3 * 24 * HOUR - WINDOW_MS.sevenDay);
    expect(w.sevenDay.approx).toBe(false);
  });

  it("falls back to a rolling, approximate window with no limits, no reset time, or a window that already reset", () => {
    for (const l of [null, undefined, { fiveHour: null, sevenDay: null }, { fiveHour: { pct: 30, resetsAt: null }, sevenDay: null }, { fiveHour: { pct: 30, resetsAt: NOW - MIN }, sevenDay: null }]) {
      const w = windowsFrom(l as any, NOW);
      expect(w.fiveHour).toMatchObject({ start: NOW - 5 * HOUR, approx: true });
      expect(w.sevenDay).toMatchObject({ start: NOW - 7 * 24 * HOUR, approx: true });
    }
    // the app's sample has a percent but no reset time: the percent is kept, the window is approximate
    expect(windowsFrom({ fiveHour: { pct: 30, resetsAt: null }, sevenDay: null } as any, NOW).fiveHour).toMatchObject({ pct: 30, approx: true });
    expect(windowsFrom(null, NOW).fiveHour.pct).toBeNull();
  });
});

describe("share math", () => {
  const win = { start: NOW - 5 * HOUR, end: NOW, pct: 40 };

  it("splits the used percent by each session's share of cost, and rolls projects up", () => {
    const r = attribute([
      entry("a", "alpha", [[NOW - HOUR, 3]]),
      entry("b", "alpha", [[NOW - HOUR, 1]]),
      entry("c", "beta", [[NOW - 2 * HOUR, 3.2]]),
    ], win);
    expect(r.totalUsd).toBe(7.2);
    expect(r.sessions.map((s) => [s.id, s.share, s.points])).toEqual([["c", 0.4444, 17.78], ["a", 0.4167, 16.67], ["b", 0.1389, 5.56]]);
    expect(r.projects.map((p) => [p.project, p.share, p.points, p.sessions])).toEqual([["alpha", 0.5556, 22.22, 2], ["beta", 0.4444, 17.78, 1]]);
    expect(r.sessions.reduce((a, s) => a + (s.points ?? 0), 0)).toBeCloseTo(40, 1);
  });

  it("rolls subagent transcripts into their parent session", () => {
    const r = attribute([
      entry("a", "alpha", [[NOW - HOUR, 1]]),
      entry("a", "alpha", [[NOW - HOUR, 2], [NOW - 30 * MIN, 1]], { sub: true, label: "agent" }),
      entry("b", "beta", [[NOW - HOUR, 4]]),
    ], win);
    expect(r.sessionCount).toBe(2);
    const a = r.sessions.find((s) => s.id === "a")!;
    expect(a).toMatchObject({ usd: 4, subUsd: 3, turns: 3, share: 0.5, label: "a label" }); // the parent's label, not the subagent's
    expect(a.points).toBe(20);
  });

  it("counts a turn only if it is inside the window; one that began before the start is left out whole", () => {
    const r = attribute([entry("a", "alpha", [[win.start - 1, 100], [win.start, 1], [win.end, 1], [win.end + 1, 100]])], win);
    expect(r.totalUsd).toBe(2);
    expect(r.sessions[0]!.turns).toBe(2);
    // a session with only out-of-window turns doesn't appear at all
    expect(attribute([entry("old", "x", [[win.start - HOUR, 5]]), entry("a", "alpha", [[NOW, 1]])], win).sessions.map((s) => s.id)).toEqual(["a"]);
  });

  it("a single session gets all of it", () => {
    const r = attribute([entry("only", "alpha", [[NOW - HOUR, 2]])], win);
    expect(r.sessionCount).toBe(1);
    expect(r.sessions[0]).toMatchObject({ share: 1, points: 40 });
  });

  it("has no shares or points without usage, and no points without a limit percent", () => {
    const none = attribute([], win);
    expect(none).toMatchObject({ totalUsd: 0, sessionCount: 0, sessions: [], projects: [], othersSessions: null });
    expect(attribute([entry("a", "alpha", [[NOW, 0]])], win).sessionCount).toBe(0); // unpriced turns weigh nothing
    const unknown = attribute([entry("a", "alpha", [[NOW, 1]]), entry("b", "beta", [[NOW, 3]])], { ...win, pct: null });
    expect(unknown.sessions.map((s) => [s.share, s.points])).toEqual([[0.75, null], [0.25, null]]);
    expect(attribute([entry("a", "alpha", [[NOW, 1]])], { ...win, pct: 0 }).sessions[0]!.points).toBeNull();
  });

  it("lists the top N and sums the rest", () => {
    const es = [1, 2, 3, 4, 5].map((n) => entry(`s${n}`, `p${n}`, [[NOW, n]]));
    const r = attribute(es, win, { top: 2 });
    expect(r.sessions.map((s) => s.id)).toEqual(["s5", "s4"]);
    expect(r.othersSessions).toMatchObject({ count: 3, usd: 6 });
    expect(r.othersSessions!.share).toBeCloseTo(0.4, 6);
    expect(r.othersProjects!.count).toBe(3);
  });

  it("attributes both windows; the weekly one sees older turns the 5-hour one doesn't", () => {
    const es = [entry("a", "alpha", [[NOW - 2 * 24 * HOUR, 9], [NOW - HOUR, 1]]), entry("b", "beta", [[NOW - HOUR, 1]])];
    const r = attributeAll(es, limits(50), NOW);
    expect(r.hasLimits).toBe(true);
    expect(r.fiveHour.sessions.map((s) => s.share)).toEqual([0.5, 0.5]);
    expect(r.sevenDay.sessions[0]).toMatchObject({ id: "a", usd: 10 });
    expect(r.sevenDay.sessions[0]!.share).toBeCloseTo(10 / 11, 3);
    expect(attributeAll(es, null, NOW).hasLimits).toBe(false);
  });
});

describe("attribution from transcripts", () => {
  const T0 = Date.now() - 60 * MIN;
  const call = (id: string, min: number, w5m: number, model = "claude-sonnet-4-6", extra: object = {}) => JSON.stringify({
    type: "assistant", timestamp: new Date(T0 + min * MIN).toISOString(), sessionId: "x", cwd: "/Users/x/proj-a", ...extra,
    message: { id, model, role: "assistant", content: [{ type: "text", text: "SECRET-TEXT" }], usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: w5m } },
  });

  it("reads files inside the window, rolls <session>/subagents into the parent, and keeps content out of the state", () => {
    const root = mkdtempSync(join(tmpdir(), "tg-attr-"));
    mkdirSync(join(root, "proj-a", "s1", "subagents"), { recursive: true });
    mkdirSync(join(root, "proj-b"));
    writeFileSync(join(root, "proj-a", "s1.jsonl"), call("m1", 0, 1_000_000) + "\n");
    writeFileSync(join(root, "proj-a", "s1", "subagents", "agent-1.jsonl"), call("a1", 5, 1_000_000, "claude-sonnet-4-6", { isSidechain: true }) + "\n");
    writeFileSync(join(root, "proj-b", "s2.jsonl"), call("m2", 10, 2_000_000, "claude-sonnet-4-6", { cwd: "/Users/x/proj-b" }) + "\n");
    const a = attributionState(root, limits(60, 3 * HOUR), Date.now());
    expect(a.fiveHour.sessions.map((s) => [s.id, s.share, s.points]).sort()).toEqual([["s1", 0.5, 30], ["s2", 0.5, 30]]);
    expect(a.fiveHour.sessions.find((s) => s.id === "s1")!.subUsd).toBeGreaterThan(0);
    expect(a.fiveHour.projects.map((p) => p.project).sort()).toEqual(["proj-a", "proj-b"]);
    const st = buildState(root, { limits: limits(60, 3 * HOUR) }) as any;
    expect(st.attribution.fiveHour.sessionCount).toBe(2);
    expect(JSON.stringify(st.attribution)).not.toContain("SECRET-TEXT");
  });
});

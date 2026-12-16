import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildState } from "../popup.mjs";
import { projectKey, runsState } from "../runsview.mjs";

const NOW = new Date(2026, 10, 12, 15, 0, 0).getTime();
const MIN = 60_000;
const P = "/work/app";
const start = (agent: string, minAgo: number, over: Record<string, unknown> = {}) => ({ v: 1, t: NOW - minAgo * MIN, ev: "start", project: P, session: "s1", agent, type: "Explore", ...over });
const stop = (agent: string, minAgo: number, over: Record<string, unknown> = {}) => ({ ...start(agent, minAgo), ev: "stop", ...over });
const check = (id: string, minAgo: number, over: Record<string, unknown> = {}) => ({ v: 1, t: NOW - minAgo * MIN, kind: "check", id, project: P, session: "s1", running: 3, fiveHourPct: 82, etaMs: null, resetsAt: null, source: "exact", tripped: true, reason: `reason ${id}`, ...over });
const outcome = (id: string, minAgo: number) => ({ v: 1, t: NOW - minAgo * MIN, kind: "outcome", id, outcome: "launched" });

function dir(agents: unknown[] | null, decisions: unknown[] | null) {
  const d = mkdtempSync(join(tmpdir(), "tg-runs-"));
  mkdirSync(join(d, "runs"));
  if (agents) writeFileSync(join(d, "runs", "agents.jsonl"), agents.map((x) => JSON.stringify(x)).join("\n") + "\n");
  if (decisions) writeFileSync(join(d, "runs", "decisions.jsonl"), decisions.map((x) => JSON.stringify(x)).join("\n") + "\n");
  return d;
}

describe("runsState", () => {
  it("returns null when the plugin has written nothing", () => {
    expect(runsState({ dataDir: mkdtempSync(join(tmpdir(), "tg-runs-")), project: P, now: NOW })).toBeNull();
    expect(runsState({ dataDir: "/nonexistent/tollgate", project: P, now: NOW })).toBeNull();
    expect(runsState({ dataDir: dir([start("a", 1)], null), project: null as unknown as string, now: NOW })).toBeNull();
  });
  it("works with only one of the two files", () => {
    expect(runsState({ dataDir: dir([start("a", 1)], null), project: P, now: NOW })?.running).toHaveLength(1);
    expect(runsState({ dataDir: dir(null, [check("x", 1)]), project: P, now: NOW })?.decision?.reason).toBe("reason x");
  });
  it("counts running agents in this project only", () => {
    const s = runsState({ dataDir: dir([start("a", 4), start("b", 2), start("z", 2, { project: "/work/other" })], []), project: P, now: NOW })!;
    expect(s.running.map((x) => x.agent)).toEqual(["a", "b"]);
    expect(runsState({ dataDir: dir([start("z", 2, { project: "/work/other" })], []), project: P, now: NOW })!.running).toEqual([]);
  });
  it("shows a tripped check only while it is recent and the project's latest", () => {
    const recent = runsState({ dataDir: dir([], [check("a", 3)]), project: P, now: NOW })!;
    expect(recent.decision).toMatchObject({ reason: "reason a", fiveHourPct: 82, source: "exact" });
    expect(runsState({ dataDir: dir([], [check("a", 11)]), project: P, now: NOW })!.decision).toBeNull();
    expect(runsState({ dataDir: dir([], [check("a", 3, { tripped: false })]), project: P, now: NOW })!.decision).toBeNull();
    // a later untripped check supersedes an earlier tripped one
    expect(runsState({ dataDir: dir([], [check("a", 5), check("b", 2, { tripped: false })]), project: P, now: NOW })!.decision).toBeNull();
    // another project's check is not ours
    expect(runsState({ dataDir: dir([], [check("a", 3, { project: "/work/other" })]), project: P, now: NOW })!.decision).toBeNull();
    // the user launched anyway: nothing left to decide
    expect(runsState({ dataDir: dir([], [check("a", 3), outcome("a", 2)]), project: P, now: NOW })!.decision).toBeNull();
  });
  it("derives held: tripped, today, no launch within 10 minutes, and no longer pending", () => {
    const s = runsState({
      dataDir: dir([], [
        check("held1", 120), check("launched", 90), outcome("launched", 89), // launched in time
        check("held2", 60), check("late", 50), outcome("late", 30), // launched after 20 min: still held
        check("quiet", 40, { tripped: false }),
        check("pending", 2), // too fresh to call
      ]),
      project: P, now: NOW,
    })!;
    expect(s.today).toEqual({ warnings: 5, held: 3, pending: 1 });
  });
  it("ignores yesterday's warnings and tolerates garbage lines", () => {
    const d = dir([start("a", 1)], [check("old", 26 * 60)]);
    writeFileSync(join(d, "runs", "decisions.jsonl"), "not json\n{\"t\":\"x\"}\n" + JSON.stringify(check("old", 26 * 60)) + "\n", { flag: "a" });
    expect(runsState({ dataDir: d, project: P, now: NOW })!.today).toEqual({ warnings: 0, held: 0, pending: 0 });
  });
});

describe("buildState runs block and the page", () => {
  it("adds st.runs for the session's project, and null without a data dir or plugin data", () => {
    const root = mkdtempSync(join(tmpdir(), "tg-root-")), proj = mkdtempSync(join(tmpdir(), "tg-p-"));
    const T = Date.now();
    mkdirSync(join(root, "p"));
    writeFileSync(join(root, "p", "s1.jsonl"), JSON.stringify({ type: "assistant", timestamp: new Date(T).toISOString(), sessionId: "s1", cwd: proj,
      message: { id: "m1", model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 2, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }) + "\n");
    const key = projectKey(proj)!;
    const data = dir([{ v: 1, t: T - MIN, ev: "start", project: key, session: "s1", agent: "a1", type: "Explore" }], []);
    expect(buildState(root, { now: T, dataDir: data }).runs?.running.map((a: { type: string }) => a.type)).toEqual(["Explore"]);
    expect(buildState(root, { now: T, dataDir: mkdtempSync(join(tmpdir(), "tg-empty-")) }).runs).toBeNull();
    expect(buildState(root, { now: T }).runs).toBeNull();
  });
  it("the page uses the new names and no drift banner", () => {
    const html = readFileSync(new URL("../popup.html", import.meta.url), "utf8");
    expect(html).not.toMatch(/Who used my limit/);
    expect(html).toContain('section("attrib", "Usage by session"');
    expect(html).not.toMatch(/behaves differently|yourDrift/);
    expect(html).toContain('id="agents"');
  });
});

describe("runsState: efficiency", () => {
  const card = (agent: string, minAgo: number, over: Record<string, unknown> = {}) => ({ v: 1, t: NOW - minAgo * MIN, kind: "card", agent, session: "s1", project: P, type: "Explore", model: "claude-sonnet-5-5", requests: 4, usd: 0.5, haikuUsd: 0.04, durationMs: 60_000, readOnly: true, grade: "fair", flags: ["reread"], cacheShare: 0.7, peakCtx: 20_000, resultTokens: 200, ...over });
  it("lists today's report cards here, newest first, and how many more fit", () => {
    const d = dir([start("a", 5)], null);
    writeFileSync(join(d, "runs", "cards.jsonl"), [card("old", 60 * 20), card("x", 30), card("y", 10, { grade: "good", flags: [] }), card("other", 5, { project: "/elsewhere" })].map((x) => JSON.stringify(x)).join("\n") + "\n");
    writeFileSync(join(d, "runs", "calib.json"), JSON.stringify({ v: 1, t: NOW - MIN, pctPerUsd: 4 }));
    const limits = { source: "claude-code", ageMs: 1000, fiveHour: { pct: 40, resetsAt: NOW + 3600_000, eta: null } };
    const r = runsState({ dataDir: d, project: P, now: NOW, limits })!;
    expect(r.recent.map((c) => [c.agent, c.model, c.grade])).toEqual([["y", "Sonnet", "good"], ["x", "Sonnet", "fair"]]);
    expect(r.room).toEqual({ more: 8, perAgentPct: 2 }); // (80 - 40) / (0.5 × 4) = 20, capped at 8
  });
  it("saves the panel's 5-hour measurement as the hooks' calibration", () => {
    const d = dir([start("a", 5)], null);
    runsState({ dataDir: d, project: P, now: NOW, attribution: { fiveHour: { pct: 30, totalUsd: 10, approx: false } } });
    expect(JSON.parse(readFileSync(join(d, "runs", "calib.json"), "utf8")).pctPerUsd).toBe(3);
  });
});

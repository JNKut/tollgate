import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as R from "../runs.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "tollgate-runs-"));
const MIN = 60_000;
const NOW = Date.UTC(2026, 10, 16, 12, 0);
const P = "/work/proj";
const ev = (e: "start" | "stop", agent: string, t: number, extra: object = {}) => ({ v: 1 as const, t, ev: e, project: P, session: "s1", agent, type: "Explore", ...extra });
const win = (pct: number, resetsAt: number | null = NOW + 3 * 60 * MIN, eta: number | null = null) => ({ pct, resetsAt, eta });
const limits = (five: ReturnType<typeof win> | null, source: "claude-code" | "claude-app" = "claude-code", ageMs = 10_000) =>
  ({ source, at: NOW - ageMs, ageMs, fiveHour: five, sevenDay: null }) as any;

describe("runningAgents", () => {
  it("counts starts without stops", () => {
    const e = [ev("start", "a", NOW - 5 * MIN), ev("start", "b", NOW - 4 * MIN), ev("stop", "a", NOW - MIN)];
    expect(R.runningAgents(e, { project: P, now: NOW })).toEqual(["b"]);
  });
  it("a resume (repeated start) does not add a second agent", () => {
    const e = [ev("start", "a", NOW - 9 * MIN), ev("start", "a", NOW - 3 * MIN)];
    expect(R.runningAgents(e, { project: P, now: NOW })).toEqual(["a"]);
  });
  it("a start after a stop (resumed agent) is running again", () => {
    const e = [ev("start", "a", NOW - 9 * MIN), ev("stop", "a", NOW - 8 * MIN), ev("start", "a", NOW - MIN)];
    expect(R.runningAgents(e, { project: P, now: NOW })).toEqual(["a"]);
  });
  it("drops agents whose last start is over 2 hours old", () => {
    const e = [ev("start", "old", NOW - 2 * 60 * MIN - 1), ev("start", "new", NOW - 119 * MIN)];
    expect(R.runningAgents(e, { project: P, now: NOW })).toEqual(["new"]);
  });
  it("ignores internal agents (empty type) and other projects", () => {
    const e = [ev("start", "x", NOW - MIN, { type: "" }), ev("start", "y", NOW - MIN, { project: "/other" }), ev("start", "z", NOW - MIN)];
    expect(R.runningAgents(e, { project: P, now: NOW })).toEqual(["z"]);
  });
  it("logAgentEvent skips internal agents and bad ids, and stores only ids and type", () => {
    const d = tmp();
    expect(R.logAgentEvent(d, { ev: "start", project: P, session: "s1", agent: "a1", type: "" }, NOW)).toBe(false);
    expect(R.logAgentEvent(d, { ev: "start", project: P, session: "s1", agent: "a/../1", type: "Explore" }, NOW)).toBe(false);
    expect(R.logAgentEvent(d, { ev: "start", project: P, session: "s1", agent: "a1", type: "my-plugin:reviewer" }, NOW)).toBe(true);
    expect(R.readAgents(d)).toEqual([{ v: 1, t: NOW, ev: "start", project: P, session: "s1", agent: "a1", type: "my-plugin:reviewer" }]);
  });
});

describe("queueAdvice", () => {
  it("trips at >= 80% with an agent running, exact source", () => {
    const a = R.queueAdvice({ running: 3, limits: limits(win(82)), now: NOW });
    expect(a).toMatchObject({ tripped: true, fiveHourPct: 82, source: "exact" });
    expect(a.reason).toMatch(/3 agents already running here · 5-hour limit 82%/);
    expect(a.reason).toMatch(/Launch another anyway\?/);
  });
  it("does not trip with nothing running, even at 95%", () => {
    expect(R.queueAdvice({ running: 0, limits: limits(win(95)), now: NOW }).tripped).toBe(false);
  });
  it("trips when the ETA comes before the reset, below 80%", () => {
    const a = R.queueAdvice({ running: 1, limits: limits(win(50, NOW + 180 * MIN, NOW + 60 * MIN)), now: NOW });
    expect(a.tripped).toBe(true);
    expect(a.etaMs).toBe(NOW + 60 * MIN);
    expect(a.reason).toMatch(/on pace to run out at .*\(resets /);
  });
  it("does not trip when the ETA is after the reset, and marks the app source estimated", () => {
    const a = R.queueAdvice({ running: 2, limits: limits(win(50, NOW + 60 * MIN, NOW + 90 * MIN), "claude-app"), now: NOW });
    expect(a).toMatchObject({ tripped: false, source: "estimated" });
  });
  it("is limit-aware: 5 agents under the threshold with limit data does not trip", () => {
    expect(R.queueAdvice({ running: 5, limits: limits(win(20)), now: NOW }).tripped).toBe(false);
  });
  it("falls back to the count with no limit data, stale data, or an expired window", () => {
    for (const l of [null, limits(null), limits(win(90), "claude-code", 31 * MIN), limits(win(90, NOW - 1))]) {
      expect(R.queueAdvice({ running: 2, limits: l, now: NOW })).toMatchObject({ tripped: false, source: "none", fiveHourPct: null });
      expect(R.queueAdvice({ running: 3, limits: l, now: NOW })).toMatchObject({ tripped: true, source: "none" });
    }
  });
});

describe("decisions and held", () => {
  const advice = (tripped: boolean) => ({ tripped, reason: "r", fiveHourPct: 85, etaMs: null, resetsAt: null, source: "exact" as const });
  it("derives held from tripped checks with no launch within 10 minutes", () => {
    const d = tmp();
    R.logCheck(d, { id: "t1", project: P, session: "s1", running: 2, advice: advice(true) }, NOW);
    R.logOutcome(d, { id: "t1" }, NOW + 20_000); // asked, user said yes
    R.logCheck(d, { id: "t2", project: P, session: "s1", running: 2, advice: advice(true) }, NOW + MIN); // user said no
    R.logCheck(d, { id: "t3", project: P, session: "s1", running: 0, advice: advice(false) }, NOW + 2 * MIN);
    R.logCheck(d, { id: "t4", project: "/other", session: "s2", running: 4, advice: advice(true) }, NOW + 2 * MIN);
    const s = (now: number) => R.decisionStats(R.readDecisions(d), { project: P, now });
    expect(s(NOW + 5 * MIN)).toEqual({ checks: 3, warnings: 2, held: 0, pending: 1 });
    expect(s(NOW + 12 * MIN)).toEqual({ checks: 3, warnings: 2, held: 1, pending: 0 });
  });
  it("a launch more than 10 minutes after the check does not count as an answer", () => {
    const d = tmp();
    R.logCheck(d, { id: "t1", project: P, session: "s1", running: 2, advice: advice(true) }, NOW);
    R.logOutcome(d, { id: "t1" }, NOW + 11 * MIN);
    expect(R.decisionStats(R.readDecisions(d), { project: P, now: NOW + 20 * MIN }).held).toBe(1);
  });
});

describe("storage", () => {
  it("creates the dir 0700 and files 0600", () => {
    const d = tmp();
    R.logAgentEvent(d, { ev: "start", project: P, session: "s1", agent: "a", type: "Explore" }, NOW);
    expect(statSync(R.runsDir(d)).mode & 0o777).toBe(0o700);
    expect(statSync(join(R.runsDir(d), R.AGENTS_FILE)).mode & 0o777).toBe(0o600);
  });
  it("skips a corrupt or half-written last line and still appends", () => {
    const d = tmp();
    R.logAgentEvent(d, { ev: "start", project: P, session: "s1", agent: "a", type: "Explore" }, NOW);
    const f = join(R.runsDir(d), R.AGENTS_FILE);
    writeFileSync(f, readFileSync(f, "utf8") + "not json\n" + '{"v":1,"t":1,"ev":"sta', { mode: 0o600 });
    expect(R.readAgents(d)).toHaveLength(1);
    expect(R.readAgents(tmp())).toEqual([]);
  });
  it("trims a file over 1 MB to recent entries", () => {
    const d = tmp();
    mkdirSync(R.runsDir(d), { recursive: true });
    const f = join(R.runsDir(d), R.DECISIONS_FILE);
    const old = JSON.stringify({ v: 1, t: NOW - 10 * 24 * 60 * MIN, kind: "check", id: "o", reason: "x".repeat(900) });
    writeFileSync(f, Array(1200).fill(old).join("\n") + "\n", { mode: 0o600 });
    expect(statSync(f).size).toBeGreaterThan(R.MAX_BYTES);
    R.logOutcome(d, { id: "new" }, NOW);
    expect(statSync(f).size).toBeLessThan(1000);
    expect(R.readDecisions(d).map((x) => x.t)).toEqual([NOW]);
  });
});

describe("runSummary", () => {
  it("totals parent, subagents and combined, warnings and held, from transcripts", () => {
    const d = tmp(), home = tmp();
    const tx = (calls: [string, number, boolean?][]) => calls.map(([id, ts, side]) => JSON.stringify({
      type: "assistant", timestamp: new Date(ts).toISOString(), isSidechain: !!side, cwd: P,
      message: { id, model: "claude-sonnet-4-5", usage: { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, content: [] },
    })).join("\n") + "\n";
    const proj = join(home, "projects", "-work-proj");
    mkdirSync(join(proj, "s1", "subagents"), { recursive: true });
    writeFileSync(join(proj, "s1.jsonl"), tx([["p1", NOW - 30 * MIN]]));
    writeFileSync(join(proj, "s1", "subagents", "agent-a1.jsonl"), tx([["x1", NOW - 20 * MIN, true], ["x2", NOW - 19 * MIN, true]]));
    R.logAgentEvent(d, { ev: "start", project: P, session: "s1", agent: "a1", type: "Explore" }, NOW - 20 * MIN);
    R.logAgentEvent(d, { ev: "stop", project: P, session: "s1", agent: "a1", type: "Explore" }, NOW - 18 * MIN);
    R.logAgentEvent(d, { ev: "start", project: P, session: "s1", agent: "a2", type: "Plan" }, NOW - 10 * MIN);
    const adv = { tripped: true, reason: "r", fiveHourPct: 85, etaMs: null, resetsAt: null, source: "exact" as const };
    R.logCheck(d, { id: "t1", project: P, session: "s1", running: 1, advice: adv }, NOW - 9 * MIN);
    const s = R.runSummary({ project: P, since: NOW - 60 * MIN, dataDir: d, appDir: tmp(), claudeHome: home, now: NOW });
    expect(s.agents.map((a) => [a.agent, a.type, a.status, a.durationMs])).toEqual([["a1", "Explore", "done", 2 * MIN], ["a2", "Plan", "running", 10 * MIN]]);
    const price = 3; // sonnet 4.5: $3 per 1M input
    expect(s.agents[0]!.usd).toBeCloseTo(2 * price);
    expect(s.agents[1]!.usd).toBeNull(); // no transcript
    expect(s.parent!.usd).toBeCloseTo(price);
    expect(s.subagents).toMatchObject({ count: 2, costed: 1 });
    expect(s.combined.usd).toBeCloseTo(3 * price);
    expect(s.combined.complete).toBe(false);
    expect(s).toMatchObject({ warnings: 1, held: 0, pending: 1 });
    const text = R.formatSummary(s);
    expect(text).toMatch(/API-equivalent/);
    expect(text).toMatch(/Warnings shown: 1/);
  });
});

describe("hook scripts fail open", () => {
  const scripts = ["pre-agent", "post-agent", "subagent-start", "subagent-stop"];
  const run = (name: string, input: string, home: string) =>
    spawnSync("node", [join(__dirname, "../../../plugin/scripts", `${name}.mjs`)], { input, env: { ...process.env, TOLLGATE_HOME: home, CLAUDE_CODE_ENTRYPOINT: "cli" }, encoding: "utf8", timeout: 5000 });
  it("garbage, empty and mistyped stdin exit 0 with no output and write nothing", () => {
    execFileSync("npm", ["run", "plugin", "--silent"], { cwd: join(__dirname, "../../..") });
    const home = tmp();
    for (const name of scripts) {
      for (const input of ["", "not json", "[]", "null", '{"cwd":123}', '{"cwd":"/definitely/not/here"}', "\u0000\u0001", "{".repeat(10000)]) {
        const r = run(name, input, home);
        expect([name, input.slice(0, 20), r.status]).toEqual([name, input.slice(0, 20), 0]);
        expect(r.stdout).toBe("");
      }
    }
    expect(R.readAgents(home)).toEqual([]);
    expect(R.readDecisions(home)).toEqual([]);
  });
  it("a wrong tool or event is ignored", () => {
    const home = tmp();
    const r = run("pre-agent", JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: tmpdir(), session_id: "s", tool_use_id: "t" }), home);
    expect([r.status, r.stdout]).toEqual([0, ""]);
    expect(R.readDecisions(home)).toEqual([]);
  });
});

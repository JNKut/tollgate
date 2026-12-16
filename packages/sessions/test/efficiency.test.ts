import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as E from "../efficiency.mjs";
import * as R from "../runs.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "tollgate-eff-"));
const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 15, 12, 0);
const iso = (ms: number) => new Date(ms).toISOString();

/** A tiny subagent transcript builder. Each step is one assistant request (with tool uses) plus their results. */
function transcript(steps: { model?: string; ctx?: number; read?: number; tools?: { name: string; input: object; error?: boolean }[]; text?: string }[], prompt = "Map packages/sessions/runs.mjs") {
  const lines: object[] = [{ type: "user", timestamp: iso(NOW - 10 * MIN), message: { role: "user", content: prompt } }];
  steps.forEach((s, i) => {
    const t = NOW - 10 * MIN + (i + 1) * 10_000;
    const ctx = s.ctx ?? 20_000, read = s.read ?? Math.round(ctx * 0.9);
    const content: object[] = (s.tools ?? []).map((u, k) => ({ type: "tool_use", id: `tu${i}_${k}`, name: u.name, input: u.input }));
    if (s.text) content.push({ type: "text", text: s.text });
    lines.push({ type: "assistant", timestamp: iso(t), message: { id: `m${i}`, model: s.model ?? "claude-sonnet-5-5", content, usage: { input_tokens: 10, cache_read_input_tokens: read, cache_creation_input_tokens: ctx - read - 10, output_tokens: 200, cache_creation: { ephemeral_5m_input_tokens: ctx - read - 10, ephemeral_1h_input_tokens: 0 } } } });
    if (s.tools?.length) lines.push({ type: "user", timestamp: iso(t + 1000), message: { role: "user", content: s.tools.map((u, k) => ({ type: "tool_result", tool_use_id: `tu${i}_${k}`, content: "ok", is_error: !!u.error })) } });
  });
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}
const read = (file_path: string) => ({ name: "Read", input: { file_path } });
const bash = (command: string, error = false) => ({ name: "Bash", input: { command }, error });
const card = (over: Partial<E.CardRecord> = {}): E.CardRecord => ({
  v: 1, t: NOW - 60 * MIN, kind: "card", agent: "a", session: "s1", project: "/p", type: "Explore", model: "claude-sonnet-5-5", requests: 5,
  usd: 0.4, haikuUsd: 0.03, durationMs: 60_000, readOnly: true, grade: "good", flags: [], cacheShare: 0.8, peakCtx: 30_000, resultTokens: 300, ...over,
});
const noLimit = { tripped: false, reason: "0 agents already running here · no plan-limit data, under 3", fiveHourPct: null, etaMs: null, resetsAt: null, source: "none" as const };
const noHist = { suggested: 0, accepted: 0, declined: 0, declinedHere: 0, hurt: 0 };

describe("report card", () => {
  it("a clean read-only agent on Sonnet is graded on Haiku fit", () => {
    const c = E.agentCard(E.profileTranscript(transcript([{ tools: [read("/r/a.ts"), read("/r/b.ts")] }, { text: "Found it at a.ts:10" }])));
    expect(c.readOnly).toBe(true);
    expect(c.requests).toBe(2);
    expect(c.fit?.model).toBe("haiku");
    expect(c.fit!.saves).toBeGreaterThan(0);
    expect(c.haikuUsd).toBeLessThan(c.usd);
    expect(c.files).toEqual(["/r/a.ts", "/r/b.ts"]);
  });
  it("flags re-reads, failing retries, polling, a long report and a huge context", () => {
    const steps = [
      { tools: [read("/r/x/popup.html"), read("/r/x/popup.html"), read("/r/x/popup.html")] },
      { tools: [bash("npm test", true), bash("npm test", true)] },
      { tools: [bash("sleep 5 && curl localhost"), bash("sleep 5 && curl localhost"), bash("sleep 10; ls")] },
      { ctx: 160_000, text: "x".repeat(12_000) },
    ];
    const c = E.agentCard(E.profileTranscript(transcript(steps)));
    const kinds = c.flags.map((f) => f.kind);
    expect(kinds).toEqual(expect.arrayContaining(["reread", "retry", "poll", "bigreport", "bigcontext"]));
    expect(c.flags.find((f) => f.kind === "reread")!.text).toMatch(/popup\.html 3×/);
    expect(c.readOnly).toBe(false); // npm test isn't a read-only command
    expect(c.fit).toBeNull();
    expect(c.grade).toBe("poor");
  });
  it("reading a file in pages is not a re-read", () => {
    const c = E.agentCard(E.profileTranscript(transcript([{ tools: [1, 2, 3, 4].map((o) => ({ name: "Read", input: { file_path: "/r/big.ts", offset: o * 100, limit: 100 } })) }])));
    expect(c.flags.map((f) => f.kind)).not.toContain("reread");
  });
  it("an edit makes it not read-only; Haiku agents get no fit", () => {
    expect(E.agentCard(E.profileTranscript(transcript([{ tools: [{ name: "Edit", input: { file_path: "/r/a" } }] }]))).readOnly).toBe(false);
    expect(E.agentCard(E.profileTranscript(transcript([{ model: "claude-haiku-5-5", tools: [read("/r/a")] }]))).fit).toBeNull();
  });
  it("chained read-only Bash commands (cd && grep | head) stay read-only", () => {
    for (const cmd of ["cd /r/pkg && grep -rn foo . | head -20", "cd /r && find . -name 'x*' -not -path '*/node_modules/*'; sed -n 1,40p a.mjs", "grep -rn foo /r 2>/dev/null | wc -l", "cd /r\nls", "cd /r", `cd /r && grep -rniE "runaway|repeat|streak" --include=*.ts .`, "grep -n 'a->b' x.mjs | head"])
      expect(E.readOnlyBash(cmd), cmd).toBe(true);
    for (const cmd of ["cd /r && npm test", "cd /r && rm -rf dist", "grep foo a > b", "find . -name '*.tmp' -delete", "find . -exec touch {} \\;", "ls && sleep 5", "grep 'a|b' x > out", "echo \"x\" | sh", ""])
      expect(E.readOnlyBash(cmd), cmd).toBe(false);
    const c = E.agentCard(E.profileTranscript(transcript([{ tools: [bash("cd /r/pkg && grep -rn foo . | head"), bash("cd /r/pkg && sed -n 18,60p runaway.mjs")] }])));
    expect(c.readOnly).toBe(true);
  });
  it("a report handed back with SubagentHandback counts as the final report", () => {
    const report = "x".repeat(12_000);
    const c = E.agentCard(E.profileTranscript(transcript([{ tools: [read("/r/a.ts")] }, { tools: [{ name: "SubagentHandback", input: { message: report } }] }])));
    expect(c.resultTokens).toBe(3_000);
    expect(c.flags.map((f) => f.kind)).toContain("bigreport");
    expect(c.readOnly).toBe(true);
  });
  it("low cache use is flagged after 5 requests", () => {
    const c = E.agentCard(E.profileTranscript(transcript(Array.from({ length: 6 }, () => ({ ctx: 20_000, read: 2_000 })))));
    expect(c.flags.map((f) => f.kind)).toContain("lowcache");
  });
  it("the stored record has no paths, prompt or flag text", () => {
    const c = E.agentCard(E.profileTranscript(transcript([{ tools: [read("/secret/dir/a.ts"), read("/secret/dir/a.ts"), read("/secret/dir/a.ts")] }], "do the thing in /secret/dir")));
    const rec = JSON.stringify(E.cardRecord(c, { agent: "a1", session: "s1", project: "/p", type: "Explore" }));
    expect(rec).not.toMatch(/secret|a\.ts|do the thing/);
    expect(rec).toMatch(/"flags":\["reread"\]/);
  });
  it("garbage transcripts don't throw", () => {
    expect(E.profileTranscript("not json\n{}\n[1]\n").calls).toEqual([]);
    expect(E.cardForFile("/definitely/not/here.jsonl")).toBeNull();
  });
});

describe("cards on disk", () => {
  it("saves once per agent, 0600", () => {
    const home = tmp();
    const c = E.agentCard(E.profileTranscript(transcript([{ tools: [read("/r/a")] }])));
    expect(E.saveCard(home, c, { agent: "a1", session: "s1", project: "/p", type: "Explore" }, NOW)).toBe(true);
    expect(E.saveCard(home, c, { agent: "a1", session: "s1", project: "/p", type: "Explore" }, NOW)).toBe(false);
    expect(E.readCards(home)).toHaveLength(1);
  });
  it("settings default on, round-trip, ignore junk", () => {
    const home = tmp();
    expect(E.readSettings(home)).toEqual({ models: true, brief: true, fold: true });
    E.writeSettings(home, { models: false, junk: 1 } as any);
    expect(E.readSettings(home)).toEqual({ models: false, brief: true, fold: true });
  });
  it("calibration is used for a day", () => {
    const home = tmp();
    expect(E.saveCalib(home, { pct: 30, usd: 15 }, NOW)).toBe(true);
    expect(E.readCalib(home, NOW + 60 * MIN)).toBe(2);
    expect(E.readCalib(home, NOW + 25 * 60 * MIN)).toBeNull();
    expect(E.saveCalib(home, { pct: 30, usd: 0 }, NOW)).toBe(false);
  });
  it("backfills cards from finished transcripts with .meta.json", () => {
    const home = tmp(), claude = tmp();
    const dir = join(claude, "projects", "-p", "sess1", "subagents");
    mkdirSync(dir, { recursive: true });
    const text = transcript([{ tools: [read("/r/a")] }]).replace(/"type":"user"/, '"cwd":"/p","type":"user"');
    writeFileSync(join(dir, "agent-abc.jsonl"), text);
    writeFileSync(join(dir, "agent-abc.meta.json"), JSON.stringify({ agentType: "Explore", finished: true }));
    writeFileSync(join(dir, "agent-unfinished.jsonl"), text);
    writeFileSync(join(dir, "agent-unfinished.meta.json"), JSON.stringify({ agentType: "Explore", finished: false }));
    expect(E.backfillCards(home, claude, (cwd) => cwd, Date.now())).toBe(1);
    expect(E.backfillCards(home, claude, (cwd) => cwd, Date.now())).toBe(0);
    expect(E.readCards(home)[0]).toMatchObject({ agent: "abc", session: "sess1", project: "/p", type: "Explore", readOnly: true });
  });
});

describe("model fit (asks before Haiku)", () => {
  const hist = [card({ agent: "1" }), card({ agent: "2" }), card({ agent: "3" })];
  const ti = { subagent_type: "Explore", description: "find callers", prompt: "Where is queueAdvice called?" };
  it("suggests Haiku for a type with read-only history", () => {
    const f = E.modelFit({ toolInput: { ...ti, subagent_type: "finder" }, cards: hist.map((c) => ({ ...c, type: "finder" })), history: noHist, now: NOW });
    expect(f.suggest).toBe(true);
    expect(f.estHaikuUsd).toBeLessThan(f.estUsd!);
  });
  it("Explore is read-only by design even without history", () => {
    expect(E.modelFit({ toolInput: ti, cards: [], history: noHist, now: NOW }).suggest).toBe(true);
  });
  it("never when Claude named a model, the parent is on Haiku, or the task asks for changes", () => {
    expect(E.modelFit({ toolInput: { ...ti, model: "sonnet" }, cards: hist, history: noHist, now: NOW }).suggest).toBe(false);
    expect(E.modelFit({ toolInput: ti, parentModel: "claude-haiku-5-5", cards: hist, history: noHist, now: NOW }).suggest).toBe(false);
    expect(E.modelFit({ toolInput: { ...ti, prompt: "Fix the bug in runs.mjs" }, cards: hist, history: noHist, now: NOW }).suggest).toBe(false);
  });
  it("learns: no repeat after a no in this session, stops after repeated declines", () => {
    expect(E.modelFit({ toolInput: ti, cards: hist, history: { ...noHist, declinedHere: 1 }, now: NOW }).suggest).toBe(false);
    expect(E.modelFit({ toolInput: ti, cards: hist, history: { ...noHist, declined: 2 }, now: NOW }).suggest).toBe(false);
  });
  it("a Haiku run that went badly raises the bar to all-read-only history", () => {
    const mixed = [...hist, card({ agent: "4", readOnly: false })].map((c) => ({ ...c, type: "finder" }));
    expect(E.modelFit({ toolInput: { ...ti, subagent_type: "finder" }, cards: mixed, history: noHist, now: NOW }).suggest).toBe(true);
    expect(E.modelFit({ toolInput: { ...ti, subagent_type: "finder" }, cards: mixed, history: { ...noHist, hurt: 1 }, now: NOW }).suggest).toBe(false);
  });
  it("suggestionHistory counts accepted, declined and hurt", () => {
    const decisions = [
      { kind: "check", id: "t1", t: NOW - 30 * MIN, session: "s1", type: "Explore", suggest: "haiku" },
      { kind: "outcome", id: "t1", t: NOW - 20 * MIN, model: "claude-haiku-5-5", agent: "h1" },
      { kind: "check", id: "t2", t: NOW - 10 * MIN, session: "s1", type: "Explore", suggest: "haiku" },
    ];
    const h = E.suggestionHistory({ decisions, agents: [], cards: [card({ agent: "h1", model: "claude-haiku-5-5", grade: "poor" })], type: "Explore", session: "s1", now: NOW });
    expect(h).toEqual({ suggested: 2, accepted: 1, declined: 1, declinedHere: 1, hurt: 1 });
  });
});

describe("overlap and capacity", () => {
  it("finds path-like words", () => {
    expect(E.pathTokens("Fix packages/sessions/runs.mjs and popup.html, see https://x.y/z and README.md")).toEqual(["packages/sessions/runs.mjs", "popup.html"]);
  });
  it("matches the new prompt against a running agent's prompt and files", () => {
    expect(E.overlapWith("Add tests for runs.mjs", { prompt: "Review the plugin", files: ["/repo/packages/sessions/runs.mjs"] })).toEqual({ shared: ["runs.mjs"], strong: true });
    expect(E.overlapWith("Look at packages/canary", { prompt: "Audit packages/canary/src", files: [] }).shared).toEqual(["canary"]);
    expect(E.overlapWith("Write docs", { prompt: "anything", files: ["/a.ts"] })).toEqual({ shared: [], strong: false });
  });
  it("capacity: how many more fit before 80%", () => {
    expect(E.capacity({ pct: 40, pctPerUsd: 2, agentUsd: 5 })).toEqual({ more: 4, perAgentPct: 10 });
    expect(E.capacity({ pct: 79, pctPerUsd: 2, agentUsd: 5 })!.more).toBe(0);
    expect(E.capacity({ pct: 0, pctPerUsd: 1, agentUsd: 0.01 })!.more).toBe(E.MAX_AT_ONCE);
    expect(E.capacity({ pct: null, pctPerUsd: 2, agentUsd: 5 })).toBeNull();
    expect(E.capacity({ pct: 40, pctPerUsd: null, agentUsd: 5 })).toBeNull();
    expect(E.capacity({ pct: 35, pctPerUsd: 2, agentUsd: 1, runsOutBeforeReset: true })).toEqual({ more: 0, perAgentPct: 2, pace: true });
    expect(E.runsOut({ eta: NOW + 60 * MIN, resetsAt: NOW + 120 * MIN }, NOW)).toBe(true);
    expect(E.runsOut({ eta: null, resetsAt: NOW + 120 * MIN }, NOW)).toBe(false);
  });
});

describe("launch advice", () => {
  const sib = (prompt: string, files: string[] = []): E.Sibling => ({ agent: "a1", type: "Explore", t: NOW - 2 * MIN, prompt, files });
  it("alongside: no ask, says how many more fit", () => {
    const a = E.launchAdvice({ limit: noLimit, running: [sib("docs")], toolInput: { prompt: "look at packages/canary" }, fit: null, cap: { more: 3, perAgentPct: 4 }, now: NOW });
    expect(a).toMatchObject({ verdict: "alongside", ask: false, suggest: null, capacity: 3 });
    expect(a.lines.join()).toMatch(/Room for about 3 more agents/);
  });
  it("fold: a strong overlap asks, and tells main Claude to reuse the agent", () => {
    const a = E.launchAdvice({ limit: noLimit, running: [sib("Audit runs.mjs", ["/r/packages/sessions/runs.mjs"])], toolInput: { prompt: "Add tests for runs.mjs" }, fit: null, cap: null, now: NOW });
    expect(a).toMatchObject({ verdict: "fold", ask: true, shared: ["runs.mjs"] });
    expect(E.askReason(a)).toMatch(/Overlaps with the Explore agent started 2 min ago.*Launch a separate agent anyway\?$/);
    expect(a.note).toMatch(/SendMessage/);
  });
  it("fold doesn't ask when that check is off", () => {
    const a = E.launchAdvice({ limit: noLimit, running: [sib("Audit runs.mjs")], toolInput: { prompt: "tests for runs.mjs" }, fit: null, cap: null, settings: { models: true, brief: true, fold: false }, now: NOW });
    expect(a).toMatchObject({ verdict: "fold", ask: false });
  });
  it("wait when the limit rule trips; too-many when one more would cross 80%", () => {
    const tripped = { ...noLimit, tripped: true, reason: "1 agent already running here · 5-hour limit 85%. Launch another anyway?" };
    expect(E.launchAdvice({ limit: tripped, running: [], toolInput: {}, fit: null, cap: null, now: NOW })).toMatchObject({ verdict: "wait", ask: true });
    expect(E.launchAdvice({ limit: noLimit, running: [], toolInput: {}, fit: null, cap: { more: 0, perAgentPct: 6 }, now: NOW })).toMatchObject({ verdict: "too-many", ask: true });
  });
  it("a Haiku suggestion asks and explains how to keep the original model", () => {
    const a = E.launchAdvice({ limit: noLimit, running: [], toolInput: { prompt: "find x" }, fit: { suggest: true, why: "Explore agents only search and read", estUsd: 0.4, estHaikuUsd: 0.03 }, cap: null, now: NOW });
    expect(a).toMatchObject({ ask: true, suggest: "haiku" });
    expect(E.askReason(a)).toMatch(/Run this on Haiku\? Explore agents only search and read \(~\$0\.03 instead of ~\$0\.40\)\. Approve to launch on Haiku; say no to keep the original model/);
    expect(E.launchAdvice({ limit: noLimit, running: [], toolInput: {}, fit: { suggest: true, why: "x" }, cap: null, settings: { models: false, brief: true, fold: true }, now: NOW }).suggest).toBeNull();
  });
});

describe("launch advice wording", () => {
  const sib = (prompt: string, files: string[] = []): E.Sibling => ({ agent: "a1", type: "Explore", t: NOW - 2 * MIN, prompt, files });
  it("doesn't repeat the running count from the limit rule; dedupes shared names", () => {
    const tripped = { ...noLimit, tripped: true, reason: "1 agent already running here · 5-hour limit 85%. Launch another anyway?" };
    const a = E.launchAdvice({ limit: tripped, running: [sib("x packages/sessions/runs.mjs and /r/packages/sessions/runs.mjs")], toolInput: { prompt: "list exports of packages/sessions/runs.mjs" }, fit: null, cap: null, now: NOW });
    const r = E.askReason(a);
    expect(r.match(/running here/g)).toHaveLength(1);
    expect(r).toMatch(/5-hour limit 85% ·/);
    expect(a.shared).toEqual(["runs.mjs"]);
  });
  it("can't ask: never suggests a model change and never asks", () => {
    const a = E.launchAdvice({ limit: noLimit, running: [], toolInput: {}, fit: { suggest: true, why: "x" }, cap: null, canAsk: false, now: NOW });
    expect([a.ask, a.suggest]).toEqual([false, null]);
    expect(E.askReason(a)).not.toMatch(/Haiku/);
  });
});

describe("start brief", () => {
  it("always asks for a short report; adds sibling files and past waste for the type", () => {
    const cards = [card({ agent: "1", flags: ["reread"] }), card({ agent: "2", flags: ["reread", "bigreport"] }), card({ agent: "3", flags: ["bigreport"] })];
    const b = E.startBrief({ type: "Explore", siblings: [{ agent: "x", type: "Plan", t: NOW, prompt: "", files: ["/r/a/runs.mjs", "/r/b/popup.html"] }], cards, now: NOW });
    expect(b).toMatch(/under ~300 words/);
    expect(b).toMatch(/reading: runs\.mjs, popup\.html/);
    expect(b).toMatch(/Past Explore agents here re-read the same files, wrote long final reports/);
    expect(E.startBrief({ type: "Explore", siblings: [], cards: [], now: NOW })).not.toMatch(/Past|reading:/);
  });
});

describe("split plan", () => {
  it("groups tasks that share files, offers Haiku to read-only groups, caps at capacity", () => {
    const p = E.planSplit([
      { name: "map auth", paths: ["src/auth/"] },
      { name: "fix login", paths: ["src/auth/login.ts"], edits: true },
      { name: "docs", paths: ["docs/guide.md"] },
      { name: "perf", paths: ["src/db/"] },
    ], { cap: { more: 2, perAgentPct: 5 } });
    expect(p.groups.map((g) => g.tasks)).toEqual([["map auth", "fix login"], ["docs"], ["perf"]]);
    expect(p.groups.map((g) => g.model)).toEqual([null, "haiku", "haiku"]);
    expect([p.atOnce, p.queued]).toEqual([2, 1]);
  });
  it("falls back to 3 at once without limit data", () => {
    const p = E.planSplit(Array.from({ length: 5 }, (_, i) => ({ name: `t${i}`, paths: [`dir${i}/x.ts`] })));
    expect([p.groups.length, p.atOnce, p.queued]).toEqual([5, 3, 2]);
    expect(p.why).toMatch(/no limit data/);
  });
});

describe("hook scripts", () => {
  const root = join(__dirname, "../../..");
  const run = (name: string, input: object, home: string, env: object = {}) =>
    spawnSync("node", [join(root, "plugin/scripts", `${name}.mjs`)], { input: JSON.stringify(input), env: { ...process.env, TOLLGATE_HOME: home, CLAUDE_CODE_ENTRYPOINT: "cli", ...env }, encoding: "utf8", timeout: 5000 });
  const base = (home: string) => ({ cwd: home, session_id: "s1", transcript_path: join(home, "proj", "s1.jsonl") });
  it("pre-agent offers Haiku for an Explore launch: ask + updatedInput, logged", () => {
    execFileSync("npm", ["run", "plugin", "--silent"], { cwd: root });
    const home = tmp();
    const ti = { subagent_type: "Explore", description: "find callers", prompt: "Where is queueAdvice called?" };
    const r = run("pre-agent", { ...base(home), hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "tu1", permission_mode: "default", model: "claude-opus-5-5", tool_input: ti }, home);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout).hookSpecificOutput;
    expect(out.permissionDecision).toBe("ask");
    expect(out.updatedInput).toEqual({ ...ti, model: "haiku" });
    expect(out.permissionDecisionReason).toMatch(/Run this on Haiku\?/);
    expect(R.readDecisions(home)[0]).toMatchObject({ kind: "check", type: "Explore", suggest: "haiku", verdict: "alongside", tripped: true });
  });
  it("after a no, the same session isn't asked again for that type", () => {
    const home = tmp();
    const ti = { subagent_type: "Explore", description: "find", prompt: "Where is x?" };
    const inp = { ...base(home), hook_event_name: "PreToolUse", tool_name: "Agent", permission_mode: "default", tool_input: ti };
    run("pre-agent", { ...inp, tool_use_id: "tu1" }, home);
    // no SubagentStart followed: the person said no
    const second = R.readDecisions(home);
    expect(second).toHaveLength(1);
    const decisions = second.map((d) => ({ ...d, t: d.t - 10_000 }));
    writeFileSync(join(home, "runs", "decisions.jsonl"), decisions.map((d) => JSON.stringify(d)).join("\n") + "\n");
    const r = run("pre-agent", { ...inp, tool_use_id: "tu2" }, home);
    expect(r.stdout).toBe("");
  });
  it("dontAsk mode never asks or changes the model", () => {
    const home = tmp();
    const r = run("pre-agent", { ...base(home), hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "tu1", permission_mode: "dontAsk", tool_input: { subagent_type: "Explore", prompt: "find x" } }, home);
    expect(r.stdout).toBe("");
    expect(R.readDecisions(home)[0]).toMatchObject({ tripped: false, suggest: null });
  });
  it("subagent-start briefs the agent; subagent-stop writes a card; post-agent reports waste to main Claude", () => {
    const home = tmp();
    const sdir = join(home, "proj", "s1", "subagents");
    mkdirSync(sdir, { recursive: true });
    const tx = join(sdir, "agent-ag1.jsonl");
    writeFileSync(tx, transcript([{ tools: [read("/r/a.ts"), read("/r/a.ts"), read("/r/a.ts")] }, { text: "done" }]));
    const s = run("subagent-start", { ...base(home), hook_event_name: "SubagentStart", agent_id: "ag1", agent_type: "Explore" }, home);
    expect(JSON.parse(s.stdout).hookSpecificOutput).toMatchObject({ hookEventName: "SubagentStart", additionalContext: expect.stringMatching(/short report/) });
    run("subagent-stop", { ...base(home), hook_event_name: "SubagentStop", agent_id: "ag1", agent_type: "Explore", agent_transcript_path: tx }, home);
    expect(E.readCards(home)[0]).toMatchObject({ agent: "ag1", type: "Explore", flags: ["reread"] });
    const p = run("post-agent", { ...base(home), hook_event_name: "PostToolUse", tool_name: "Agent", tool_use_id: "tu1", tool_response: { status: "completed", agentId: "ag1", agentType: "Explore", resolvedModel: "claude-sonnet-5-5" } }, home);
    expect(JSON.parse(p.stdout).hookSpecificOutput.additionalContext).toMatch(/report card.*re-read a\.ts 3×/);
    expect(R.readDecisions(home).at(-1)).toMatchObject({ kind: "outcome", id: "tu1", model: "claude-sonnet-5-5", agent: "ag1" });
  });
  it("split.mjs prints a plan; bad input gets usage, not a crash", () => {
    const home = tmp();
    const sp = (input: string) => spawnSync("node", [join(root, "plugin/scripts/split.mjs")], { input, env: { ...process.env, TOLLGATE_HOME: home, CLAUDE_CONFIG_DIR: tmp() }, encoding: "utf8", timeout: 10_000 });
    const ok = sp(JSON.stringify({ tasks: [{ name: "a", paths: ["src/x.ts"] }, { name: "b", paths: ["src/x.ts"], edits: true }, { name: "c", paths: ["lib/"] }] }));
    expect(ok.stdout).toMatch(/3 tasks → 2 agents, run 2 at once/);
    expect(ok.stdout).toMatch(/Agent 1: a \+ b/);
    expect(sp("nope").stdout).toMatch(/couldn't plan/);
    expect(sp("{}").stdout).toMatch(/pass \{"tasks"/);
  });
});

describe("summary", () => {
  it("formats grades, shared-file pairs and Haiku savings", () => {
    const home = tmp();
    const dir = join(home, "tx");
    mkdirSync(dir);
    const files = ["/r/a.ts", "/r/b.ts", "/r/c.ts"].map(read);
    writeFileSync(join(dir, "1.jsonl"), transcript([{ tools: files }]));
    writeFileSync(join(dir, "2.jsonl"), transcript([{ tools: files }]));
    const agents = ["1", "2"].map((id) => ({ agent: id, session: "s1", type: "Explore", start: NOW, stop: NOW, durationMs: 1, status: "done", usd: 1, calls: 1, unpriced: 0, file: join(dir, `${id}.jsonl`) }));
    const s = { scope: { project: "/p" }, since: 0, now: NOW, agents };
    const eff = E.efficiencySummary(s, { dataDir: home, now: NOW });
    const text = E.formatEfficiency(s, eff);
    expect(text).toMatch(/Graded 2 agents/);
    expect(text).toMatch(/one agent could have done both/);
    expect(text).toMatch(/3 shared, e\.g\. a\.ts, b\.ts, c\.ts/);
    expect(text).toMatch(/Haiku would have saved about/);
  });
  it("hook files stay private (0600)", () => {
    const home = tmp();
    E.saveCard(home, E.agentCard(E.profileTranscript(transcript([{}]))), { agent: "a", session: "s", project: "/p", type: "Explore" }, NOW);
    E.writeSettings(home, { brief: false });
    E.saveCalib(home, { pct: 10, usd: 1 }, NOW);
    for (const f of ["cards.jsonl", "settings.json", "calib.json"]) {
      const mode = (require("node:fs").statSync(join(home, "runs", f)).mode & 0o777).toString(8);
      expect([f, mode]).toEqual([f, "600"]);
    }
    expect(readFileSync(join(home, "runs", "settings.json"), "utf8")).toBe('{"models":true,"brief":false,"fold":true}');
  });
});

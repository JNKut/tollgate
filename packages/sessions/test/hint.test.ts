import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { guardOutput, hintOutput, readCurrent, saveCurrent, type SwitchInput } from "../hint.mjs";
import { HINTS_FILE, SWITCHES_FILE, switchAdvice, switchSummary, writeConfig } from "../modelfit.mjs";
import { readHints } from "../modelfit.mjs";
import { guardInstalled, hintInstalled, installGuard, installHint, removeGuard, removeHint } from "../setup.mjs";
import { render } from "../statusline.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "tollgate-hint-"));
const NOW = Date.UTC(2026, 10, 16, 12, 0);
const MIN = 60_000;
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

/** A session log whose last turn was on `model` with `context` tokens, `ago` ms before NOW. */
function log(dir: string, { model = "claude-opus-5-5", context = 300_000, ago = MIN } = {}) {
  const p = join(dir, "session.jsonl");
  const ts = new Date(NOW - ago).toISOString();
  writeFileSync(p, [
    { type: "user", timestamp: new Date(NOW - ago - 1000).toISOString(), sessionId: "s1", message: { role: "user", content: "earlier" } },
    { type: "assistant", timestamp: ts, sessionId: "s1", promptCacheRequested: "1h", message: { id: "m1", model, role: "assistant", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 2, cache_read_input_tokens: context, cache_creation_input_tokens: 100, cache_creation: { ephemeral_1h_input_tokens: 100, ephemeral_5m_input_tokens: 0 }, output_tokens: 50 } } },
  ].map((x) => JSON.stringify(x)).join("\n") + "\n");
  return p;
}

describe("model hint hook", () => {
  it("says nothing when off, on bad input, for slash commands and for prompts it didn't get from the person", () => {
    const data = tmp();
    const input = { prompt: "list the files", session_id: "s1" };
    saveCurrent(data, "s1", "claude-opus-5-5", NOW);
    expect(hintOutput(input, { dataDir: data, now: NOW })).toBeNull(); // off by default
    writeConfig(data, { hint: "tip" });
    expect(hintOutput({}, { dataDir: data, now: NOW })).toBeNull();
    expect(hintOutput({ ...input, prompt: 42 }, { dataDir: data, now: NOW })).toBeNull();
    expect(hintOutput({ ...input, prompt: "/model sonnet" }, { dataDir: data, now: NOW })).toBeNull();
    expect(hintOutput({ ...input, source: "loop_wakeup" }, { dataDir: data, now: NOW })).toBeNull();
    expect(hintOutput({ ...input, session_id: "unknown" }, { dataDir: data, now: NOW })).toBeNull(); // model unknown
    expect(hintOutput({ ...input, prompt: "refactor the whole parser into modules" }, { dataDir: data, now: NOW })).toBeNull();
  });

  it("tip mode: the prompt goes through with a tip, logged without its text", () => {
    const data = tmp();
    writeConfig(data, { hint: "tip" });
    saveCurrent(data, "s1", "claude-opus-5-5", NOW); // a fresh session: no log yet, so switching is free
    let relearned = 0;
    const out = hintOutput({ prompt: "list the zebra files", session_id: "s1" }, { dataDir: data, now: NOW, relearn: () => relearned++ });
    expect(out).toEqual({ systemMessage: expect.stringMatching(/^Tollgate: Sonnet .*\/model sonnet/) });
    expect(relearned).toBe(1); // no index yet: learn in the background
    expect(readHints(data)).toEqual([expect.objectContaining({ session: "s1", to: "sonnet", mode: "tip" })]);
    expect(readFileSync(join(data, HINTS_FILE), "utf8")).not.toContain("zebra");
  });

  it("uses the session log's model and cache: a big warm context means no hint, an expired one means a free switch", () => {
    const data = tmp(), dir = tmp();
    writeConfig(data, { hint: "tip" });
    const warm = log(dir, { context: 300_000, ago: MIN });
    expect(hintOutput({ prompt: "list the files", session_id: "s1", transcript_path: warm }, { dataDir: data, now: NOW })).toBeNull();
    const cold = log(tmp(), { context: 300_000, ago: 2 * 3600_000 });
    expect((hintOutput({ prompt: "list the files", session_id: "s1", transcript_path: cold }, { dataDir: data, now: NOW }) as { systemMessage: string }).systemMessage).toMatch(/costs nothing extra/);
    // already switched to Sonnet (status line saw it after the last turn): nothing cheaper to suggest for this prompt
    saveCurrent(data, "s1", "claude-sonnet-5-5", NOW - 1000);
    expect(hintOutput({ prompt: "list the files", session_id: "s1", transcript_path: cold }, { dataDir: data, now: NOW })).toBeNull();
  });

  it("ask-first mode holds the prompt once; sending it again lets it through", () => {
    const data = tmp();
    writeConfig(data, { hint: "ask" });
    saveCurrent(data, "s1", "claude-opus-5-5", NOW);
    const input = { prompt: "list the files", session_id: "s1" };
    const first = hintOutput(input, { dataDir: data, now: NOW }) as { decision: string; reason: string };
    expect(first.decision).toBe("block");
    expect(first.reason).toMatch(/back in the box: press Enter/);
    expect(hintOutput(input, { dataDir: data, now: NOW + 20_000 })).toBeNull();
    // after that, the same prompt is held again; and an old hold doesn't count
    expect(hintOutput(input, { dataDir: data, now: NOW + 30_000 })).toMatchObject({ decision: "block" });
    expect(hintOutput(input, { dataDir: data, now: NOW + 5 * MIN })).toMatchObject({ decision: "block" });
    expect(readHints(data)).toHaveLength(3);
  });

  it("the status line remembers each session's model, writing only when it changes", () => {
    const data = tmp();
    expect(saveCurrent(data, "a", "claude-opus-5-5", NOW)).toBe(true);
    expect(saveCurrent(data, "a", "claude-opus-5-5", NOW + 1)).toBe(false);
    render({ transcript_path: join(data, "none.jsonl"), session_id: "b", model: { id: "claude-sonnet-5-5" } }, NOW, { dataDir: data });
    expect(readCurrent(data)).toEqual({ a: { model: "claude-opus-5-5", at: NOW }, b: { model: "claude-sonnet-5-5", at: NOW } });
  });

  it("the status line points at Sonnet when a limit is close and you're on Opus", () => {
    const rl = { five_hour: { used_percentage: 93, resets_at: (NOW + 60 * MIN) / 1000 } };
    const opus = plain(render({ transcript_path: join(tmp(), "none.jsonl"), model: { id: "claude-opus-5-5" }, rate_limits: rl }, NOW, { dataDir: tmp() }));
    expect(opus).toMatch(/5-hour limit 93% used.*small tasks: \/model sonnet/);
    const sonnet = plain(render({ transcript_path: join(tmp(), "none.jsonl"), model: { id: "claude-sonnet-5-5" }, rate_limits: rl }, NOW, { dataDir: tmp() }));
    expect(sonnet).not.toMatch(/\/model/);
    // a big warm session on Opus: switching now is the expensive move
    const dir = tmp();
    const big = plain(render({ transcript_path: log(dir, { context: 300_000, ago: MIN }), model: { id: "claude-opus-5-5" }, rate_limits: rl }, NOW, { dataDir: tmp() }));
    expect(big).toMatch(/next task: \/clear, then \/model sonnet/);
  });
});

describe("switch guard", () => {
  const sw = (o: Partial<SwitchInput> = {}): SwitchInput => ({
    hook_event_name: "PreModelSwitch", session_id: "s1", from_model: "claude-opus-5-5", to_model: "claude-sonnet-5-5",
    requested_model: "sonnet", source: "command", context_tokens: 190_000, prompt_cache_warm: true, cache_ttl: "1h", estimated_cache_write_usd: 0.76, ...o,
  });

  it("puts the extra cost and the payoff into Claude Code's question", () => {
    // 190k warm on Opus, 1h cache: Sonnet writes 190k at $4/M instead of Opus reading it at $0.20/M
    const a = switchAdvice({ from: "claude-opus-5-5", to: "claude-sonnet-5-5", context: 190_000, warm: true, ttl: 3600_000 })!;
    expect(a.decision).toBe("ask");
    expect(a.cost).toBeCloseTo(0.722, 3);
    // a quick turn (2 calls re-reading 190k, 800 written, 600 out): $0.1128 on Opus, $0.0564 on Sonnet
    expect(a.perTurn).toBeCloseTo(0.0564, 4);
    expect(a.turns).toBe(13);
    expect(a.text.split("\n")).toEqual([
      "Switching to Sonnet now costs ~72¢ extra (API prices).",
      "Sonnet has to re-cache all 190k tokens of this conversation.",
      "Then each quick turn is ~6¢ cheaper: pays off after ~13 turns.",
      "Cheaper: finish this task here, then /clear and switch.",
    ]);
    // each line fits an 80-column terminal once Claude Code's dialog padding and "Tollgate: " are added
    for (const l of `Tollgate: ${a.text}`.split("\n")) expect(l.length).toBeLessThanOrEqual(66);
    // going up: no payoff, just the cost
    const up = switchAdvice({ from: "claude-sonnet-5-5", to: "claude-opus-5-5", context: 190_000, warm: true, ttl: 3600_000 })!;
    expect(up).toMatchObject({ decision: "ask", turns: null });
    expect(up.text).toMatch(/Opus also costs more per turn/);
  });

  it("lets cheap switches through, and stays out of it when there's no warm cache or no price", () => {
    expect(switchAdvice({ from: "claude-opus-5-5", to: "claude-sonnet-5-5", context: 15_000, warm: true, ttl: 300_000 })?.decision).toBe("allow");
    expect(switchAdvice({ from: "claude-opus-5-5", to: "claude-sonnet-5-5", context: 190_000, warm: false, ttl: 3600_000 })).toBeNull();
    expect(switchAdvice({ from: "claude-opus-5-5", to: "claude-opus-5-5", context: 190_000, warm: true })).toBeNull();
    expect(switchAdvice({ from: "claude-opus-5-5", to: "claude-mystery-9", context: 190_000, warm: true })).toBeNull();
    expect(switchAdvice({ from: "claude-opus-5-5", to: "claude-mystery-9", context: 190_000, warm: true, estimate: 0.9 })?.text).toMatch(/about ~90¢ at API prices/);
  });

  it("answers the hook only when on, only for /model and the picker, and logs no prompt text", () => {
    const data = tmp();
    expect(guardOutput(sw(), { dataDir: data, now: NOW })).toBeNull(); // off until turned on
    writeConfig(data, { guard: "on" });
    const out = guardOutput(sw(), { dataDir: data, now: NOW })!;
    expect(out.hookSpecificOutput).toMatchObject({ hookEventName: "PreModelSwitch", permissionDecision: "ask", permissionDecisionReason: expect.stringMatching(/^Tollgate: Switching to Sonnet/) });
    expect(out.systemMessage).toBeUndefined();
    // IDE/SDK sessions can't show the question and would refuse the switch: leave them alone
    expect(guardOutput(sw({ source: "sdk" }), { dataDir: data, now: NOW })).toBeNull();
    expect(guardOutput(sw({ hook_event_name: "PostModelSwitch" }), { dataDir: data, now: NOW })).toBeNull();
    expect(guardOutput(sw({ prompt_cache_warm: false }), { dataDir: data, now: NOW })).toBeNull();
    const cheap = guardOutput(sw({ context_tokens: 15_000, cache_ttl: "5m" }), { dataDir: data, now: NOW })!;
    expect(cheap.hookSpecificOutput.permissionDecision).toBe("allow");
    expect(cheap.systemMessage).toMatch(/went straight through/);
    expect(switchSummary(data, NOW)).toEqual({ asked: 1, askedUsd: expect.closeTo(0.722, 3), allowed: 1 });
    expect(readFileSync(join(data, SWITCHES_FILE), "utf8")).not.toMatch(/prompt/);
  });
});

describe("installing the hint hook", () => {
  const cmd = `"/usr/local/bin/node" "/Users/x/tollgate.mjs" hint`;

  it("keeps every other setting and hook, doesn't add itself twice, and backs up first", () => {
    const dir = tmp(), path = join(dir, "settings.json");
    const mine = { model: "opus", statusLine: { type: "command", command: "x" }, hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "~/bin/other.sh" }] }], Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } };
    writeFileSync(path, JSON.stringify(mine));
    expect(installHint({ command: cmd, path })).toBe(true);
    expect(installHint({ command: cmd, path })).toBe(false);
    const s = JSON.parse(readFileSync(path, "utf8"));
    expect(s.model).toBe("opus");
    expect(s.hooks.Stop).toEqual(mine.hooks.Stop);
    expect(s.hooks.UserPromptSubmit).toHaveLength(2);
    expect(s.hooks.UserPromptSubmit[1].hooks[0]).toMatchObject({ command: cmd, timeout: 5 });
    expect(JSON.parse(readFileSync(`${path}.tollgate-backup`, "utf8"))).toEqual(mine);
    expect(hintInstalled({ path })).toBe(true);

    // a moved tollgate.mjs replaces the old hook instead of adding a second one
    installHint({ command: `"/usr/local/bin/node" "/Users/x/Downloads/tollgate.mjs" hint`, path });
    expect(JSON.parse(readFileSync(path, "utf8")).hooks.UserPromptSubmit).toHaveLength(2);

    expect(removeHint({ path })).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(mine);
    expect(removeHint({ path })).toBe(false);
  });

  it("installs the switch guard beside the hint without touching it", () => {
    const dir = tmp(), path = join(dir, "settings.json");
    const g = `"/usr/local/bin/node" "/Users/x/tollgate.mjs" guard`;
    installHint({ command: cmd, path });
    expect(guardInstalled({ path })).toBe(false);
    expect(installGuard({ command: g, path })).toBe(true);
    expect(installGuard({ command: g, path })).toBe(false);
    const s = JSON.parse(readFileSync(path, "utf8"));
    expect(s.hooks.PreModelSwitch).toEqual([{ hooks: [{ type: "command", command: g, timeout: 5 }] }]);
    expect(s.hooks.UserPromptSubmit).toHaveLength(1);
    expect(hintInstalled({ path })).toBe(true);
    removeGuard({ path });
    expect(JSON.parse(readFileSync(path, "utf8")).hooks).toEqual({ UserPromptSubmit: [{ hooks: [{ type: "command", command: cmd, timeout: 5 }] }] });
    // the dev scripts are told apart too
    installGuard({ command: "node /src/hint.mjs guard", path });
    expect(removeHint({ path })).toBe(true);
    expect(guardInstalled({ path })).toBe(true);
  });

  it("creates settings when there are none, and leaves a broken file untouched", () => {
    const dir = tmp(), path = join(dir, "settings.json");
    installHint({ command: cmd, path });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: cmd, timeout: 5 }] }] } });
    removeHint({ path });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({});

    const broken = join(tmp(), "settings.json");
    writeFileSync(broken, "{ not json");
    expect(() => installHint({ command: cmd, path: broken })).toThrow();
    expect(readFileSync(broken, "utf8")).toBe("{ not json");
    expect(existsSync(`${broken}.tollgate-backup`)).toBe(false);
    expect(hintInstalled({ path: broken })).toBe(false);
  });
});

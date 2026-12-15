import { describe, expect, it } from "vitest";
import * as R from "../runaway.mjs";

const MIN = 60_000;
const NOW = Date.UTC(2026, 10, 12, 12, 0, 0);

type Ev = ReturnType<typeof R.parseToolEvents>[number];
let n = 0;
/** A tool call and its result, `ago` minutes before NOW. */
function pair(name: string, input: unknown, ago: number, { error = false, out = "ok", declined = false } = {}): Ev[] {
  const id = `t${n++}`, ts = NOW - ago * MIN;
  const key = `${name}:${JSON.stringify(input)}`;
  return [{ kind: "call", ts, id, name, key }, { kind: "result", ts: ts + 1000, id, error, declined, sig: out }];
}
const seq = (count: number, f: (i: number) => Ev[]) => Array.from({ length: count }, (_, i) => f(i)).flat();
const steady = (count: number, usd: number, spanMin: number) => Array.from({ length: count }, (_, i) => ({ ts: NOW - spanMin * MIN + (i * spanMin * MIN) / count, usd }));

describe("repeated identical calls", () => {
  it("fires after the same call with the same result REPEAT_IN_A_ROW times in a row", () => {
    const ev = seq(R.REPEAT_IN_A_ROW, (i) => pair("Bash", { command: "npm test" }, 8 - i, { error: true, out: "FAIL" }));
    const r = R.detectRunaway({ events: ev, now: NOW });
    expect(r.active && r.signal).toMatchObject({ kind: "repeat", tool: "Bash", count: R.REPEAT_IN_A_ROW });
    expect(r.active && r.body).toMatch(/Bash called 6 times in a row/);
  });
  it("stays quiet one short of the threshold", () => {
    const ev = seq(R.REPEAT_IN_A_ROW - 1, (i) => pair("Bash", { command: "npm test" }, 8 - i, { out: "FAIL" }));
    expect(R.detectRunaway({ events: ev, now: NOW }).active).toBe(false);
  });
  it("catches an alternating loop through the window rule", () => {
    const calls = [..."ABAABAABAABA"];
    const ev = calls.flatMap((c, i) => pair(c === "A" ? "Read" : "Grep", { c }, 12 - i, { out: "same" }));
    const r = R.detectRunaway({ events: ev, now: NOW });
    expect(r.active && r.signal).toMatchObject({ kind: "repeat", tool: "Read", how: expect.stringContaining("last 12") });
  });
  it("is not fooled by polling whose output changes, or by tools that are polled by design", () => {
    const changing = seq(10, (i) => pair("Bash", { command: "gh run view" }, 9 - i * 0.5, { out: `step ${i}` }));
    expect(R.detectRunaway({ events: changing, now: NOW }).active).toBe(false);
    const task = seq(10, (i) => pair("TaskOutput", { id: 1 }, 9 - i * 0.5, { out: "running" }));
    expect(R.detectRunaway({ events: task, now: NOW }).active).toBe(false);
  });
  it("a human message resets the count", () => {
    const ev = [...seq(5, (i) => pair("Bash", { command: "x" }, 9 - i, { out: "e" })), { kind: "prompt", ts: NOW - 3.5 * MIN } as Ev, ...seq(2, (i) => pair("Bash", { command: "x" }, 3 - i, { out: "e" }))];
    expect(R.detectRunaway({ events: ev, now: NOW }).active).toBe(false);
  });
});

describe("error streak", () => {
  it("fires at ERROR_STREAK consecutive failures even when the calls differ", () => {
    const ev = seq(R.ERROR_STREAK, (i) => pair("Edit", { file: `f${i}` }, 9 - i, { error: true, out: `bad ${i}` }));
    const r = R.detectRunaway({ events: ev, now: NOW });
    expect(r.active && r.signal).toMatchObject({ kind: "errors", count: R.ERROR_STREAK });
  });
  it("a success in the middle, or a user-declined tool use, ends the streak", () => {
    const ev = [...seq(R.ERROR_STREAK - 1, (i) => pair("Edit", { i }, 9 - i, { error: true, out: `b${i}` })), ...pair("Edit", { ok: 1 }, 1, { out: "fine" })];
    expect(R.detectRunaway({ events: ev, now: NOW }).active).toBe(false);
    const declined = [...seq(R.ERROR_STREAK, (i) => pair("Edit", { i }, 9 - i, { error: true, out: `b${i}` })), ...pair("Bash", { c: 1 }, 0.5, { error: true, declined: true, out: "no" })];
    expect(R.detectRunaway({ events: declined, now: NOW }).active).toBe(false);
  });
});

describe("burn rate", () => {
  // two weeks of normal days: 10-minute windows at about $0.20/min with some busier ones
  const history = [...Array(40).fill(0.2), ...Array(8).fill(0.4)];
  it("fires when the last 10 and 5 minutes are far above the person's own busy rate", () => {
    const r = R.detectRunaway({ calls: steady(30, 0.5, 10), history, now: NOW }); // about $1.45/min against a $0.40/min P90
    expect(r.active && r.signal).toMatchObject({ kind: "burn" });
    expect(r.active && r.body).toMatch(/\$1\.45\/min over the last 10 min/);
  });
  it("is quiet at a rate that is high but within their own busy range, even over the floor", () => {
    const heavyUser = Array(48).fill(0.9); // someone who normally runs $0.90/min
    expect(R.detectRunaway({ calls: steady(30, 0.5, 10), history: heavyUser, now: NOW }).active).toBe(false); // $1.50/min < 3 x 0.9
  });
  it("needs a higher floor with no history, and ignores a spike that already ended", () => {
    expect(R.detectRunaway({ calls: steady(30, 0.5, 10), history: [], now: NOW }).active).toBe(false); // $1.50 < $2.00 floor
    expect(R.detectRunaway({ calls: steady(30, 0.8, 10), history: [], now: NOW }).active).toBe(true); // $2.40/min
    const ended = [...steady(30, 1, 5).map((c) => ({ ...c, ts: c.ts - 6 * MIN })), { ts: NOW - 0.1 * MIN, usd: 0.01 }];
    expect(R.detectRunaway({ calls: ended, history, now: NOW }).active).toBe(false);
  });
  it("ignores a single huge call (too few calls in the window)", () => {
    expect(R.detectRunaway({ calls: [{ ts: NOW - MIN, usd: 40 }], history, now: NOW }).active).toBe(false);
  });
  it("windowRates skips windows that aren't finished and tiny ones", () => {
    const calls = steady(30, 0.1, 10).map((c) => ({ ...c, ts: c.ts - 60 * MIN }));
    expect(R.windowRates(calls, NOW)[0]).toBeCloseTo(0.3, 1);
    expect(R.windowRates(calls, NOW - 70 * MIN)).toEqual([]);
    expect(R.windowRates([{ ts: NOW, usd: 5 }])).toEqual([]);
  });
});

describe("no false alarm on a long, steady agentic session", () => {
  it("3 hours of varied tool calls, the odd error, steady spend: never active", () => {
    const events: Ev[] = [];
    const calls: { ts: number; usd: number }[] = [];
    for (let i = 0; i < 360; i++) {
      const ago = 180 - i * 0.5;
      events.push(...pair(["Read", "Edit", "Bash", "Grep"][i % 4]!, { step: i }, ago, { error: i % 17 === 0, out: `o${i}` }));
      calls.push({ ts: NOW - ago * MIN, usd: 0.07 }); // $0.14/min
    }
    const history = R.windowRates(calls, NOW - R.BURN_WINDOW_MS);
    expect(history.length).toBeGreaterThan(R.BURN_MIN_HISTORY_WINDOWS);
    // check at several moments of the run, not just the end
    for (let m = 20; m <= 180; m += 20) {
      const now = NOW - (180 - m) * MIN;
      const r = R.detectRunaway({ events: events.filter((e) => e.ts <= now), calls: calls.filter((c) => c.ts <= now), history: R.windowRates(calls, now - R.BURN_WINDOW_MS), now });
      expect(r.active).toBe(false);
    }
    expect(R.detectRunaway({ events, calls, history, now: NOW }).active).toBe(false);
  });
});

describe("liveness", () => {
  it("is inactive once the session has been quiet for LIVE_MS", () => {
    const ev = seq(R.REPEAT_IN_A_ROW, (i) => pair("Bash", { c: 1 }, 20 - i, { out: "e" }));
    expect(R.detectRunaway({ events: ev, now: NOW }).active).toBe(false);
    expect(R.detectRunaway({ events: ev, now: NOW - 14 * MIN }).active).toBe(true);
    expect(R.detectRunaway({}).active).toBe(false);
  });
});

describe("parseToolEvents", () => {
  const line = (o: object) => JSON.stringify(o);
  const ts = (m: number) => new Date(NOW + m * MIN).toISOString();
  const text = [
    line({ type: "assistant", timestamp: ts(0), message: { content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "ls", cwd: "/x" } }] } }),
    line({ type: "user", timestamp: ts(0.1), message: { content: [{ type: "tool_result", tool_use_id: "a", is_error: true, content: [{ type: "text", text: "boom" }] }] } }),
    line({ type: "assistant", timestamp: ts(1), message: { content: [{ type: "tool_use", id: "b", name: "Bash", input: { cwd: "/x", command: "ls" } }] } }),
    line({ type: "assistant", isSidechain: true, timestamp: ts(1), message: { content: [{ type: "tool_use", id: "z", name: "Bash", input: {} }] } }),
    line({ type: "user", timestamp: ts(2), message: { content: "hello" } }),
    line({ type: "user", isMeta: true, timestamp: ts(3), message: { content: "meta" } }),
    "not json with tool_use",
  ].join("\n");
  const ev = R.parseToolEvents(text);
  it("hashes inputs independent of key order, skips subagent lines, and keeps no input text", () => {
    const calls = ev.filter((e) => e.kind === "call") as Extract<Ev, { kind: "call" }>[];
    expect(calls).toHaveLength(2);
    expect(calls[0]!.key).toBe(calls[1]!.key);
    expect(JSON.stringify(ev)).not.toContain("boom");
    expect(JSON.stringify(ev)).not.toContain("/x");
  });
  it("records results, errors and human prompts (not meta messages)", () => {
    expect(ev.filter((e) => e.kind === "result")).toMatchObject([{ id: "a", error: true, declined: false }]);
    expect(ev.filter((e) => e.kind === "prompt")).toHaveLength(1);
  });
});

import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as L from "../limits.mjs";
import { render } from "../statusline.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "tollgate-limits-"));
const MIN = 60_000;
const NOW = Date.UTC(2026, 10, 16, 12, 0);
const secs = (ms: number) => ms / 1000;
const rl = (five: number, seven = 10, fiveReset = NOW + 3 * 60 * MIN) => ({
  five_hour: { used_percentage: five, resets_at: secs(fiveReset) },
  seven_day: { used_percentage: seven, resets_at: secs(NOW + 4 * 24 * 60 * MIN) },
});
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

describe("plan limits", () => {
  it("reads Claude Code's rate_limits and drops windows that already reset", () => {
    const s = L.fromStatusInput(rl(62), NOW)!;
    expect(s.fiveHour).toEqual({ pct: 62, resetsAt: NOW + 180 * MIN });
    expect(L.fromStatusInput({ five_hour: { used_percentage: 50, resets_at: secs(NOW - MIN) } }, NOW)).toBeNull();
    expect(L.fromStatusInput(undefined, NOW)).toBeNull();
    expect(L.fromStatusInput({ five_hour: { used_percentage: "x" } }, NOW)).toBeNull();
  });

  it("saves at most one snapshot a minute and trims entries older than 8 days", () => {
    const dir = tmp();
    expect(L.recordSnapshot(dir, L.fromStatusInput(rl(10), NOW), NOW)).toBe(true);
    expect(L.recordSnapshot(dir, L.fromStatusInput(rl(11), NOW + 30_000), NOW + 30_000)).toBe(false);
    expect(L.recordSnapshot(dir, L.fromStatusInput(rl(12), NOW + MIN), NOW + MIN)).toBe(true);
    expect(L.readSnapshots(dir).map((s) => s.fiveHour?.pct)).toEqual([10, 12]);

    const old = { t: NOW - 9 * 24 * 60 * MIN, src: "claude-code", fiveHour: { pct: 1, resetsAt: null }, sevenDay: null, pad: "x".repeat(600) };
    writeFileSync(join(dir, L.LIMITS_FILE), Array(1000).fill(JSON.stringify(old)).join("\n") + "\n");
    L.recordSnapshot(dir, L.fromStatusInput(rl(20), NOW + 2 * MIN), NOW + 2 * MIN);
    expect(statSync(join(dir, L.LIMITS_FILE)).size).toBeLessThan(1000);
    expect(L.readSnapshots(dir).map((s) => s.fiveHour?.pct)).toEqual([20]);
  });

  it("projects when the window runs out, only within the same window and before it resets", () => {
    const reset = NOW + 120 * MIN;
    const snap = (t: number, pct: number, r = reset) => ({ t, src: "claude-code" as const, fiveHour: { pct, resetsAt: r }, sevenDay: null });
    // 1% a minute, at 50% now: hits 100% in 50 minutes, before the reset in 120
    const rising = [0, 10, 20, 30].map((m) => snap(NOW - (30 - m) * MIN, 20 + m));
    expect(L.project(rising, "fiveHour", NOW)).toBeCloseTo(NOW + 50 * MIN, -3);
    // same pace but the window resets first: no warning
    const late = rising.map((s) => ({ ...s, fiveHour: { ...s.fiveHour, resetsAt: NOW + 30 * MIN } }));
    expect(L.project(late, "fiveHour", NOW)).toBeNull();
    // flat use, too few points, or too short a span: nothing to say
    expect(L.project([snap(NOW - 30 * MIN, 40), snap(NOW, 40)], "fiveHour", NOW)).toBeNull();
    expect(L.project([snap(NOW, 40)], "fiveHour", NOW)).toBeNull();
    expect(L.project([snap(NOW - 2 * MIN, 40), snap(NOW, 45)], "fiveHour", NOW)).toBeNull();
    // the previous window's high numbers don't count against a fresh one
    const afterReset = [snap(NOW - 40 * MIN, 95, NOW - 20 * MIN), snap(NOW - 10 * MIN, 2), snap(NOW, 3)];
    expect(L.project(afterReset, "fiveHour", NOW)).toBeNull();
  });

  it("falls back to the Claude app's samples, borrowing Claude Code's reset time when it knows it", () => {
    const data = tmp(), app = tmp();
    writeFileSync(join(app, "plan-usage-history.json"), JSON.stringify({ version: 1, samples: [
      { t: NOW - 3 * 60 * MIN, org: "o", u: { fh: 5, sd: 20 } },
      { t: NOW - 30 * MIN, org: "o", u: { fh: 41, sd: 22 } },
    ] }));
    let got = L.readLimits({ dataDir: data, appDir: app, now: NOW })!;
    expect(got.source).toBe("claude-app");
    expect(got.fiveHour).toEqual({ pct: 41, resetsAt: null, eta: null });
    expect(got.sevenDay?.pct).toBe(22);

    // an older Claude Code snapshot from the same window lends its reset time
    L.recordSnapshot(data, L.fromStatusInput(rl(30), NOW - 60 * MIN), NOW - 60 * MIN);
    got = L.readLimits({ dataDir: data, appDir: app, now: NOW })!;
    expect(got.source).toBe("claude-app");
    expect(got.fiveHour?.resetsAt).toBe(NOW + 180 * MIN);

    // a newer Claude Code snapshot wins
    L.recordSnapshot(data, L.fromStatusInput(rl(55), NOW - MIN), NOW - MIN);
    expect(L.readLimits({ dataDir: data, appDir: app, now: NOW })!.source).toBe("claude-code");

    // an app sample older than 5 hours says nothing about the current 5-hour window
    const stale = tmp();
    writeFileSync(join(stale, "plan-usage-history.json"), JSON.stringify({ samples: [{ t: NOW - 6 * 60 * MIN, u: { fh: 90, sd: 30 } }] }));
    got = L.readLimits({ dataDir: tmp(), appDir: stale, now: NOW })!;
    expect(got.fiveHour).toBeNull();
    expect(got.sevenDay?.pct).toBe(30);
    expect(L.readLimits({ dataDir: tmp(), appDir: tmp(), now: NOW })).toBeNull();
  });

  it("puts limits on the status line, warns before they run out, and saves a snapshot", () => {
    const dir = tmp();
    const proj = join(dir, "p");
    mkdirSync(proj);
    const missing = join(proj, "none.jsonl");

    let out = plain(render({ transcript_path: missing, rate_limits: rl(62, 18) }, NOW, { dataDir: dir }));
    expect(out).toContain("5h 62%");
    expect(out).toContain("wk 18%");
    expect(out.split("\n")).toHaveLength(1);
    expect(readFileSync(join(dir, L.LIMITS_FILE), "utf8").trim().split("\n")).toHaveLength(1);

    // climbing 1% a minute from 62%: the next renders project a run-out before the 3-hour reset
    for (let m = 1; m <= 10; m++) out = plain(render({ transcript_path: missing, rate_limits: rl(62 + m, 18) }, NOW + m * MIN, { dataDir: dir }));
    expect(out).toContain("5h 72%");
    expect(out).toMatch(/at this pace you'll hit the 5-hour limit/);

    expect(plain(render({ transcript_path: missing, rate_limits: rl(100, 18) }, NOW + 11 * MIN, { dataDir: tmp() }))).toContain("5-hour limit reached");
    // no rate_limits (API key users): nothing added, nothing written
    const none = tmp();
    expect(plain(render({ transcript_path: missing }, NOW, { dataDir: none }))).not.toContain("5h");
    expect(L.readSnapshots(none)).toEqual([]);
  });
});

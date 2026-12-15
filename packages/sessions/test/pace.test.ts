import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as L from "../limits.mjs";
import type { LimitSnapshot } from "../limits.mjs";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const at = (d: number, h: number, m = 0) => new Date(2026, 10, 9 + d, h, m).getTime();

/** Someone who works 9:00–12:00 every day, using 2% of the week per hour, snapshots each minute while working. */
function weekOfMornings(days = 5, perHour = 2, weekReset = at(10, 0)): LimitSnapshot[] {
  const snaps: LimitSnapshot[] = [];
  let pct = 0;
  for (let d = 0; d < days; d++) {
    for (let t = at(d, 9); t <= at(d, 12); t += MIN) {
      pct += perHour / 60;
      snaps.push({ t, src: "claude-code", fiveHour: null, sevenDay: { pct, resetsAt: weekReset } });
    }
  }
  return snaps;
}

describe("usual pace", () => {
  it("needs 3 days of snapshots before it says anything", () => {
    expect(L.paceProfile(weekOfMornings(2), "sevenDay")).toBeNull();
    expect(L.paceProfile([], "sevenDay")).toBeNull();
  });

  it("learns when in the day you use Claude", () => {
    const p = L.paceProfile(weekOfMornings(5), "sevenDay")!;
    expect(p).not.toBeNull();
    const morning = p.hourly.slice(9, 12).reduce((a, b) => a + b, 0);
    const rest = p.hourly.reduce((a, b) => a + b, 0) - morning;
    expect(rest).toBeLessThan(0.1);
    // 6% a day of real use, averaged over ~4.1 days spanned
    expect(morning).toBeGreaterThan(6 * 0.9 * 5 / 4.2);
  });

  it("forecasts a stop in the evening instead of a straight line to the limit", () => {
    const snaps = weekOfMornings(5);
    const p = L.paceProfile(snaps, "sevenDay")!;
    // Friday 12:00, 30% used, resets in 2 days: two more mornings, ~+15%, not a run-out
    const now = at(4, 12, 1);
    const f = L.forecastUsual(p, { pct: 30, resetsAt: now + 2 * DAY }, now)!;
    expect(f.eta).toBeNull();
    expect(f.endPct).toBeGreaterThan(40);
    expect(f.endPct).toBeLessThan(50);
    expect(f.low).toBeLessThanOrEqual(f.endPct);
    expect(f.high).toBeGreaterThanOrEqual(f.endPct);
    // nearly used up: it says when, and it's during a morning
    const g = L.forecastUsual(p, { pct: 95, resetsAt: now + 2 * DAY }, now)!;
    expect(g.eta).not.toBeNull();
    expect(new Date(g.eta!).getHours()).toBeGreaterThanOrEqual(9);
    expect(new Date(g.eta!).getHours()).toBeLessThan(12);
  });

  it("puts use seen only after a gap (the Claude app, Cowork) across the gap", () => {
    const snaps: LimitSnapshot[] = [];
    for (let d = 0; d < 4; d++) {
      snaps.push({ t: at(d, 8), src: "claude-code", fiveHour: null, sevenDay: { pct: d * 10, resetsAt: at(10, 0) } });
      snaps.push({ t: at(d, 18), src: "claude-code", fiveHour: null, sevenDay: { pct: d * 10 + 10, resetsAt: at(10, 0) } });
    }
    const p = L.paceProfile(snaps, "sevenDay")!;
    expect(p.hourly[12]!).toBeGreaterThan(0);
    expect(p.hourly[3]!).toBe(0);
  });

  it("counts a new window's use from when it opened", () => {
    const five = (t: number, pct: number, resetsAt: number): LimitSnapshot => ({ t, src: "claude-code", fiveHour: { pct, resetsAt }, sevenDay: null });
    const snaps: LimitSnapshot[] = [];
    for (let d = 0; d < 4; d++) {
      snaps.push(five(at(d, 9), 5, at(d, 13)));
      snaps.push(five(at(d, 12), 50, at(d, 13)));
      snaps.push(five(at(d, 15), 20, at(d, 18))); // new window opened at 13:00
    }
    const p = L.paceProfile(snaps, "fiveHour")!;
    expect(p.hourly[13]! + p.hourly[14]!).toBeGreaterThan(0);
    expect(p.hourly[20]!).toBe(0);
  });

  it("the window gets it only when asked (the status line stays on the quick path)", () => {
    const dir = mkdtempSync(join(tmpdir(), "tollgate-pace-"));
    const snaps = weekOfMornings(5);
    writeFileSync(join(dir, L.LIMITS_FILE), snaps.map((s) => JSON.stringify(s)).join("\n") + "\n");
    const now = snaps.at(-1)!.t + MIN;
    expect(L.readLimits({ dataDir: dir, appDir: dir, now })?.sevenDay?.usual).toBeUndefined();
    expect(L.readLimits({ dataDir: dir, appDir: dir, now, usual: true })?.sevenDay?.usual?.endPct).toBeGreaterThan(30);
  });
});

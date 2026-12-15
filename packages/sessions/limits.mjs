/**
 * Claude plan limits (Pro/Max): how much of the 5-hour and weekly allowance is used,
 * when each resets, and when you'll run out at the current pace.
 *
 * Two local sources, nothing fetched:
 *   1. Claude Code passes `rate_limits` to the status line command on stdin
 *      ({ five_hour: { used_percentage, resets_at }, seven_day: {...} }, resets_at in Unix
 *      seconds; subscribers only, after the first reply). Exact. The status line saves
 *      a snapshot to ~/.tollgate/limits.jsonl at most once a minute.
 *   2. The Claude app keeps occasional samples in plan-usage-history.json
 *      ({ t, org, u: { fh, sd } }: 5-hour and seven-day percent, no reset times).
 *      Approximate, but it also covers Cowork and the desktop app.
 * The limits are per account, so the newer of the two is shown.
 */
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const LIMITS_FILE = "limits.jsonl";
export const WARN_AT = 75; // yellow
const MIN = 60_000;
const HOUR = 60 * MIN;
const KEEP_MS = 8 * 24 * HOUR;
const TRIM_BYTES = 512 * 1024;
const WINDOW_MS = { fiveHour: 5 * HOUR, sevenDay: 7 * 24 * HOUR };

export const defaultDataDir = () => process.env.TOLLGATE_HOME ?? join(homedir(), ".tollgate");
export const defaultAppDir = () => process.env.TOLLGATE_CLAUDE_APP_DIR ?? join(homedir(), "Library", "Application Support", "Claude");

/** { used_percentage, resets_at } → { pct, resetsAt (ms) }, or null if missing or already reset. */
function windowOf(w, now) {
  if (!w || typeof w.used_percentage !== "number" || !Number.isFinite(w.used_percentage)) return null;
  const resetsAt = typeof w.resets_at === "number" && Number.isFinite(w.resets_at) ? w.resets_at * 1000 : null;
  if (resetsAt !== null && resetsAt <= now) return null;
  return { pct: Math.max(0, w.used_percentage), resetsAt };
}

/** The status line input's `rate_limits` as a snapshot, or null when it has no current window. */
export function fromStatusInput(rateLimits, now = Date.now()) {
  if (!rateLimits || typeof rateLimits !== "object") return null;
  const fiveHour = windowOf(rateLimits.five_hour, now);
  const sevenDay = windowOf(rateLimits.seven_day, now);
  if (!fiveHour && !sevenDay) return null;
  return { t: now, src: "claude-code", fiveHour, sevenDay };
}

/** The last `bytes` of a file as complete lines. */
function tailLines(path, bytes) {
  const size = statSync(path).size;
  const start = Math.max(0, size - bytes);
  const buf = Buffer.alloc(size - start);
  const fd = openSync(path, "r");
  try { readSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
  const lines = buf.toString("utf8").split("\n");
  if (start > 0) lines.shift(); // probably cut mid-line
  return lines.filter(Boolean);
}

const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };

/** Saved snapshots, oldest first. `tailBytes` reads only the end of the file (the last hour or so). */
export function readSnapshots(dataDir = defaultDataDir(), { tailBytes = 64 * 1024 } = {}) {
  const path = join(dataDir, LIMITS_FILE);
  if (!existsSync(path)) return [];
  return tailLines(path, tailBytes).map(parse).filter((s) => s && typeof s.t === "number");
}

/**
 * Append a snapshot unless one was saved in the last minute. Trims entries older than
 * 8 days once the file passes 512 KB. Returns true if it wrote.
 */
export function recordSnapshot(dataDir, snap, now = Date.now()) {
  if (!snap) return false;
  const path = join(dataDir, LIMITS_FILE);
  if (existsSync(path)) {
    const last = readSnapshots(dataDir, { tailBytes: 2048 }).at(-1);
    if (last && now - last.t < MIN && now >= last.t) return false;
  } else {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  }
  appendFileSync(path, JSON.stringify(snap) + "\n", { mode: 0o600 });
  if (statSync(path).size > TRIM_BYTES) {
    const keep = readFileSync(path, "utf8").split("\n").filter(Boolean).map(parse).filter((s) => s && s.t >= now - KEEP_MS);
    writeFileSync(path, keep.map((s) => JSON.stringify(s)).join("\n") + "\n");
  }
  return true;
}

/**
 * When the window reaches 100% at the current pace, in ms, or null if it won't before
 * it resets (or there isn't enough to tell). A straight line through the last hour of
 * snapshots from the same window (same reset time), spanning at least 5 minutes.
 */
export function project(snaps, key, now = Date.now()) {
  const cur = [...snaps].reverse().find((s) => s[key]);
  const w = cur?.[key];
  if (!w || w.resetsAt === null || w.resetsAt <= now) return null;
  if (w.pct >= 100) return cur.t;
  const pts = snaps.filter((s) => s[key] && s[key].resetsAt !== null && Math.abs(s[key].resetsAt - w.resetsAt) < MIN && s.t >= now - HOUR && s.t <= now);
  if (pts.length < 2 || pts.at(-1).t - pts[0].t < 5 * MIN) return null;
  const n = pts.length;
  const mx = pts.reduce((a, s) => a + s.t, 0) / n;
  const my = pts.reduce((a, s) => a + s[key].pct, 0) / n;
  let num = 0, den = 0;
  for (const s of pts) { num += (s.t - mx) * (s[key].pct - my); den += (s.t - mx) ** 2; }
  const slope = den ? num / den : 0; // percent per ms
  if (slope <= 0) return null;
  const eta = cur.t + (100 - w.pct) / slope;
  return eta < w.resetsAt ? Math.max(eta, now) : null;
}

// ---- your usual pace: when in the day you use Claude, learned from the saved snapshots ----

const DAY = 24 * HOUR;
const STEP = 15 * MIN;
const PACE_MIN_DAYS = 3;

/** Every saved snapshot, oldest first (the file is trimmed to ~8 days, at most ~512 KB). */
export function readAllSnapshots(dataDir = defaultDataDir()) {
  const path = join(dataDir, LIMITS_FILE);
  if (!existsSync(path)) return [];
  try { return readFileSync(path, "utf8").split("\n").filter(Boolean).map(parse).filter((s) => s && typeof s.t === "number").sort((a, b) => a.t - b.t); } catch { return []; }
}

/** Spread `amount` evenly over [from, to) into per-day, per-hour-of-day buckets (local time). */
function spread(days, from, to, amount) {
  if (!(amount > 0) || to <= from) return;
  for (let t = from; t < to; t += STEP) {
    const d = new Date(t);
    const day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    (days[day] ??= new Array(24).fill(0))[d.getHours()] += (amount * (Math.min(t + STEP, to) - t)) / (to - from);
  }
}

/**
 * How much of a window you usually use in each hour of the day, from the saved snapshots:
 * every rise in percent is put in the hours it happened (spread evenly over a gap, since use in
 * the Claude app or Cowork shows up only at the next snapshot), then averaged over the days seen.
 * Hours you don't use Claude count as zero, which is the point: a forecast that knows you stop
 * in the evening. Null until there are 3 days of snapshots.
 * → { hourly: number[24] (percent per hour), days, dayTotals: number[] }
 */
export function paceProfile(snaps, key) {
  const pts = snaps.filter((s) => s[key] && typeof s[key].pct === "number");
  if (pts.length < 2 || pts.at(-1).t - pts[0].t < PACE_MIN_DAYS * DAY) return null;
  const days = {};
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], wa = a[key], wb = b[key];
    const same = wa.resetsAt && wb.resetsAt ? Math.abs(wa.resetsAt - wb.resetsAt) < MIN : Math.abs(wb.pct - wa.pct) < 50 && b.t - a.t < WINDOW_MS[key];
    if (same) spread(days, a.t, b.t, wb.pct - wa.pct);
    else {
      // a new window started in between: what's used now was used since it opened
      const opened = wb.resetsAt ? Math.max(a.t, wb.resetsAt - WINDOW_MS[key]) : a.t;
      spread(days, opened, b.t, wb.pct);
    }
  }
  const span = (pts.at(-1).t - pts[0].t) / DAY;
  const hourly = new Array(24).fill(0);
  for (const hrs of Object.values(days)) hrs.forEach((v, h) => (hourly[h] += v / span));
  // whole days only for the spread of day totals (the first and last are partial)
  const dayTotals = Object.values(days).slice(1, -1).map((hrs) => hrs.reduce((x, y) => x + y, 0));
  return { hourly, days: Math.round(span * 10) / 10, dayTotals };
}

const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };

/**
 * Where a window ends up at your usual pace: percent at reset, a low–high range from how much
 * your days vary, and when it would hit 100% (null if it wouldn't before resetting).
 * → { endPct, low, high, eta } or null
 */
export function forecastUsual(profile, w, now = Date.now()) {
  if (!profile || !w || !w.resetsAt || w.resetsAt <= now) return null;
  let pct = w.pct, eta = w.pct >= 100 ? now : null;
  for (let t = now; t < w.resetsAt; t += STEP) {
    pct += (profile.hourly[new Date(t).getHours()] * (Math.min(t + STEP, w.resetsAt) - t)) / HOUR;
    if (eta === null && pct >= 100) eta = Math.min(t + STEP, w.resetsAt);
  }
  const added = pct - w.pct;
  const mean = profile.dayTotals.length ? profile.dayTotals.reduce((a, b) => a + b, 0) / profile.dayTotals.length : 0;
  const lo = mean > 0 && profile.dayTotals.length >= 2 ? quantile(profile.dayTotals, 0.2) / mean : 1;
  const hi = mean > 0 && profile.dayTotals.length >= 2 ? quantile(profile.dayTotals, 0.8) / mean : 1;
  const r = (x) => Math.round(x);
  return { endPct: r(pct), low: r(w.pct + added * lo), high: r(w.pct + added * hi), eta };
}

/** The newest sample the Claude app saved, as a snapshot (no reset times), or null. */
export function readAppHistory(appDir = defaultAppDir()) {
  try {
    const d = JSON.parse(readFileSync(join(appDir, "plan-usage-history.json"), "utf8"));
    const samples = (Array.isArray(d?.samples) ? d.samples : []).filter((s) => typeof s?.t === "number" && s.u);
    const s = samples.reduce((a, b) => (b.t > a.t ? b : a), samples[0]);
    if (!s) return null;
    const num = (v) => (typeof v === "number" && Number.isFinite(v) ? { pct: v, resetsAt: null } : null);
    return { t: s.t, src: "claude-app", fiveHour: num(s.u.fh), sevenDay: num(s.u.sd) };
  } catch {
    return null;
  }
}

/**
 * What the window shows: the newer of Claude Code's last snapshot and the Claude app's
 * last sample, with each window's reset time and projected run-out time. A window is left
 * out once it must have reset (its reset time passed, or the sample is older than the window).
 */
export function readLimits({ dataDir = defaultDataDir(), appDir = defaultAppDir(), now = Date.now(), usual = false } = {}) {
  const snaps = readSnapshots(dataDir);
  const all = usual ? readAllSnapshots(dataDir) : null;
  const code = snaps.at(-1) ?? null;
  const app = readAppHistory(appDir);
  const pick = code && (!app || code.t >= app.t) ? code : app;
  if (!pick) return null;
  const out = { source: pick.src, at: pick.t, ageMs: Math.max(0, now - pick.t) };
  let any = false;
  for (const key of ["fiveHour", "sevenDay"]) {
    let w = pick[key];
    if (w && w.resetsAt === null) {
      // the app doesn't say when it resets; borrow Claude Code's if that window is still open
      const known = code?.[key]?.resetsAt;
      w = { ...w, resetsAt: known && known > now && known - pick.t < WINDOW_MS[key] ? known : null };
      if (w.resetsAt === null && now - pick.t >= WINDOW_MS[key]) w = null;
    }
    if (w && w.resetsAt !== null && w.resetsAt <= now) w = null;
    out[key] = w ? { ...w, eta: pick.src === "claude-code" ? project(snaps, key, now) : null } : null;
    if (w && all) out[key].usual = forecastUsual(paceProfile(all, key), w, now);
    if (w) any = true;
  }
  return any ? out : null;
}

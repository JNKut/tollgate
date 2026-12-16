/**
 * "Usage by session": estimate how to split the plan-limit percentage across sessions and projects.
 *
 * Anthropic doesn't publish how usage converts to limit percent, so this attributes by SHARE OF
 * WEIGHTED USAGE inside each window: every turn inside the window is weighted by its API-equivalent
 * cost (a proxy that weights models, cache reads and output against each other), a session's share is
 * its weighted usage over the total, and its estimate in percentage points is share x the window's
 * current used_percentage. It is an estimate, not an accounting. Pure: no file access here
 * (popup.mjs reads the transcripts and feeds the turns in).
 */

const HOUR = 3600_000;
export const WINDOW_MS = { fiveHour: 5 * HOUR, sevenDay: 7 * 24 * HOUR };

/**
 * The two windows to attribute over, from the newest limits record (readLimits' output).
 * A window with a known reset time starts at resetsAt - length (exact). Without one (no limits data,
 * or the Claude app's sample, which has no reset times) it is the rolling last 5 h / 7 d and marked
 * `approx`. `pct` is the used percentage, or null when unknown.
 */
export function windowsFrom(limits, now = Date.now()) {
  const out = {};
  for (const key of Object.keys(WINDOW_MS)) {
    const w = limits?.[key];
    const known = !!w && Number.isFinite(w.resetsAt) && w.resetsAt > now;
    out[key] = {
      key,
      start: known ? w.resetsAt - WINDOW_MS[key] : now - WINDOW_MS[key],
      end: now,
      resetsAt: known ? w.resetsAt : null,
      pct: w && Number.isFinite(w.pct) ? w.pct : null,
      approx: !known,
    };
  }
  return out;
}

const round = (x, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

/**
 * Attribute one window.
 * `entries`: [{ session, label, project, app, calls: [{ ts, usd }] }]. Several entries may share a
 * `session` (a main transcript plus its subagent transcripts, flagged `sub: true`): they're rolled
 * into that one session. A call counts only if its timestamp is inside [win.start, win.end]; a turn
 * that began before the window opened is left out whole (it was spent against the previous window).
 * `win`: { start, end, pct } (pct = current used percent, or null).
 * `top`: how many sessions / projects to list; the rest are summed in `others`.
 */
export function attribute(entries, win, { top = 15 } = {}) {
  const bySession = new Map();
  for (const e of entries) {
    let usd = 0, n = 0;
    for (const c of e.calls) {
      if (c.ts >= win.start && c.ts <= win.end && c.usd > 0) { usd += c.usd; n++; }
    }
    if (!n) continue;
    const s = bySession.get(e.session) ?? bySession.set(e.session, { id: e.session, label: null, project: e.project, app: e.app ?? null, usd: 0, subUsd: 0, turns: 0 }).get(e.session);
    s.usd += usd;
    s.turns += n;
    if (e.sub) s.subUsd += usd;
    else { s.label = e.label ?? s.label; s.project = e.project ?? s.project; s.app = e.app ?? s.app; }
  }
  const total = [...bySession.values()].reduce((a, s) => a + s.usd, 0);
  const pct = win.pct != null && win.pct > 0 ? win.pct : null;
  const part = (usd) => ({ usd: round(usd, 6), share: total > 0 ? round(usd / total) : 0, points: pct != null && total > 0 ? round((usd / total) * pct, 2) : null });

  const sessions = [...bySession.values()].sort((a, b) => b.usd - a.usd).map((s) => ({ ...s, label: s.label ?? "untitled session", ...part(s.usd), subUsd: round(s.subUsd, 6) }));
  const byProject = new Map();
  for (const s of sessions) {
    const p = byProject.get(s.project) ?? byProject.set(s.project, { project: s.project, usd: 0, sessions: 0 }).get(s.project);
    p.usd += s.usd;
    p.sessions++;
  }
  const projects = [...byProject.values()].sort((a, b) => b.usd - a.usd).map((p) => ({ ...p, ...part(p.usd) }));
  const rest = (xs) => (xs.length > top ? { count: xs.length - top, ...part(xs.slice(top).reduce((a, x) => a + x.usd, 0)) } : null);
  return {
    start: win.start, end: win.end, resetsAt: win.resetsAt ?? null, approx: !!win.approx, pct: win.pct ?? null,
    totalUsd: round(total, 6), sessionCount: sessions.length, projectCount: projects.length,
    sessions: sessions.slice(0, top), othersSessions: rest(sessions),
    projects: projects.slice(0, top), othersProjects: rest(projects),
  };
}

/** Both windows at once: { fiveHour, sevenDay }. */
export function attributeAll(entries, limits, now = Date.now(), opts) {
  const wins = windowsFrom(limits, now);
  return { hasLimits: !!(limits && (limits.fiveHour || limits.sevenDay)), fiveHour: attribute(entries, wins.fiveHour, opts), sevenDay: attribute(entries, wins.sevenDay, opts) };
}

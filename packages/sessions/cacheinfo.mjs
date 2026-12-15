/**
 * Exact prompt-cache facts from Claude Code's own status JSON.
 *
 * Claude Code >= 2.1.251 passes a `prompt_cache` object to the status line command (the
 * miss-cause fields need >= 2.1.260). The status line saves the latest one per session
 * here, and the popup prefers it over what it infers from the transcript. All of it is
 * optional: with no record, or a stale one, every function here returns null and the
 * popup silently keeps its log-based estimate.
 *
 * Storage: <data dir>/cache/<session id>.json, one small file per session, overwritten each
 * time (atomic rename). Dir 0700, files 0600 (same as limits.jsonl). Only counts, TTL,
 * times and tool NAMES are kept; no prompt text. Times from Claude Code are epoch SECONDS;
 * we convert to ms (what the rest of Tollgate uses) when parsing.
 *
 * Staleness rule (see usable()): a record is ignored when it was saved more than
 * STALE_MARGIN_MS before the session's last main-conversation call in the transcript.
 * The status line runs after each response, so a healthy record is never older than the
 * latest call; one that is means the status line stopped running for this session
 * (reconfigured, another front end) and its expiry/miss data describes an earlier turn.
 * Second check in exactCache(): an expires_at at or before the last call also marks a record
 * that predates it (any call re-arms the cache), so it is dropped too.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { priceFor } from "./src/core.mjs";

export const CACHE_DIR = "cache";
/** Status line runs after the response is logged, with some lag; 60 s of slack, no more. */
export const STALE_MARGIN_MS = 60_000;
/** Records for sessions untouched this long are deleted. */
const KEEP_MS = 8 * 86400_000;

const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const count = (x) => (Number.isInteger(x) && x >= 0 ? x : null);
const secToMs = (x) => (num(x) !== null && x > 0 ? Math.round(x * 1000) : null);
/** Cause and tool names are shown in the page: keep them short and plain. */
const ident = (x) => (typeof x === "string" && /^[\w.:/-]{1,60}$/.test(x) ? x : null);
const names = (a) => (Array.isArray(a) ? a.map(ident).filter(Boolean).slice(0, 8) : []);
const safeId = (id) => (typeof id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : null);

/**
 * Validate and normalise the `prompt_cache` object. Returns null when it's missing or not an
 * object; any field of it may be absent (older versions) and comes back null/empty then.
 */
export function parsePromptCache(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const mc = raw.last_miss_cause && typeof raw.last_miss_cause === "object" ? raw.last_miss_cause : null;
  const causes = mc ? (Array.isArray(mc.causes) ? mc.causes.map(ident).filter(Boolean).slice(0, 8) : []) : [];
  const missCauses = [];
  if (raw.miss_causes && typeof raw.miss_causes === "object" && !Array.isArray(raw.miss_causes)) {
    for (const [name, n] of Object.entries(raw.miss_causes).slice(0, 20)) if (ident(name) && count(n) !== null) missCauses.push({ name, count: n });
  }
  const ratio = num(raw.hit_ratio);
  return {
    warm: raw.warm === true,
    cachingObserved: raw.caching_observed === true,
    ttl: raw.ttl === "1h" ? "1h" : raw.ttl === "5m" ? "5m" : null,
    expiresAt: secToMs(raw.expires_at),
    requests: count(raw.requests),
    misses: count(raw.misses),
    expectedRebuilds: count(raw.expected_rebuilds),
    hitRatio: ratio !== null && ratio >= 0 && ratio <= 1 ? ratio : null,
    cacheWriteTokens: count(raw.cache_write_tokens),
    missRecacheTokens: count(raw.miss_recache_tokens),
    lastMissAt: secToMs(raw.last_miss_at),
    lastMiss: mc && causes.length ? {
      causes,
      toolsAdded: names(mc.tools_added),
      toolsRemoved: names(mc.tools_removed),
      systemCharDelta: num(mc.system_char_delta),
    } : null,
    missCauses,
    recacheTokensIfCold: count(raw.recache_tokens_if_cold),
  };
}

/** Save the latest prompt_cache for a session (best effort: returns false on any trouble or bad input). */
export function recordPromptCache(dataDir, sessionId, promptCache, now = Date.now()) {
  const id = safeId(sessionId), pc = parsePromptCache(promptCache);
  if (!id || !pc) return false;
  try {
    const dir = join(dataDir, CACHE_DIR);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, `${id}.json`), tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ t: now, ...pc }), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
    if (Math.random() < 0.02) prune(dir, now);
    return true;
  } catch { return false; }
}

function prune(dir, now) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    try { if (now - statSync(p).mtimeMs > KEEP_MS) unlinkSync(p); } catch { /* raced with another run */ }
  }
}

/** The saved record for a session, or null. */
export function readPromptCache(dataDir, sessionId) {
  const id = safeId(sessionId);
  if (!id) return null;
  const file = join(dataDir, CACHE_DIR, `${id}.json`);
  try {
    if (!existsSync(file)) return null;
    const r = JSON.parse(readFileSync(file, "utf8"));
    if (!r || typeof r !== "object" || num(r.t) === null) return null;
    return r;
  } catch { return null; }
}

/**
 * The staleness rule. `lastCallAt` is the timestamp (ms) of the session's last main-conversation
 * call in the transcript. Usable when the record was saved no earlier than STALE_MARGIN_MS before it.
 */
export function usable(record, lastCallAt) {
  if (!record || num(record.t) === null) return false;
  if (num(lastCallAt) === null) return false;
  return record.t >= lastCallAt - STALE_MARGIN_MS;
}

const CAUSE_TEXT = {
  tools_changed: "the set of tools changed",
  system_prompt_changed: "the system prompt changed",
  ttl_expired_5m: "the 5-minute cache expired during a pause",
  ttl_expired_1h: "the 1-hour cache expired during a pause",
  likely_server_side: "the cache was most likely dropped on Anthropic's side",
};
/** Plain-English text for one cause name. The list isn't closed, so an unknown name is shown generically. */
export function causeText(name) {
  return Object.hasOwn(CAUSE_TEXT, name) ? CAUSE_TEXT[name] : `Claude Code reported a cause called "${name}"`;
}
/** Short label for a count breakdown ("Tools changed"). */
export function causeLabel(name) {
  const t = Object.hasOwn(CAUSE_TEXT, name) ? CAUSE_TEXT[name] : `unrecognised cause (${name})`;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** One sentence for the last miss: causes plus tools added/removed and the system prompt delta, when present. */
export function describeMiss(lastMiss) {
  if (!lastMiss) return null;
  const bits = lastMiss.causes.map(causeText);
  const extra = [];
  if (lastMiss.causes.includes("tools_changed") || lastMiss.toolsAdded.length || lastMiss.toolsRemoved.length) {
    if (lastMiss.toolsAdded.length) extra.push(`added ${lastMiss.toolsAdded.join(", ")}`);
    if (lastMiss.toolsRemoved.length) extra.push(`removed ${lastMiss.toolsRemoved.join(", ")}`);
  }
  const d = lastMiss.systemCharDelta;
  if (d) extra.push(`system prompt ${d > 0 ? "grew" : "shrank"} by ${Math.abs(Math.round(d)).toLocaleString("en-US")} characters`);
  return bits.join("; ") + (extra.length ? ` (${extra.join("; ")})` : "");
}

/**
 * What buildState adds to the page when an exact record applies, or null.
 * `model` and `lastCallAt` come from the transcript; `now` is for the staleness check only.
 */
export function exactCache(record, { model, lastCallAt }) {
  if (!usable(record, lastCallAt)) return null;
  // an expiry before the last call means the record predates that call (a call re-arms the cache)
  if (record.expiresAt !== null && record.expiresAt <= lastCallAt) return null;
  const p = priceFor(model, 0);
  const writePrice = p ? (record.ttl === "1h" ? p.write1h : p.write5m) : null;
  const coldUsd = record.recacheTokensIfCold !== null && writePrice !== null ? (record.recacheTokensIfCold * writePrice) / 1e6 : null;
  // the miss belongs to the latest turn when it was logged at or after that call (with the same slack)
  const lastMissIsLatest = record.lastMissAt !== null && record.lastMissAt >= lastCallAt - STALE_MARGIN_MS;
  return {
    recordedAt: record.t,
    ttl: record.ttl,
    ttlMs: record.ttl === "1h" ? 3600_000 : record.ttl === "5m" ? 300_000 : null,
    expiresAt: record.expiresAt,
    warm: record.warm,
    coldUsd,
    recacheTokensIfCold: record.recacheTokensIfCold,
    hitRatio: record.hitRatio,
    requests: record.requests,
    misses: record.misses,
    expectedRebuilds: record.expectedRebuilds,
    missRecacheTokens: record.missRecacheTokens,
    lastMissAt: record.lastMissAt,
    lastMissIsLatest,
    lastMiss: record.lastMiss && { causes: record.lastMiss.causes.map((n) => ({ name: n, text: causeText(n) })), text: describeMiss(record.lastMiss) },
    missCauses: [...record.missCauses].sort((a, b) => b.count - a.count).map((c) => ({ name: c.name, label: causeLabel(c.name), count: c.count })),
  };
}

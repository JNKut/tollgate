import { mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as C from "../cacheinfo.mjs";
import { buildState } from "../popup.mjs";
import { render } from "../statusline.mjs";

const T0 = Date.UTC(2026, 10, 12, 9, 0, 0);
const MIN = 60_000;
const sec = (ms: number) => Math.round(ms / 1000);
const tmp = () => mkdtempSync(join(tmpdir(), "tg-cache-"));

/** What Claude Code >= 2.1.260 sends (times in epoch SECONDS). */
const pc = (over: Record<string, unknown> = {}) => ({
  warm: true, caching_observed: true, ttl: "1h", expires_at: sec(T0 + 60 * MIN), requests: 40, misses: 3, expected_rebuilds: 1,
  hit_ratio: 0.93, cache_write_tokens: 500_000, miss_recache_tokens: 150_000, last_miss_at: sec(T0), last_miss_cause: { causes: ["tools_changed"], tools_added: ["mcp__x__a"], tools_removed: [] },
  miss_causes: { tools_changed: 2, ttl_expired_5m: 1 }, recache_tokens_if_cold: 200_000, ...over,
});

describe("parsePromptCache", () => {
  it("converts epoch seconds to ms and keeps the fields", () => {
    const r = C.parsePromptCache(pc())!;
    expect(r.expiresAt).toBe(T0 + 60 * MIN);
    expect(r.lastMissAt).toBe(T0);
    expect(r).toMatchObject({ ttl: "1h", hitRatio: 0.93, misses: 3, requests: 40, recacheTokensIfCold: 200_000 });
    expect(r.lastMiss).toMatchObject({ causes: ["tools_changed"], toolsAdded: ["mcp__x__a"] });
    expect(r.missCauses).toEqual([{ name: "tools_changed", count: 2 }, { name: "ttl_expired_5m", count: 1 }]);
  });
  it("treats every field as optional (older Claude Code) and rejects non-objects", () => {
    const r = C.parsePromptCache({ warm: true, ttl: "5m", expires_at: null })!;
    expect(r).toMatchObject({ expiresAt: null, lastMiss: null, missCauses: [], hitRatio: null, requests: null, recacheTokensIfCold: null });
    for (const bad of [null, undefined, 5, "x", [], true]) expect(C.parsePromptCache(bad)).toBeNull();
  });
  it("drops junk values instead of trusting them", () => {
    const r = C.parsePromptCache(pc({ ttl: "2h", hit_ratio: 7, requests: -1, expires_at: "soon", last_miss_cause: { causes: ["<script>", "ok_cause"] }, miss_causes: { "<b>": 1, fine: 2, bad: "x" } }))!;
    expect(r).toMatchObject({ ttl: null, hitRatio: null, requests: null, expiresAt: null });
    expect(r.lastMiss!.causes).toEqual(["ok_cause"]);
    expect(r.missCauses).toEqual([{ name: "fine", count: 2 }]);
  });
});

describe("cause text", () => {
  it("maps known causes to plain English and shows unknown ones generically", () => {
    expect(C.causeText("tools_changed")).toMatch(/tools changed/);
    expect(C.causeText("system_prompt_changed")).toMatch(/system prompt/);
    expect(C.causeText("ttl_expired_5m")).toMatch(/5-minute/);
    expect(C.causeText("likely_server_side")).toMatch(/Anthropic/);
    expect(C.causeText("brand_new_cause")).toBe('Claude Code reported a cause called "brand_new_cause"');
    expect(C.causeLabel("brand_new_cause")).toBe("Unrecognised cause (brand_new_cause)");
  });
  it("adds tools added/removed and the system prompt delta when present", () => {
    const t = C.describeMiss({ causes: ["tools_changed", "system_prompt_changed"], toolsAdded: ["a", "b"], toolsRemoved: ["c"], systemCharDelta: 1234 })!;
    expect(t).toContain("added a, b");
    expect(t).toContain("removed c");
    expect(t).toContain("grew by 1,234 characters");
    expect(C.describeMiss({ causes: ["x"], toolsAdded: [], toolsRemoved: [], systemCharDelta: -50 })).toContain("shrank by 50");
    expect(C.describeMiss(null)).toBeNull();
  });
});

describe("staleness rule", () => {
  const rec = (t: number) => ({ ...C.parsePromptCache(pc())!, t });
  it("accepts a record saved at or after the last call, within the margin", () => {
    expect(C.usable(rec(T0 + MIN), T0)).toBe(true);
    expect(C.usable(rec(T0 - C.STALE_MARGIN_MS), T0)).toBe(true);
  });
  it("ignores one older than the last call by more than the margin", () => {
    expect(C.usable(rec(T0 - C.STALE_MARGIN_MS - 1), T0)).toBe(false);
    expect(C.usable(null, T0)).toBe(false);
    expect(C.usable(rec(T0), null as unknown as number)).toBe(false);
  });
  it("also drops a record whose expiry is before the last call (the call re-armed the cache)", () => {
    const r = { ...C.parsePromptCache(pc({ expires_at: sec(T0 + 5 * MIN) }))!, t: T0 + 10 * MIN };
    expect(C.exactCache(r, { model: "claude-opus-5-5", lastCallAt: T0 + 6 * MIN })).toBeNull();
  });
});

describe("exactCache", () => {
  it("prices the cold rebuild at the model's write price for the TTL", () => {
    const base = { ...C.parsePromptCache(pc())!, t: T0 };
    // Opus 5.5: input $4 -> 1h write $8/M; 200k tokens = $1.60
    expect(C.exactCache(base, { model: "claude-opus-5-5", lastCallAt: T0 })!.coldUsd).toBeCloseTo(1.6, 6);
    // 5m TTL: 1.25x = $5/M -> $1.00
    const five = { ...C.parsePromptCache(pc({ ttl: "5m" }))!, t: T0 };
    expect(C.exactCache(five, { model: "claude-opus-5-5", lastCallAt: T0 })!.coldUsd).toBeCloseTo(1.0, 6);
    // unknown model or null tokens: no price, but the rest still comes through
    expect(C.exactCache(base, { model: "mystery", lastCallAt: T0 })!.coldUsd).toBeNull();
    expect(C.exactCache({ ...base, recacheTokensIfCold: null }, { model: "claude-opus-5-5", lastCallAt: T0 })!.coldUsd).toBeNull();
  });
  it("says whether the last miss belongs to the latest turn, and sorts the breakdown", () => {
    const base = { ...C.parsePromptCache(pc({ miss_causes: { a: 1, b: 5 } }))!, t: T0 };
    const e = C.exactCache(base, { model: "claude-opus-5-5", lastCallAt: T0 })!;
    expect(e.lastMissIsLatest).toBe(true);
    expect(e.missCauses.map((c) => c.name)).toEqual(["b", "a"]);
    expect(C.exactCache({ ...base, lastMissAt: T0 - 10 * MIN, t: T0 + MIN }, { model: "claude-opus-5-5", lastCallAt: T0 })!.lastMissIsLatest).toBe(false);
  });
});

describe("recording and reading", () => {
  it("writes one 0600 file per session in a 0700 dir and overwrites it", () => {
    const dir = tmp();
    expect(C.recordPromptCache(dir, "sess-1", pc(), T0)).toBe(true);
    expect(C.recordPromptCache(dir, "sess-1", pc({ misses: 4 }), T0 + MIN)).toBe(true);
    expect(statSync(join(dir, "cache")).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "cache", "sess-1.json")).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, "cache"))).toEqual(["sess-1.json"]);
    expect(C.readPromptCache(dir, "sess-1")).toMatchObject({ t: T0 + MIN, misses: 4 });
  });
  it("refuses path-like session ids and missing or invalid prompt_cache", () => {
    const dir = tmp();
    for (const id of ["../evil", "a/b", "", undefined, 5]) expect(C.recordPromptCache(dir, id, pc(), T0)).toBe(false);
    expect(C.recordPromptCache(dir, "s", undefined, T0)).toBe(false);
    expect(C.readPromptCache(dir, "../evil")).toBeNull();
    expect(C.readPromptCache(dir, "nope")).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });
  it("the statusline command saves it, and a missing prompt_cache is a no-op", () => {
    const dir = tmp();
    render({ transcript_path: join(dir, "none.jsonl"), session_id: "abc", model: { id: "claude-opus-5-5" } }, T0, { dataDir: dir });
    expect(C.readPromptCache(dir, "abc")).toBeNull();
    render({ transcript_path: join(dir, "none.jsonl"), session_id: "abc", model: { id: "claude-opus-5-5" }, prompt_cache: pc() }, T0, { dataDir: dir });
    expect(C.readPromptCache(dir, "abc")).toMatchObject({ ttl: "1h" });
  });
});

describe("buildState: exact values win, silent fallback otherwise", () => {
  // one session, last turn at T0+10min on a 200k context with a 1h cache
  const entry = (min: number, read: number, w1h: number) => JSON.stringify({
    type: "assistant", timestamp: new Date(T0 + min * MIN).toISOString(), sessionId: "sx", cwd: "/p/proj",
    message: { id: `m${min}`, model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text: "hi" }],
      usage: { input_tokens: 2, cache_read_input_tokens: read, output_tokens: 10, cache_creation_input_tokens: w1h, cache_creation: { ephemeral_1h_input_tokens: w1h, ephemeral_5m_input_tokens: 0 } } },
  });
  const setup = () => {
    const root = tmp(); mkdirSync(join(root, "proj"));
    writeFileSync(join(root, "proj", "sx.jsonl"), [entry(0, 0, 190_000), entry(10, 190_000, 10_000)].join("\n") + "\n");
    return root;
  };
  const now = T0 + 12 * MIN;

  it("uses expires_at, the cold cost and the real cause when a fresh record exists", () => {
    const root = setup(), data = tmp();
    C.recordPromptCache(data, "sx", pc({ expires_at: sec(T0 + 70 * MIN), last_miss_at: sec(T0 + 10 * MIN) }), T0 + 10 * MIN + 2000);
    const st = buildState(root, { now, dataDir: data });
    expect(st.live.cacheExpiresAt).toBe(T0 + 70 * MIN); // the log says T0+10min+1h = the same here, so also check the cost
    expect(st.live.nextColdUsd).toBeCloseTo(1.6, 6);     // 200k tokens x $8/M, not 200k context from the log
    expect(st.cacheExact.lastMiss.text).toMatch(/tools changed/);
    expect(st.cacheExact.lastMissIsLatest).toBe(true);
    expect(st.cacheExact.missCauses[0]).toMatchObject({ name: "tools_changed", count: 2 });
  });
  it("falls back to the log values with no record, no data dir, a stale record, or a junk file", () => {
    const root = setup(), data = tmp();
    const bare = buildState(root, { now });
    expect(bare.cacheExact).toBeNull();
    expect(buildState(root, { now, dataDir: data }).cacheExact).toBeNull();
    C.recordPromptCache(data, "sx", pc(), T0 + 5 * MIN); // saved before the last call by more than the margin
    const stale = buildState(root, { now, dataDir: data });
    expect(stale.cacheExact).toBeNull();
    expect(stale.live.cacheExpiresAt).toBe(bare.live.cacheExpiresAt);
    expect(stale.live.nextColdUsd).toBe(bare.live.nextColdUsd);
    writeFileSync(join(data, "cache", "sx.json"), "{not json");
    expect(buildState(root, { now, dataDir: data }).cacheExact).toBeNull();
  });
});

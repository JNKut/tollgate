/**
 * Core of the Claude Code session analyzer, in plain JavaScript (no build step),
 * so the live status line can run it with bare `node` in ~50 ms. The TypeScript
 * report imports the same functions; types are in core.d.mts.
 *
 * What a Claude Code transcript looks like (~/.claude/projects/<project>/<session>.jsonl):
 * one JSON object per line. Assistant entries carry `message.usage`; one API response
 * is logged once per content block, so the same `message.id` appears several times
 * with identical usage. We count each id once.
 *
 * How a turn is billed (prompt caching):
 *   context  = input_tokens + cache_read_input_tokens + cache_creation_input_tokens
 *   cost     = input·price.in + read·price.cacheRead + write5m·1.25·price.in
 *            + write1h·2·price.in + output·price.out      (thinking is part of output)
 * The whole context is re-sent every turn. If it's cached that's cheap (a "read");
 * if the cache expired or was invalidated it's re-written at 1.25x or 2x input price.
 */

/** USD per 1M tokens. Writes default to 1.25x (5-minute) and 2x (1-hour) the input price. */
export const PRICES = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  // Haiku 5.5 has a long-prompt tier: prompts over 100K tokens bill at $0.50 / $2.50.
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, long: { above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05 } },
  // Older models still seen in logs (Cowork sessions often run an earlier default).
  // Input/output from Anthropic's model table; cache reads assumed 0.1x input.
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
  // no longer in the current model table; launch prices
  "claude-opus-4-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3 },
};

/** Which app wrote a transcript, from its `entrypoint` field. */
export function appName(entrypoint) {
  return { cli: "Terminal", "claude-desktop": "Desktop app", "local-agent": "Cowork", "claude-vscode": "VS Code" }[entrypoint] ?? (entrypoint ? "Claude Code" : null);
}

/** "claude-haiku-4-5-20251001" -> "claude-haiku-4-5"; strips a trailing date and any "[1m]" tag. */
export function normalizeModel(id) {
  return String(id ?? "").replace(/\[.*?\]$/, "").replace(/-\d{8}$/, "");
}

/** Price for a model at a given context size, or null if we don't know the model. */
export function priceFor(model, context = 0) {
  const key = normalizeModel(model);
  const p = Object.hasOwn(PRICES, key) ? PRICES[key] : null; // a model named "constructor" is not a price
  if (!p) return null;
  const base = p.long && context > p.long.above ? p.long : p;
  return { input: base.input, output: base.output, cacheRead: base.cacheRead, write5m: base.input * 1.25, write1h: base.input * 2 };
}

/** Cost of one call, split by where the money went. All zeros (and priced=false) for an unknown model. */
export function callCost(c) {
  const p = priceFor(c.model, c.context);
  if (!p) return { priced: false, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 };
  const input = (c.input * p.input) / 1e6;
  const cacheRead = (c.read * p.cacheRead) / 1e6;
  const cacheWrite = (c.w5m * p.write5m + c.w1h * p.write1h) / 1e6;
  const output = (c.output * p.output) / 1e6;
  return { priced: true, input, cacheRead, cacheWrite, output, total: input + cacheRead + cacheWrite + output };
}

/** Text of a user entry if it is something the person typed, else null (tool results, hooks, meta). */
function promptText(d) {
  if (d.type !== "user" || d.isMeta || d.isCompactSummary || d.isVisibleInTranscriptOnly) return null;
  const content = d.message?.content;
  let text = null;
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    if (content.some((b) => b?.type === "tool_result")) return null;
    text = content.filter((b) => b?.type === "text").map((b) => b.text).join(" ");
  }
  if (!text) return null;
  // drop injected context blocks; what's left is what the person typed
  text = text.replace(/<(system-reminder|local-command-stdout|local-command-stderr|command-stdout|bash-stdout|bash-stderr)>[\s\S]*?<\/\1>/g, " ");
  if (/^\s*<(local-command|bash-input)/.test(text)) return null;
  text = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (/^\[Request interrupted by user/.test(text)) return null;
  return text || null;
}

/**
 * Parse one transcript's text into calls, prompts and compactions.
 * Lines that don't contain the fields we need are skipped before JSON.parse (fast path for the status line).
 */
export function parseTranscript(text) {
  const calls = [];
  const prompts = [];
  const compactions = [];
  const seen = new Map(); // message id -> call (one message can span several lines, one per content block)
  let sessionId = null, cwd = null, title = null, costState = null, entrypoint = null;

  for (const line of text.split("\n")) {
    if (!line) continue;
    const interesting = line.includes('"usage"') || line.includes('"type":"user"') || line.includes("compact_boundary")
      || line.includes("cost-state") || line.includes("-title") || (!cwd && line.includes('"cwd"'))
      || (!entrypoint && line.includes('"entrypoint"'));
    if (!interesting) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    sessionId ??= d.sessionId ?? null;
    if (!cwd && typeof d.cwd === "string") cwd = d.cwd;
    if (!entrypoint && typeof d.entrypoint === "string") entrypoint = d.entrypoint;
    if (d.type === "custom-title" && d.customTitle) title = d.customTitle;
    else if (d.type === "ai-title" && d.title && !title) title = d.title;
    if (d.type === "cost-state") { costState = { totalUsd: d.totalCostUSD, modelUsage: d.modelUsage ?? {} }; continue; }
    if (d.subtype === "compact_boundary" && d.compactMetadata) {
      compactions.push({ ts: Date.parse(d.timestamp), trigger: d.compactMetadata.trigger, pre: d.compactMetadata.preTokens, post: d.compactMetadata.postTokens });
      continue;
    }
    const t = promptText(d);
    if (t !== null) { prompts.push({ ts: Date.parse(d.timestamp), text: t }); continue; }

    const m = d.message;
    if (d.type !== "assistant" || !m || !m.usage || m.model === "<synthetic>") continue;
    const id = m.id ?? d.requestId ?? d.uuid;
    const blocks = Array.isArray(m.content) ? m.content.filter((b) => b?.type === "tool_use") : [];
    const agents = blocks.filter((b) => b.name === "Agent" || b.name === "Task").length;
    const dup = seen.get(id);
    if (dup) { dup.tools += blocks.length; dup.agents += agents; continue; }
    const u = m.usage;
    const read = u.cache_read_input_tokens ?? 0;
    const created = u.cache_creation_input_tokens ?? 0;
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    const w5m = u.cache_creation ? (u.cache_creation.ephemeral_5m_input_tokens ?? 0) : created; // no breakdown: assume 5m
    const input = u.input_tokens ?? 0;
    const call = {
      id, ts: Date.parse(d.timestamp), model: m.model, sidechain: !!d.isSidechain,
      ttl: w1h > 0 || d.promptCacheRequested === "1h" ? 3600_000 : 300_000,
      input, read, w5m, w1h, output: u.output_tokens ?? 0,
      thinking: u.output_tokens_details?.thinking_tokens ?? 0,
      context: input + read + created,
      tools: blocks.length, agents,
    };
    seen.set(id, call);
    calls.push(call);
  }
  calls.sort((a, b) => a.ts - b.ts);
  prompts.sort((a, b) => a.ts - b.ts);
  return { sessionId, cwd, title, costState, entrypoint, calls, prompts, compactions };
}

/**
 * A "cache miss" is a call that had to re-write most of its context instead of reading it.
 * Normal turns only write what's new since the last call (the latest tool result or message).
 * Cause: "idle" if the gap since the previous call exceeded the cache lifetime,
 *        "compaction" if the context was just compacted (expected, and small),
 *        "other" otherwise (model switch, changed tools or system prompt, ...).
 * `excessUsd` is what the miss cost beyond a normal turn: tokens that should have been
 * cheap reads, billed as writes instead.
 */
export function findMisses(calls, compactions = []) {
  const out = [];
  let prev = null;
  for (const c of calls.filter((x) => !x.sidechain)) {
    const written = c.w5m + c.w1h;
    // Everything the previous call sent was cached; a healthy turn reads it all back.
    // (A big new file in the turn is a large *write* but not a miss: the old prefix was still read.)
    if (prev && prev.context >= 10_000 && c.read < 0.5 * prev.context && written > 0) {
      const p = priceFor(c.model, c.context);
      const gap = c.ts - prev.ts;
      const compacted = compactions.some((k) => k.ts > prev.ts && k.ts <= c.ts);
      const shouldHaveBeenRead = Math.min(written, Math.max(0, prev.context - c.read));
      const writePrice = c.w1h > 0 ? p?.write1h : p?.write5m;
      const excessUsd = p && writePrice ? (shouldHaveBeenRead * (writePrice - p.cacheRead)) / 1e6 : 0;
      out.push({ call: c, gapMs: gap, cause: compacted ? "compaction" : gap > prev.ttl ? "idle" : "other", rewritten: written, excessUsd });
    }
    prev = c;
  }
  return out;
}

/**
 * What would it have saved to compact (or start fresh) whenever context passed `threshold`?
 * Walk the calls; after a reset, every later call carries `offset` fewer tokens, which would
 * have been cache reads. Each reset itself costs about one full read of the context plus
 * `summaryTokens` of output for the summary. This is an upper bound: it ignores the turns
 * spent re-explaining things the summary lost.
 */
export function compactionWhatIf(calls, threshold, resetTo = 35_000, summaryTokens = 8_000) {
  let offset = 0, saved = 0, resets = 0, cost = 0;
  for (const c of calls.filter((x) => !x.sidechain)) {
    const p = priceFor(c.model, c.context);
    if (!p) continue;
    if (c.context < offset) offset = 0; // a real compaction already happened
    const effective = c.context - offset;
    if (effective > threshold) {
      resets++;
      cost += (effective * p.cacheRead + summaryTokens * p.output) / 1e6;
      offset = c.context - resetTo;
    }
    saved += (offset * p.cacheRead) / 1e6;
  }
  return { threshold, resets, savedUsd: saved, resetCostUsd: cost, netUsd: saved - cost };
}

/** "$0.042", "$1.23", "$16.4" ("?" when unknown). */
export function fmtUsd(x) {
  return x == null ? "?" : x >= 10 ? `$${x.toFixed(1)}` : x >= 0.1 ? `$${x.toFixed(2)}` : `$${x.toFixed(3)}`;
}

/** 312_400 -> "312k" */
export function fmtK(n) {
  return `${Math.round(n / 1000)}k`;
}

/**
 * The one thing worth acting on right now, most urgent first, or null.
 * Shared by the status line and the popup so both always say the same thing.
 *   cold:    cache expired and the context is big, so the next turn re-writes all of it
 *   rebuilt: the last turn paid to rebuild the cache (break or model/settings change)
 *   big:     context past `ctxWarn`; every turn re-reads all of it
 */
export function advice(s, ctxWarn = 200_000) {
  if (s.empty) return null;
  if (!s.cacheWarm && s.context > 50_000) {
    return { kind: "cold", text: `re-sending ${fmtK(s.context)} at write price; a new session or /compact first is cheaper` };
  }
  if (s.lastMiss && s.lastMiss.cause !== "compaction" && s.lastMiss.excessUsd > 0.05) {
    const why = s.lastMiss.cause === "idle" ? "break was longer than the cache lasts" : "model or settings changed";
    return { kind: "rebuilt", text: `last turn rebuilt the cache (${why}): +${fmtUsd(s.lastMiss.excessUsd)}` };
  }
  if (s.context > ctxWarn) {
    return { kind: "big", text: `ctx ${fmtK(s.context)}: /compact or start fresh (every turn re-reads all of it)` };
  }
  return null;
}

/** One-line live summary for the status line, computed from the current session's calls. */
export function liveStatus(parsed, now = Date.now()) {
  const calls = parsed.calls.filter((c) => !c.sidechain);
  const last = calls[calls.length - 1];
  let sessionUsd = 0;
  for (const c of parsed.calls) sessionUsd += callCost(c).total;
  if (!last) return { empty: true, sessionUsd };
  const lastPrompt = parsed.prompts.filter((p) => p.ts <= now).pop();
  let promptUsd = 0;
  for (const c of parsed.calls) if (!lastPrompt || c.ts >= lastPrompt.ts) promptUsd += callCost(c).total;
  const p = priceFor(last.model, last.context);
  const misses = findMisses(calls, parsed.compactions);
  const lastMiss = misses.length && misses[misses.length - 1].call === last ? misses[misses.length - 1] : null;
  const expiresAt = last.ts + last.ttl;
  // Compacted since the last call: the conversation is now the (uncached) summary, so the
  // next turn writes `post` tokens once and the old context no longer matters.
  const compaction = parsed.compactions.filter((k) => k.ts > last.ts && k.ts <= now).pop() ?? null;
  const context = compaction ? compaction.post : last.context;
  return {
    empty: false,
    model: last.model,
    context,
    sessionUsd,
    promptUsd,
    // the minimum the next turn costs just to re-send the context: warm vs expired cache
    nextWarmUsd: p ? (context * p.cacheRead) / 1e6 : null,
    nextColdUsd: p ? (context * (last.ttl > 300_000 ? p.write1h : p.write5m)) / 1e6 : null,
    cacheExpiresAt: expiresAt,
    cacheWarm: !compaction && now < expiresAt,
    compacted: compaction ? { pre: compaction.pre, post: compaction.post } : null,
    lastMiss: compaction ? null : lastMiss,
  };
}

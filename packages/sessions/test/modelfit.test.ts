import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as F from "../modelfit.mjs";
import { parseTranscript } from "../src/core.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "tollgate-fit-"));
const NOW = Date.UTC(2026, 10, 16, 12, 0);
const MIN = 60_000;
const iso = (t: number) => new Date(t).toISOString();

type Turn = { output?: number; tools?: string[]; context?: number };
type P = { text: string; at: number; turns: Turn[] };

/** A Claude Code log: each prompt followed by its model calls; tool calls logged on a second line like Claude Code does. */
function transcript(sessionId: string, prompts: P[], model = "claude-opus-5-5") {
  const out: object[] = [];
  let n = 0;
  for (const p of prompts) {
    out.push({ type: "user", timestamp: iso(p.at), sessionId, cwd: "/Users/someone/secret-project", message: { role: "user", content: p.text } });
    p.turns.forEach((t, i) => {
      const id = `${sessionId}-m${n++}`;
      const usage = { input_tokens: 2, cache_read_input_tokens: t.context ?? 20_000, cache_creation_input_tokens: 500, output_tokens: t.output ?? 200 };
      const ts = iso(p.at + (i + 1) * 1000);
      out.push({ type: "assistant", timestamp: ts, sessionId, message: { id, model, role: "assistant", content: [{ type: "thinking", thinking: "" }], usage } });
      if (t.tools?.length) out.push({ type: "assistant", timestamp: ts, sessionId, message: { id, model, role: "assistant", content: t.tools.map((name) => ({ type: "tool_use", name, id: `${id}-${name}`, input: {} })), usage } });
    });
  }
  return out.map((x) => JSON.stringify(x)).join("\n") + "\n";
}

/** 12 quick renames, 6 big design prompts, all on Opus, in the last week. */
function history(root: string) {
  const prompts: P[] = [];
  for (let i = 0; i < 12; i++) prompts.push({ text: `rename zebraWidget${i} to giraffeWidget`, at: NOW - (i + 1) * 60 * MIN, turns: [{ tools: ["Edit"] }, { output: 80 }] });
  for (let i = 0; i < 6; i++) prompts.push({ text: `design a new caching layer for the quokka service with retries and metrics`, at: NOW - (i + 20) * 60 * MIN, turns: [{ tools: ["Read", "Read"] }, { tools: ["Agent"] }, { output: 3000 }, { output: 900 }] });
  prompts.sort((a, b) => a.at - b.at);
  const dir = join(root, "-Users-someone-secret-project");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "s1.jsonl"), transcript("s1", prompts));
}

describe("model fit", () => {
  it("keeps only a verb from the fixed list, a size and flags: never the prompt's words", () => {
    const f = F.features("Rename secretFunction in /Users/bob/private/app.ts and lib/util.ts");
    expect(f).toMatchObject({ verb: "rename", group: "quick", size: "xs", code: false, paths: 2 });
    expect(JSON.stringify(f)).not.toMatch(/secret|bob|private|app\.ts/i);
    expect(F.features("hmm the zebra thing").verb).toBe("other");
    expect(F.features("why does this fail?\n```\nTypeError: x is undefined\n```").code).toBe(true);
    expect(F.features("x ".repeat(100)).size).toBe("l");
  });

  it("counts tool calls logged on later lines of the same message, and sorts prompts into small and tiny", () => {
    const parsed = parseTranscript(transcript("s", [
      { text: "rename a to b", at: NOW, turns: [{ tools: ["Edit", "Edit"] }, { output: 50 }] },
      { text: "what is a closure", at: NOW + MIN, turns: [{ output: 300 }] },
      { text: "build it", at: NOW + 2 * MIN, turns: [{ tools: ["Agent"] }, { output: 100 }] },
    ]));
    expect(parsed.calls[0]).toMatchObject({ tools: 2, agents: 0 });
    expect(parsed.calls.map((c) => c.id)).toHaveLength(5);
    const o = F.promptOutcomes(parsed);
    expect(o.map((x) => [x.small, x.tiny])).toEqual([[true, false], [true, true], [false, false]]);
  });

  it("learns from the logs, saves no text, and summarizes the week", () => {
    const root = tmp(), data = tmp();
    history(root);
    const idx = F.learn({ dataDir: data, roots: [root], now: NOW });
    expect(idx.verbs.rename).toEqual({ n: 12, small: 12, tiny: 0 });
    expect(idx.verbs.design).toMatchObject({ n: 6, small: 0 });
    expect(idx.week).toMatchObject({ prompts: 18, bigPrompts: 18, smallBig: 12 });
    expect(idx.week.onSonnetUsd).toBeCloseTo(idx.week.smallBigUsd / 2, 6);
    const saved = readFileSync(join(data, F.INDEX_FILE), "utf8");
    expect(saved).not.toMatch(/zebra|giraffe|quokka|caching|secret|someone/);
    expect(F.learnIfStale({ dataDir: data, roots: [root], now: NOW + 3600_000 })).toBe(false);
    expect(F.learnIfStale({ dataDir: data, roots: [root], now: NOW + 7 * 3600_000 })).toBe(true);
  });

  it("suggests a cheaper model only from a bigger one, and Haiku only from your own history", () => {
    const root = tmp();
    history(root);
    const index = F.buildIndex({ roots: [root], now: NOW });
    expect(F.suggest("rename fooBar to bazQux", { model: "claude-opus-5-5", index })?.to).toBe("sonnet");
    expect(F.suggest("design a new caching layer for the quokka service with retries and metrics", { model: "claude-opus-5-5", index })).toBeNull();
    expect(F.suggest("rename fooBar to bazQux", { model: "claude-sonnet-5-5", index })).toBeNull();
    expect(F.suggest("rename fooBar to bazQux", { model: "claude-haiku-5-5", index })).toBeNull();
    // with no history at all, the guess alone is not confident enough except for very short quick ones
    expect(F.suggest("list the files", { model: "claude-opus-5-5" })?.to).toBe("sonnet");
    expect(F.suggest("refactor the parser", { model: "claude-opus-5-5" })).toBeNull();
  });

  it("stays quiet when switching would cost more than it saves", () => {
    const prompt = "list the files";
    // a fresh session: nothing cached yet, switching is free
    expect(F.decide({ prompt, model: "claude-opus-5-5", context: 0 })?.text).toMatch(/\/model sonnet/);
    // 300k warm on Opus: Sonnet would have to write all of it into its own cache
    expect(F.switchCost({ from: "claude-opus-5-5", to: F.TARGETS.sonnet, context: 300_000, warm: true, ttl: 3600_000 })).toBeCloseTo(300_000 * (4 - 0.2) / 1e6, 6);
    expect(F.decide({ prompt, model: "claude-opus-5-5", context: 300_000, warm: true, ttl: 3600_000 })).toBeNull();
    // same context, but the cache expired anyway: switching costs nothing extra
    const cold = F.decide({ prompt, model: "claude-opus-5-5", context: 300_000, warm: false, ttl: 3600_000 });
    expect(cold?.text).toMatch(/costs nothing extra/);
    expect(F.decide({ prompt, model: "claude-opus-5-5", context: 5_000, warm: true })?.cost).toBeGreaterThan(0);
  });

  it("scores its hints against what the prompt turned into, and pauses when it's often wrong", () => {
    const root = tmp();
    history(root);
    // hints that said "sonnet" right before each big design prompt: all wrong
    const parsed = parseTranscript(readFileSync(join(root, "-Users-someone-secret-project", "s1.jsonl"), "utf8"));
    const big = F.promptOutcomes(parsed).filter((o) => !o.small);
    const small = F.promptOutcomes(parsed).filter((o) => o.small);
    const wrong = [...big, ...big].map((o) => ({ t: o.ts - 500, session: "s1", to: "sonnet" as const, key: o.features.key }));
    let idx = F.buildIndex({ roots: [root], hints: wrong, now: NOW });
    expect(idx.hints).toMatchObject({ scored: 12, right: 0 });
    expect(idx.quiet).toBe(true);
    expect(F.decide({ prompt: "list the files", model: "claude-opus-5-5", index: idx })).toBeNull();
    const right = small.map((o) => ({ t: o.ts - 500, session: "s1", to: "sonnet" as const, key: o.features.key }));
    idx = F.buildIndex({ roots: [root], hints: right, now: NOW });
    expect(idx.hints).toMatchObject({ scored: 12, right: 12 });
    expect(idx.quiet).toBe(false);
  });
});

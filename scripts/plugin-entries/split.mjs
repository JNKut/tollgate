import { homedir } from "node:os";
import { join } from "node:path";
import { readLimits } from "../../packages/sessions/limits.mjs";
import { defaultDataDir } from "../../packages/sessions/limits.mjs";
import { projectKey } from "../../packages/sessions/runs.mjs";
import { DEFAULT_AGENT_USD, backfillCards, capacity, planSplit, readCards, refreshCalib, runsOut, typeStats } from "../../packages/sessions/efficiency.mjs";

// usage: echo '{"tasks":[{"name":"...","paths":["src/x"],"edits":false}]}' | split.mjs
const MAX = 64 * 1024;
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { raw += c; if (raw.length > MAX) { console.log("Tollgate: task list too long."); process.exit(0); } });
process.stdin.on("end", () => {
  try {
    const tasks = JSON.parse(raw || "{}").tasks;
    if (!Array.isArray(tasks) || !tasks.length || tasks.length > 40) return console.log('Tollgate: pass {"tasks":[{"name":"...","paths":["..."],"edits":true|false}]} (1 to 40 tasks).');
    const clean = tasks.map((t, i) => ({
      name: String(t?.name ?? `task ${i + 1}`).slice(0, 120),
      prompt: String(t?.prompt ?? "").slice(0, 4000),
      paths: Array.isArray(t?.paths) ? t.paths.filter((p) => typeof p === "string").slice(0, 50).map((p) => p.slice(0, 300)) : [],
      edits: t?.edits === true,
    }));
    const dataDir = defaultDataDir(), claudeHome = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), now = Date.now();
    backfillCards(dataDir, claudeHome, projectKey, now);
    const limits = readLimits({ dataDir, now });
    const pctPerUsd = refreshCalib({ dataDir, claudeHome, limits, now });
    const cards = readCards(dataDir);
    const per = typeStats(cards, "general-purpose", now).medianUsd ?? typeStats(cards, null, now).medianUsd ?? DEFAULT_AGENT_USD;
    const fresh = limits?.fiveHour && limits.ageMs <= 30 * 60_000 ? limits.fiveHour.pct : null;
    const cap = capacity({ pct: fresh, pctPerUsd, agentUsd: per, runsOutBeforeReset: fresh != null && runsOut(limits.fiveHour, now) });
    const plan = planSplit(clean, { cap });
    const out = [`Tollgate split plan: ${clean.length} task${clean.length === 1 ? "" : "s"} → ${plan.groups.length} agent${plan.groups.length === 1 ? "" : "s"}, run ${plan.atOnce} at once${plan.queued ? `, then ${plan.queued} more as those finish` : ""}.`, `Why that many: ${plan.why}.`, ""];
    plan.groups.forEach((g, i) => {
      out.push(`Agent ${i + 1}${i >= plan.atOnce ? " (queue)" : ""}: ${g.tasks.join(" + ")}${g.model ? " · Haiku (read-only)" : ""}`);
      if (g.tasks.length > 1) out.push(`  together because they share ${g.shared.slice(0, 4).join(", ")}: one agent reads those once`);
    });
    if (fresh != null) out.push("", `5-hour limit now: ${Math.round(fresh)}%${cap ? ` · one agent ≈ ${cap.perAgentPct.toFixed(1)} points (from your history)` : ""}.`);
    console.log(out.join("\n"));
  } catch (e) {
    console.log(`Tollgate: couldn't plan the split (${e instanceof Error ? e.message : "error"}).`);
  }
});

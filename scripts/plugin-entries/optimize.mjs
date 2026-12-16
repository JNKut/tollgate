import { homedir } from "node:os";
import { join } from "node:path";
import { defaultDataDir } from "../../packages/sessions/limits.mjs";
import { projectKey } from "../../packages/sessions/runs.mjs";
import { backfillCards, readCards, readSettings, typeStats, writeSettings, money } from "../../packages/sessions/efficiency.mjs";

// usage: optimize.mjs [status] | [models|brief|fold] [on|off] | all [on|off]
const [what = "status", val] = process.argv.slice(2);
const dataDir = defaultDataDir();
const NAMES = { models: "Offer Haiku for read-only agents (asks every time)", brief: "Brief new agents (short reports, no re-reads, what siblings cover)", fold: "Ask before a new agent overlaps a running one" };
try {
  if (what !== "status") {
    const on = val === "on" ? true : val === "off" ? false : null;
    if (on === null || !(what in NAMES || what === "all")) { console.log("usage: /tollgate:tollgate-optimize [status] | models|brief|fold|all on|off"); process.exit(0); }
    writeSettings(dataDir, what === "all" ? { models: on, brief: on, fold: on } : { [what]: on });
  }
  const s = readSettings(dataDir);
  const added = backfillCards(dataDir, process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), projectKey);
  const cards = readCards(dataDir);
  const out = ["Tollgate agent optimizations:"];
  for (const k of Object.keys(NAMES)) out.push(`  ${s[k] ? "on " : "off"}  ${k.padEnd(6)} ${NAMES[k]}`);
  const types = [...new Set(cards.map((c) => c.type))];
  out.push("", `Learned from ${cards.length} past agent${cards.length === 1 ? "" : "s"}${added ? ` (${added} just added from saved transcripts)` : ""}:`);
  for (const t of types.slice(0, 10)) {
    const st = typeStats(cards, t);
    if (!st.runs) continue;
    out.push(`  ${t}: ${st.runs} runs · typical ${money(st.medianUsd)} · ${st.readOnlyShare == null ? "all on Haiku" : `${Math.round(st.readOnlyShare * 100)}% read-only on bigger models`} · ${Math.round((st.poorShare ?? 0) * 100)}% wasteful`);
  }
  console.log(out.join("\n"));
} catch (e) {
  console.log(`Tollgate: ${e instanceof Error ? e.message : "error"}`);
}

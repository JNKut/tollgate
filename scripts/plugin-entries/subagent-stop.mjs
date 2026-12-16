import { cleanId, cleanType, logAgentEvent } from "../../packages/sessions/runs.mjs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readLimits } from "../../packages/sessions/limits.mjs";
import { cardForFile, refreshCalib, saveCard } from "../../packages/sessions/efficiency.mjs";
import { runHook } from "./hook.mjs";

runHook((input, { dataDir, project, session, now }) => {
  if (input.hook_event_name !== "SubagentStop") return;
  const ok = logAgentEvent(dataDir, { ev: "stop", project, session, agent: input.agent_id, type: input.agent_type }, now);
  const path = input.agent_transcript_path;
  if (!ok || typeof path !== "string" || !path.endsWith(".jsonl") || !/\/subagents\/agent-[A-Za-z0-9_-]+\.jsonl$/.test(path)) return;
  const got = cardForFile(path);
  if (got) saveCard(dataDir, got.card, { agent: cleanId(input.agent_id), session, project, type: cleanType(input.agent_type) }, now);
  // keep "limit points per dollar" fresh for the next launch's capacity estimate (once a day; ~0.2 s)
  refreshCalib({ dataDir, claudeHome: process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), limits: readLimits({ dataDir, now }), now });
});

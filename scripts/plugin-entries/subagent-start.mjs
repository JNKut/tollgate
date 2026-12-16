import { logAgentEvent, readAgents, runningAgents } from "../../packages/sessions/runs.mjs";
import { liveSiblings, readCards, readSettings, startBrief } from "../../packages/sessions/efficiency.mjs";
import { runHook } from "./hook.mjs";

runHook((input, { dataDir, project, session, now }) => {
  if (input.hook_event_name !== "SubagentStart") return;
  const ok = logAgentEvent(dataDir, { ev: "start", project, session, agent: input.agent_id, type: input.agent_type }, now);
  if (!ok || !readSettings(dataDir).brief) return;
  const agents = readAgents(dataDir);
  const latest = new Map();
  for (const e of agents) if (e.project === project && e.ev === "start") latest.set(e.agent, e);
  const others = runningAgents(agents, { project, now }).filter((id) => id !== input.agent_id).map((id) => latest.get(id)).filter(Boolean);
  const brief = startBrief({ type: input.agent_type, siblings: liveSiblings(others, input.transcript_path), cards: readCards(dataDir), now });
  return { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: brief } };
});

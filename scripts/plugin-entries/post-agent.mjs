import { logOutcome } from "../../packages/sessions/runs.mjs";
import { cardForFile, modelName, money, subagentTranscript } from "../../packages/sessions/efficiency.mjs";
import { runHook } from "./hook.mjs";

runHook((input, { dataDir, now }) => {
  if (input.hook_event_name !== "PostToolUse" || (input.tool_name !== "Agent" && input.tool_name !== "Task")) return;
  const r = input.tool_response && typeof input.tool_response === "object" ? input.tool_response : {};
  logOutcome(dataDir, { id: input.tool_use_id, outcome: "launched", model: r.resolvedModel, agent: r.agentId }, now);
  if (r.status !== "completed") return; // background launches report later; their card is made at SubagentStop
  const got = cardForFile(subagentTranscript(input.transcript_path, r.agentId));
  if (!got || got.card.grade === "good") return; // tell main Claude only when there's something to change
  const c = got.card;
  return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: `Tollgate report card for that ${r.agentType ?? "subagent"} (${modelName(c.model)}, ~${money(c.usd)} API-equivalent): ${c.grade === "poor" ? "wasteful" : "some waste"}: ${c.why}. Apply this to the next agents you launch.` } };
});

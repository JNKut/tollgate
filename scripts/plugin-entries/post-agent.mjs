import { logOutcome } from "../../packages/sessions/runs.mjs";
import { runHook } from "./hook.mjs";

runHook((input, { dataDir, now }) => {
  if (input.hook_event_name !== "PostToolUse" || (input.tool_name !== "Agent" && input.tool_name !== "Task")) return;
  logOutcome(dataDir, { id: input.tool_use_id, outcome: "launched" }, now);
});

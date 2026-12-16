import { logAgentEvent } from "../../packages/sessions/runs.mjs";
import { runHook } from "./hook.mjs";

runHook((input, { dataDir, project, session, now }) => {
  if (input.hook_event_name !== "SubagentStop") return;
  logAgentEvent(dataDir, { ev: "stop", project, session, agent: input.agent_id, type: input.agent_type }, now);
});

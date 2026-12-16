import { logAgentEvent } from "../../packages/sessions/runs.mjs";
import { runHook } from "./hook.mjs";

runHook((input, { dataDir, project, session, now }) => {
  if (input.hook_event_name !== "SubagentStart") return;
  logAgentEvent(dataDir, { ev: "start", project, session, agent: input.agent_id, type: input.agent_type }, now);
});

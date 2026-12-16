import { adviceNow, logCheck, cleanId } from "../../packages/sessions/runs.mjs";
import { runHook } from "./hook.mjs";

// -p / SDK runs have nobody to answer a prompt, and Claude Code turns "ask" into a denial there.
const headless = () => /^sdk/.test(process.env.CLAUDE_CODE_ENTRYPOINT ?? "");

runHook((input, { dataDir, project, session, now }) => {
  if (input.hook_event_name !== "PreToolUse" || (input.tool_name !== "Agent" && input.tool_name !== "Task")) return;
  const { running, advice } = adviceNow({ dataDir, project, now });
  // dontAsk and headless runs can't answer a prompt (an "ask" would become a denial): record, don't ask.
  const cantAsk = input.permission_mode === "dontAsk" || headless();
  const shown = cantAsk && advice.tripped ? { ...advice, tripped: false, reason: `${advice.reason} (not asked: no one to answer a prompt in this mode)` } : advice;
  logCheck(dataDir, { id: cleanId(input.tool_use_id), project, session, running, advice: shown }, now);
  if (!shown.tripped) return; // no decision: the user's normal permission settings apply
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: shown.reason } };
});

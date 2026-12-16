import { readLimits } from "../../packages/sessions/limits.mjs";
import { cleanId, logCheck, queueAdvice, readAgents, readDecisions, runningAgents } from "../../packages/sessions/runs.mjs";
import {
  DEFAULT_AGENT_USD, askReason, capacity, launchAdvice, liveSiblings, modelFit, readCalib, readCards, readSettings, runsOut,
  suggestionHistory, typeStats,
} from "../../packages/sessions/efficiency.mjs";
import { runHook } from "./hook.mjs";

// -p / SDK runs have nobody to answer a prompt, and Claude Code turns "ask" into a denial there.
const headless = () => /^sdk/.test(process.env.CLAUDE_CODE_ENTRYPOINT ?? "");

runHook((input, { dataDir, project, session, now }) => {
  if (input.hook_event_name !== "PreToolUse" || (input.tool_name !== "Agent" && input.tool_name !== "Task")) return;
  const ti = input.tool_input && typeof input.tool_input === "object" ? input.tool_input : {};
  const type = typeof ti.subagent_type === "string" && ti.subagent_type ? ti.subagent_type : "general-purpose";
  const agents = readAgents(dataDir), decisions = readDecisions(dataDir), cards = readCards(dataDir), settings = readSettings(dataDir);

  // the limit rule (runs.mjs), unchanged
  const runIds = runningAgents(agents, { project, now });
  const limits = readLimits({ dataDir, now });
  const limit = queueAdvice({ running: runIds.length, limits, now });

  // efficiency: who's running and on what, model fit, how many fit
  const latest = new Map();
  for (const e of agents) if (e.project === project && e.ev === "start") latest.set(e.agent, e);
  const siblings = liveSiblings(runIds.map((id) => latest.get(id)).filter(Boolean), input.transcript_path);
  const history = suggestionHistory({ decisions, agents, cards, type, session, now });
  const fit = modelFit({ toolInput: ti, parentModel: input.model, cards, history, now });
  const usual = typeStats(cards, type, now).medianUsd ?? typeStats(cards, null, now).medianUsd ?? DEFAULT_AGENT_USD;
  const fresh = limits?.fiveHour && limit.source !== "none" ? limits.fiveHour.pct : null;
  const cap = capacity({ pct: fresh, pctPerUsd: readCalib(dataDir, now), agentUsd: fit.suggest && fit.estHaikuUsd ? fit.estHaikuUsd : usual, runsOutBeforeReset: fresh != null && runsOut(limits.fiveHour, now) });
  // dontAsk and headless runs can't answer a prompt (an "ask" would become a denial): record, never ask or change.
  const cantAsk = input.permission_mode === "dontAsk" || headless();
  const a = launchAdvice({ limit, running: siblings, toolInput: ti, fit, cap, settings, canAsk: !cantAsk, now });
  const would = cantAsk && launchAdvice({ limit, running: siblings, toolInput: ti, fit, cap, settings, now }).ask;
  const ask = a.ask, suggest = a.suggest;
  const reason = askReason(a, { question: ask }) + (would ? " (not asked: no one to answer a prompt in this mode)" : "");
  logCheck(dataDir, {
    id: cleanId(input.tool_use_id), project, session, running: runIds.length,
    advice: { ...limit, tripped: ask, reason }, extra: { type, verdict: a.verdict, capacity: a.capacity, suggest, overlap: a.shared.length },
  }, now);
  if (!ask) return a.verdict !== "alongside" && a.note ? { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: a.note } } : undefined;
  const out = { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason };
  if (suggest) out.updatedInput = { ...ti, model: "haiku" }; // shown in the prompt; nothing changes unless the person approves
  if (a.note) out.additionalContext = a.note;
  return { hookSpecificOutput: out };
});

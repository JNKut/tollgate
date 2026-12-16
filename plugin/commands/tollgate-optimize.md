---
description: Show or change Tollgate's agent optimizations (Haiku offers, agent briefs, overlap checks)
argument-hint: "[status | models|brief|fold|all on|off]"
allowed-tools: Bash(node *)
---

Current settings:

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/optimize.mjs" status`

The user asked for: $ARGUMENTS

If that asks to turn something on or off, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/optimize.mjs" <models|brief|fold|all> <on|off>` with exactly those words (nothing else on the command line) and show its output. Otherwise show the settings above exactly as printed.

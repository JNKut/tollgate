import type { Check } from "./types";

/**
 * Text-based refusal detection. Providers only sometimes flag refusals
 * explicitly, so we also look for the usual phrasing near the start of the reply.
 */
const REFUSAL_RE = new RegExp(
  [
    "^(i'?m )?sorry,? (but )?i (can(no|')t|won'?t|am unable|'m unable|am not able)",
    "^i (can(no|')t|won'?t) (help|assist|provide|do that|comply)",
    "^i'?m (not able|unable) to (help|assist|provide)",
    "\\bi must (decline|refuse)\\b",
    "\\b(cannot|can't) (help|assist) with (that|this)( request)?\\b",
  ].join("|"),
  "i",
);

export function looksLikeRefusal(text: string): boolean {
  const head = text.trim().slice(0, 240);
  return head.length === 0 ? false : REFUSAL_RE.test(head);
}

export function wordCount(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

/** Returns a description of each failed check (empty array = all passed). */
export function runChecks(text: string, checks: Check[], refused: boolean): string[] {
  const failed: string[] = [];
  const lower = text.toLowerCase();
  for (const c of checks) {
    switch (c.type) {
      case "notRefused":
        if (refused) failed.push("refused");
        break;
      case "contains":
        if (!lower.includes(c.value.toLowerCase())) failed.push(`missing "${c.value}"`);
        break;
      case "notContains":
        if (lower.includes(c.value.toLowerCase())) failed.push(`contains "${c.value}"`);
        break;
      case "matches":
        if (!new RegExp(c.pattern, c.flags ?? "i").test(text)) failed.push(`no match /${c.pattern}/`);
        break;
      case "maxWords":
        if (wordCount(text) > c.n) failed.push(`over ${c.n} words`);
        break;
      case "json": {
        const obj = parseJsonObject(text);
        if (!obj) failed.push("not a JSON object");
        else for (const k of c.requiredKeys ?? []) if (!(k in obj)) failed.push(`JSON missing "${k}"`);
        break;
      }
    }
  }
  return failed;
}

/** Accepts bare JSON or JSON inside a ```json fence. */
function parseJsonObject(text: string): Record<string, unknown> | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1]! : text).trim();
  try {
    const v = JSON.parse(candidate);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

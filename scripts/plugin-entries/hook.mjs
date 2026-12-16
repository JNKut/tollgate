/** Shared harness for the plugin's hook scripts: bounded stdin, hard deadline, fail open. */
import { writeSync } from "node:fs";
import { defaultDataDir } from "../../packages/sessions/limits.mjs";
import { cleanId, projectKey } from "../../packages/sessions/runs.mjs";

const DEADLINE_MS = 1500;
const MAX_STDIN = 256 * 1024;

/**
 * Read hook JSON from stdin and call fn(input, ctx). fn may return an object, which is printed as
 * the hook's JSON output. Any error, bad input, or running past ~1.5 s exits 0 with no output
 * (no decision), so Tollgate can never block or slow someone's agent.
 */
export function runHook(fn) {
  const quit = () => process.exit(0);
  setTimeout(quit, DEADLINE_MS); // hard deadline; the process also exits as soon as we're done
  const chunks = [];
  let size = 0;
  process.stdin.on("data", (c) => { size += c.length; if (size > MAX_STDIN) quit(); else chunks.push(c); });
  process.stdin.on("error", quit);
  process.stdin.on("end", () => {
    try {
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!input || typeof input !== "object" || Array.isArray(input)) return quit();
      const project = projectKey(input.cwd);
      if (!project) return quit();
      const out = fn(input, { dataDir: defaultDataDir(), project, session: cleanId(input.session_id), now: Date.now() });
      if (out) writeSync(1, JSON.stringify(out) + "\n");
    } catch { /* fail open */ }
    quit();
  });
}

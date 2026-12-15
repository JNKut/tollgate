/**
 *   npm run bundle    → dist/tollgate.mjs, one file to send to someone (needs only Node 20+)
 *
 * Embeds the popup page and the built-in canary suites. Never includes anything from
 * data/ or .env: the bundle is built from source files only, and checked afterwards.
 */
import { build } from "esbuild";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const suitesDir = join(root, "packages/canary/suites");
const suites = readdirSync(suitesDir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(suitesDir, f), "utf8")));
const out = join(root, "dist/tollgate.mjs");

await build({
  entryPoints: [join(root, "scripts/share-entry.mjs")],
  outfile: out,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  minify: true,
  legalComments: "none",
  banner: {
    // some bundled CommonJS dependencies call require()
    js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  define: {
    __TOLLGATE_BUNDLE__: "true",
    __TOLLGATE_VERSION__: JSON.stringify(new Date().toISOString()),
    __TOLLGATE_PAGE__: JSON.stringify(readFileSync(join(root, "packages/sessions/popup.html"), "utf8")),
    __TOLLGATE_SUITES__: JSON.stringify(suites),
  },
  logLevel: "warning",
});

// guard: no secrets or personal paths in a file meant to be sent to other people
const text = readFileSync(out, "utf8");
const leaks = [/sk-ant-[A-Za-z0-9_-]{10,}/, /\/Users\/[^/"'\s]+\//, /\/home\/[^/"'\s]+\//].filter((re) => re.test(text));
if (leaks.length) {
  console.error(`Refusing: ${out} contains something that looks personal (${leaks.join(", ")}). Not safe to send.`);
  process.exit(1);
}
console.log(`Built ${out} (${(statSync(out).size / 1024).toFixed(0)} KB). Send this one file.`);

/**
 *   npm run plugin   → plugin/scripts/*.mjs, one self-contained file per hook and for /tollgate-run
 *
 * An installed plugin is copied on its own (no repo, no node_modules), so each entry is bundled
 * with everything it imports. Node 20+ only; no network.
 */
import { build } from "esbuild";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const entries = readdirSync(join(root, "scripts/plugin-entries")).filter((f) => f.endsWith(".mjs") && f !== "hook.mjs");
for (const f of entries) {
  await build({
    entryPoints: [join(root, "scripts/plugin-entries", f)],
    outfile: join(root, "plugin/scripts", f),
    bundle: true, platform: "node", format: "esm", target: "node20", minify: true, legalComments: "none", logLevel: "warning",
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
}
const leaks = entries.filter((f) => /\/Users\/[^/"'\s]+\/|sk-ant-/.test(readFileSync(join(root, "plugin/scripts", f), "utf8")));
if (leaks.length) { console.error(`Refusing: ${leaks.join(", ")} contains something personal.`); process.exit(1); }
console.log(`Built ${entries.length} plugin scripts in plugin/scripts/`);

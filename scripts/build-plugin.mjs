/**
 *   npm run plugin   → plugin/scripts/*.mjs, one self-contained file per hook and command, and
 *                      plugin/dashboard/tollgate.mjs, the single-file Tollgate (`npm run bundle`) that
 *                      /tollgate-dashboard runs. Nothing runs it unless that command is used.
 *
 * An installed plugin is copied on its own (no repo, no node_modules), so each entry is bundled
 * with everything it imports. Node 20+ only; no network.
 */
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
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
// the optional dashboard: same build as tollgate-download (bundle.mjs refuses one with personal paths or keys)
if (spawnSync(process.execPath, [join(root, "scripts/bundle.mjs")], { stdio: "inherit" }).status !== 0) process.exit(1);
mkdirSync(join(root, "plugin/dashboard"), { recursive: true });
copyFileSync(join(root, "dist/tollgate.mjs"), join(root, "plugin/dashboard/tollgate.mjs"));
console.log(`Built ${entries.length} plugin scripts in plugin/scripts/ and the dashboard in plugin/dashboard/`);

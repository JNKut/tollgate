/**
 *   npm run mac-app   → dist/Tollgate.app and dist/Tollgate-mac.zip (macOS only; run `npm run bundle` first)
 *
 * A double-clickable app for people who don't use Terminal. It is a launcher script plus
 * the single-file build; see Tollgate.sh. The app is unsigned, so the first open needs
 * System Settings → Privacy & Security → Open Anyway (the README walks through it).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("../..", import.meta.url).pathname;
const here = new URL(".", import.meta.url).pathname;
const bundle = join(root, "dist", "tollgate.mjs");
if (process.platform !== "darwin") { console.error("The Mac app can only be built on macOS."); process.exit(1); }
if (!existsSync(bundle)) { console.error("Run `npm run bundle` first."); process.exit(1); }

const app = join(root, "dist", "Tollgate.app");
const zip = join(root, "dist", "Tollgate-mac.zip");
rmSync(app, { recursive: true, force: true });
rmSync(zip, { force: true });
mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
mkdirSync(join(app, "Contents", "Resources"), { recursive: true });

const version = JSON.parse(execFileSync("node", ["-p", "JSON.stringify(require('./package.json').version ?? '0.0.0')"], { cwd: root, encoding: "utf8" }));
writeFileSync(join(app, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Tollgate</string>
  <key>CFBundleDisplayName</key><string>Tollgate</string>
  <key>CFBundleIdentifier</key><string>com.tollgate.app</string>
  <key>CFBundleExecutable</key><string>Tollgate</string>
  <key>CFBundleIconFile</key><string>Tollgate</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
`);
copyFileSync(join(here, "Tollgate.sh"), join(app, "Contents", "MacOS", "Tollgate"));
chmodSync(join(app, "Contents", "MacOS", "Tollgate"), 0o755);
copyFileSync(bundle, join(app, "Contents", "Resources", "tollgate.mjs"));

// icon: render the SVG with Quick Look, then build an .icns (skipped quietly if a tool is missing)
try {
  const tmp = mkdtempSync(join(tmpdir(), "tollgate-icon-"));
  execFileSync("qlmanage", ["-t", "-s", "1024", "-o", tmp, join(here, "icon.svg")], { stdio: "ignore" });
  const png = join(tmp, "icon.svg.png");
  const set = join(tmp, "Tollgate.iconset");
  mkdirSync(set);
  for (const s of [16, 32, 128, 256, 512]) {
    execFileSync("sips", ["-z", String(s), String(s), png, "--out", join(set, `icon_${s}x${s}.png`)], { stdio: "ignore" });
    execFileSync("sips", ["-z", String(s * 2), String(s * 2), png, "--out", join(set, `icon_${s}x${s}@2x.png`)], { stdio: "ignore" });
  }
  execFileSync("iconutil", ["-c", "icns", set, "-o", join(app, "Contents", "Resources", "Tollgate.icns")]);
  rmSync(tmp, { recursive: true, force: true });
} catch {
  console.warn("No icon (qlmanage, sips or iconutil failed); the app uses the default icon.");
}

// ad-hoc signature: not a Developer ID, but keeps the bundle consistent so macOS can show "Open Anyway"
try { execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "ignore" }); } catch { /* optional */ }
execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip]);
console.log(`Built ${app}\nand ${zip} (attach this to the release).`);

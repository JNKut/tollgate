import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diagnostics, feedbackUrl } from "../feedback.mjs";

describe("feedback link", () => {
  it("fills in yes/no facts and versions, never paths, names or the status line command", () => {
    const root = mkdtempSync(join(tmpdir(), "tollgate-fb-secret-project-"));
    const claudeDir = join(root, "claude"), appDir = join(root, "app"), dataDir = join(root, "data");
    mkdirSync(join(claudeDir, "projects", "-Users-someone-secret-project"), { recursive: true });
    mkdirSync(join(appDir, "local-agent-mode-sessions"), { recursive: true });
    writeFileSync(join(claudeDir, "settings.json"), JSON.stringify({ statusLine: { type: "command", command: `node ${root}/tollgate.mjs statusline` } }));

    const facts = Object.fromEntries(diagnostics({ version: "v-test", claudeDir, appDir, dataDir }));
    expect(facts["Tollgate build"]).toBe("v-test");
    expect(facts["Claude Code logs found"]).toBe("yes");
    expect(facts["Desktop app sessions found"]).toBe("no");
    expect(facts["Status line"]).toBe("Tollgate's");
    expect(facts["Plan limits"]).toBe("none");

    const url = feedbackUrl(Object.entries(facts));
    expect(url.startsWith("https://github.com/JNKut/tollgate-download/issues/new?")).toBe(true);
    const text = decodeURIComponent(url.replace(/\+/g, " "));
    expect(text).toContain("Status line: Tollgate's");
    expect(text).not.toContain(root);
    expect(text).not.toMatch(/secret|someone|\/Users\//);
  });

  it("tells another status line apart from Tollgate's, and a missing one", () => {
    const claudeDir = mkdtempSync(join(tmpdir(), "tollgate-fb-"));
    expect(Object.fromEntries(diagnostics({ claudeDir, appDir: claudeDir, dataDir: claudeDir }))["Status line"]).toBe("off");
    writeFileSync(join(claudeDir, "settings.json"), JSON.stringify({ statusLine: { command: "~/bin/my-line.sh" } }));
    expect(Object.fromEntries(diagnostics({ claudeDir, appDir: claudeDir, dataDir: claudeDir }))["Status line"]).toBe("another one");
  });
});

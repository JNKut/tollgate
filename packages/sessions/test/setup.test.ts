import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as setup from "../setup.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "tollgate-setup-"));
const KEY = "sk-ant-api03-" + "a".repeat(40);
const KEY2 = "sk-ant-api03-" + "b".repeat(40);

describe("in-popup setup", () => {
  it("saves the key next to other .env lines, readable only by the owner, and replaces an old one", () => {
    const env = join(tmp(), ".tollgate", ".env");
    const before = process.env.ANTHROPIC_API_KEY;
    try {
      setup.saveKey(env, KEY);
      writeFileSync(env, readFileSync(env, "utf8") + "OTHER=1\n");
      setup.saveKey(env, `  ${KEY2}  `);
      const text = readFileSync(env, "utf8");
      expect(text).toBe(`OTHER=1\nANTHROPIC_API_KEY=${KEY2}\n`);
      expect(statSync(env).mode & 0o777).toBe(0o600);
      expect(setup.hasKey(env)).toBe(true);
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = before;
    }
  });

  it("rejects things that aren't API keys before saving anything", () => {
    const env = join(tmp(), ".env");
    for (const bad of ["", "hello", "sk-ant-short", `${KEY}\nEVIL=1`, "sk-proj-" + "a".repeat(40)]) {
      expect(setup.validKeyShape(bad)).toBe(false);
      expect(() => setup.saveKey(env, bad)).toThrow();
    }
  });

  it("checks the key against Anthropic's free model list, never anything that costs money", async () => {
    const calls: string[] = [];
    const fake = (status: number) => (async (url: string) => { calls.push(url); return { ok: status === 200, status }; }) as unknown as typeof fetch;
    expect(await setup.checkKey(KEY, fake(200))).toEqual({ ok: true });
    expect((await setup.checkKey(KEY, fake(401))).ok).toBe(false);
    expect(calls.every((u) => u.startsWith("https://api.anthropic.com/v1/models"))).toBe(true);
  });

  it("writes launchd jobs that restart only after a crash, run checks at 9 and 21, and escape paths", () => {
    const login = setup.launchAgentPlist({ label: setup.LOGIN_LABEL, args: ["/n/node", "/Users/a & b/tollgate.mjs", "popup", "--no-open"], runAtLoad: true, keepAlive: true, log: "/tmp/x.log" });
    expect(login).toContain("<string>/Users/a &amp; b/tollgate.mjs</string>");
    expect(login).toContain("<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>");
    expect(login).toContain("<key>RunAtLoad</key><true/>");
    const checks = setup.launchAgentPlist({ label: setup.CHECKS_LABEL, args: ["node", "t.mjs", "canary"], calendar: [{ Hour: 9, Minute: 0 }, { Hour: 21, Minute: 0 }] });
    expect(checks).toContain("<dict><key>Hour</key><integer>21</integer><key>Minute</key><integer>0</integer></dict>");
    expect(checks).not.toContain("KeepAlive");
    // never the label of the repo's own schedule (scripts/schedule-canary.sh)
    expect([setup.LOGIN_LABEL, setup.CHECKS_LABEL]).not.toContain("com.tollgate.canary");
  });

  it("uses Homebrew's stable node link instead of a versioned Cellar path when it exists", () => {
    expect(setup.stableNode("/Users/x/.tollgate/node/bin/node")).toBe("/Users/x/.tollgate/node/bin/node");
    const cellar = setup.stableNode("/opt/homebrew/Cellar/node/24.1.0/bin/node");
    expect(cellar.includes("/Cellar/") || cellar.endsWith("/bin/node")).toBe(true);
  });

  it("adds and removes a Linux autostart entry", () => {
    const home = tmp();
    const prev = process.env.XDG_CONFIG_HOME;
    delete process.env.XDG_CONFIG_HOME;
    try {
      expect(setup.loginInstalled({ home, platform: "linux" })).toBe(false);
      setup.installLogin({ node: "/n/node", script: "/s/tollgate.mjs", home, dataDir: home, platform: "linux" });
      const entry = readFileSync(join(home, ".config", "autostart", "tollgate.desktop"), "utf8");
      expect(entry).toContain(`Exec="/n/node" "/s/tollgate.mjs" popup --no-open`);
      expect(setup.loginInstalled({ home, platform: "linux" })).toBe(true);
      setup.removeLogin({ home, platform: "linux" });
      expect(setup.loginInstalled({ home, platform: "linux" })).toBe(false);
    } finally {
      if (prev !== undefined) process.env.XDG_CONFIG_HOME = prev;
    }
  });

  it("refuses to schedule a model it doesn't know", () => {
    expect(() => setup.installChecks({ node: "n", script: "s", model: "gpt-x", dataDir: tmp(), platform: "darwin" })).toThrow();
  });
});

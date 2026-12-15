import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { callCost, priceFor } from "../src/core.mjs";
import { gate, readJson, safeEqual, startPopup, tokenFile } from "../popup.mjs";
import { writeSettings } from "../setup.mjs";

const TOKEN = "a".repeat(64);
const base = { method: "POST", host: "127.0.0.1:7500", origin: "http://127.0.0.1:7500", token: TOKEN, contentType: "application/json", custom: "1" };
const ctx = { port: 7500, tokenValue: TOKEN };

describe("request gate", () => {
  it("allows a POST with token, own Origin, header and JSON", () => expect(gate(base, ctx)).toBeNull());
  it("rejects a POST without or with a wrong token", () => {
    expect(gate({ ...base, token: undefined }, ctx)).toBe(403);
    expect(gate({ ...base, token: "b".repeat(64) }, ctx)).toBe(403);
  });
  it("rejects cross-origin, missing and null Origin", () => {
    for (const origin of ["https://evil.com", undefined, "null", "http://127.0.0.1:7501", "https://127.0.0.1:7500"]) expect(gate({ ...base, origin }, ctx)).toBe(403);
  });
  it("rejects a forged Host even with the token", () => {
    expect(gate({ ...base, host: "evil.com:7500", origin: "http://evil.com:7500" }, ctx)).toBe(403);
    expect(gate({ ...base, method: "GET", host: "evil.com" }, ctx)).toBe(403);
  });
  it("rejects a form-style content type and a missing x-tollgate header", () => {
    expect(gate({ ...base, contentType: "text/plain" }, ctx)).toBe(403);
    expect(gate({ ...base, custom: undefined }, ctx)).toBe(403);
  });
  it("compares in constant time over equal-length buffers and handles odd input", () => {
    expect(safeEqual(TOKEN, TOKEN)).toBe(true);
    expect(safeEqual(TOKEN, TOKEN.slice(1))).toBe(false);
    expect(safeEqual(undefined, TOKEN)).toBe(false);
  });
});

describe("readJson", () => {
  const feed = (chunks: string[]) => { const s = new PassThrough(); queueMicrotask(() => { for (const c of chunks) s.write(c); s.end(); }); return s; };
  it("parses an object and an empty body", async () => {
    expect(await readJson(feed(['{"a":1}']))).toEqual({ a: 1 });
    expect(await readJson(feed([]))).toEqual({});
  });
  it("answers 413 for an oversize body, counted in bytes", async () => {
    await expect(readJson(feed(["x".repeat(5000)]))).rejects.toMatchObject({ status: 413, message: "Request too large." });
    // 2000 two-byte characters is 4000 chars but 4000 bytes; 2100 is over 4096 bytes
    await expect(readJson(feed(["é".repeat(2100)]))).rejects.toMatchObject({ status: 413 });
  });
  it("rejects non-objects and bad JSON with fixed messages", async () => {
    for (const body of ["null", "[1]", "5", '"s"']) await expect(readJson(feed([body]))).rejects.toMatchObject({ status: 400, message: "Expected a JSON object." });
    await expect(readJson(feed(["{bad"]))).rejects.toMatchObject({ status: 400, message: "Invalid JSON." });
  });
});

describe("price lookup", () => {
  it("does not treat inherited properties as models", () => {
    for (const m of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(priceFor(m)).toBeNull();
      expect(callCost({ model: m, context: 0, input: 1, read: 1, w5m: 1, w1h: 0, output: 1 } as any).priced).toBe(false);
    }
    expect(priceFor("claude-haiku-4-5")).not.toBeNull();
  });
});

describe("settings writes", () => {
  it("keeps the first backup, 0600, and replaces atomically with the original mode", () => {
    const dir = mkdtempSync(join(tmpdir(), "tg-settings-"));
    const path = join(dir, "settings.json");
    writeFileSync(path, '{"first":true}\n', { mode: 0o640 });
    writeSettings(path, { second: true });
    writeSettings(path, { third: true });
    expect(readFileSync(`${path}.tollgate-backup`, "utf8")).toBe('{"first":true}\n'); // not overwritten by the second write
    expect(statSync(`${path}.tollgate-backup`).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ third: true });
    expect(statSync(path).mode & 0o777).toBe(0o640);
  });
});

describe("running server", () => {
  it("serves the token only inside the page, requires it for state and POSTs, and sets CSP", async () => {
    const port = 7480 + Math.floor(Math.random() * 15);
    const home = mkdtempSync(join(tmpdir(), "tg-home-"));
    mkdirSync(join(home, "claude"), { recursive: true });
    process.env.CLAUDE_CONFIG_DIR = join(home, "claude");
    startPopup(["--port", String(port), "--no-open", "--data", join(home, "runs.jsonl")], { setup: { node: process.execPath, script: "x.mjs", envFile: join(home, ".env"), dataDir: join(home, "data") } });
    const B = `http://127.0.0.1:${port}`;
    let page = "";
    for (let i = 0; i < 40 && !page; i++) { page = await fetch(B + "/").then((r) => r.text()).catch(() => ""); if (!page) await new Promise((r) => setTimeout(r, 100)); }
    const token = /name="tollgate-token" content="([0-9a-f]{64})"/.exec(page)?.[1];
    expect(token).toBeTruthy();
    expect(page).not.toContain("__TOLLGATE_TOKEN__");
    expect((await fetch(B + "/api/state")).status).toBe(403);
    expect((await fetch(B + "/api/state", { headers: { "x-tollgate-token": token! } })).status).toBe(200);
    const post = (headers: Record<string, string>, body = "{}") => fetch(B + "/api/guard", { method: "POST", headers: { "content-type": "application/json", "x-tollgate": "1", ...headers }, body });
    expect((await post({ origin: B })).status).toBe(403); // no token
    expect((await post({ "x-tollgate-token": token! })).status).toBe(403); // no Origin
    expect((await post({ "x-tollgate-token": token!, origin: "https://evil.com" })).status).toBe(403);
    expect((await post({ "x-tollgate-token": token!, origin: B }, '{"enable":false}')).status).toBe(200);
    expect((await post({ "x-tollgate-token": token!, origin: B }, "[1]")).status).toBe(400);
    expect((await post({ "x-tollgate-token": token!, origin: B }, JSON.stringify({ pad: "x".repeat(6000) }))).status).toBe(413);
    const res = await fetch(B + "/");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await fetch(B + "/api/ping").then((r) => r.text())).toBe("tollgate-popup");
    expect(readFileSync(join(home, "data", tokenFile(port)), "utf8")).toBe(token);
    expect(statSync(join(home, "data", tokenFile(port))).mode & 0o777).toBe(0o600);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertAllowedUrl, loadConfig } from "../src/protocol.mjs";
import { ensureAuthToken, verifyTokenConstantTime } from "../src/token.mjs";

describe("URL & domain security policy", () => {
  const blocked = ["bcp.com.pe", "interbank.pe", "accounts.google.com"];

  it("allows standard https URLs like WhatsApp Web and LinkedIn", () => {
    assert.equal(assertAllowedUrl("https://web.whatsapp.com/", blocked).hostname, "web.whatsapp.com");
    assert.equal(assertAllowedUrl("https://www.linkedin.com/feed/", blocked).hostname, "www.linkedin.com");
  });

  it("blocks internal browser schemes and file URLs", () => {
    assert.throws(() => assertAllowedUrl("chrome://extensions", blocked), /Blocked scheme/i);
    assert.throws(() => assertAllowedUrl("chrome-extension://abcd/popup.html", blocked), /Blocked scheme/i);
    assert.throws(() => assertAllowedUrl("file:///etc/passwd", blocked), /Blocked scheme/i);
  });

  it("blocks exact domains and subdomains in blocklist", () => {
    assert.throws(() => assertAllowedUrl("https://bcp.com.pe/login", blocked), /Blocked domain/i);
    assert.throws(() => assertAllowedUrl("https://banca.bcp.com.pe/", blocked), /Blocked domain/i);
    assert.throws(() => assertAllowedUrl("https://accounts.google.com/signin", blocked), /Blocked domain/i);
  });

  it("loads defaults cleanly from environment", () => {
    const cfg = loadConfig({});
    assert.equal(cfg.host, "127.0.0.1");
    assert.equal(cfg.port, 19222);
    assert.equal(cfg.groupTitle, "DEBChrome");
  });
});

describe("Local pairing token", () => {
  it("creates a 64-char hex token with 0600 permissions and reuses it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "debchrome-tok-"));
    const tokenPath = path.join(dir, ".debchrome-token");

    const first = ensureAuthToken(tokenPath);
    const second = ensureAuthToken(tokenPath);
    const mode = fs.statSync(tokenPath).mode & 0o777;

    assert.match(first, /^[0-9a-f]{64}$/);
    assert.equal(second, first);
    assert.equal(mode, 0o600);
    assert.equal(verifyTokenConstantTime(first, first), true);
    assert.equal(verifyTokenConstantTime(first, "wrong"), false);
  });
});

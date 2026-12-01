import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { injectGenericMcpConfig, syncDetectedAgents } from "../../scripts/sync-agents.mjs";

describe("Universal & extensible MCP config injection", () => {
  it("injects debchrome into any arbitrary agent mcpServers JSON file via injectGenericMcpConfig", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "debchrome-any-"));
    const customAgentConfig = path.join(dir, "future-agent-mcp.json");
    fs.writeFileSync(
      customAgentConfig,
      JSON.stringify({ mcpServers: { existingTool: { command: "echo" } } }, null, 2)
    );

    injectGenericMcpConfig(customAgentConfig, { url: "http://127.0.0.1:19222/mcp" });

    const parsed = JSON.parse(fs.readFileSync(customAgentConfig, "utf8"));
    assert.equal(parsed.mcpServers.existingTool.command, "echo");
    assert.equal(parsed.mcpServers.debchrome.url, "http://127.0.0.1:19222/mcp");
  });

  it("auto-discovers existing agent directories on any machine without creating clutter for uninstalled apps", () => {
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "debchrome-home-"));
    fs.mkdirSync(path.join(fakeHome, ".gemini", "config"), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, ".claude.json"), '{"mcpServers":{"other":{"url":"http://x"}}}');
    fs.mkdirSync(path.join(fakeHome, ".cursor"), { recursive: true });

    const results = syncDetectedAgents({
      homeDir: fakeHome,
      mcpUrl: "http://127.0.0.1:19222/mcp",
    });

    const agents = results.map((r) => r.agent);
    assert.ok(agents.includes("antigravity"));
    assert.ok(agents.includes("claude-code"));
    assert.ok(agents.includes("cursor"));
    assert.ok(!agents.includes("windsurf"), "Should not create config for uninstalled Windsurf");

    const claudeCfg = JSON.parse(fs.readFileSync(path.join(fakeHome, ".claude.json"), "utf8"));
    assert.equal(claudeCfg.mcpServers.other.url, "http://x");
    assert.equal(claudeCfg.mcpServers.debchrome.url, "http://127.0.0.1:19222/mcp");
  });
});

#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, "utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.debchrome.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, filePath);
}

export function injectGenericMcpConfig(targetPath, entry) {
  const data = readJsonSafe(targetPath);
  data.mcpServers = data.mcpServers || {};
  data.mcpServers.debchrome = entry;
  writeJsonAtomic(targetPath, data);
}

export function syncDetectedAgents({
  homeDir = os.homedir(),
  mcpUrl = process.env.DEBCHROME_MCP_URL || "http://127.0.0.1:19222/mcp",
} = {}) {
  const results = [];

  // 1. Antigravity (agy) — detected via ~/.gemini
  if (fs.existsSync(path.join(homeDir, ".gemini"))) {
    const agyPath = path.join(homeDir, ".gemini", "config", "mcp_config.json");
    injectGenericMcpConfig(agyPath, { url: mcpUrl });
    results.push({ agent: "antigravity", path: agyPath, status: "updated" });
  }

  // 2. Claude Code — detected via ~/.claude.json or ~/.claude
  if (
    fs.existsSync(path.join(homeDir, ".claude.json")) ||
    fs.existsSync(path.join(homeDir, ".claude"))
  ) {
    const claudePath = path.join(homeDir, ".claude.json");
    injectGenericMcpConfig(claudePath, { type: "http", url: mcpUrl });
    results.push({ agent: "claude-code", path: claudePath, status: "updated" });
  }

  // 3. OpenCode — detected via ~/.opencode or ~/.config/opencode
  if (
    fs.existsSync(path.join(homeDir, ".opencode")) ||
    fs.existsSync(path.join(homeDir, ".config", "opencode"))
  ) {
    const opencodePath = path.join(homeDir, ".config", "opencode", "opencode.json");
    const opencodeData = readJsonSafe(opencodePath);
    if (!opencodeData.$schema) opencodeData.$schema = "https://opencode.ai/config.json";
    opencodeData.mcp = opencodeData.mcp || {};
    opencodeData.mcp.debchrome = { type: "remote", url: mcpUrl, enabled: true };
    writeJsonAtomic(opencodePath, opencodeData);
    results.push({ agent: "opencode", path: opencodePath, status: "updated" });
  }

  // 4. Cursor — detected via ~/.cursor
  if (fs.existsSync(path.join(homeDir, ".cursor"))) {
    const cursorPath = path.join(homeDir, ".cursor", "mcp.json");
    injectGenericMcpConfig(cursorPath, { url: mcpUrl });
    results.push({ agent: "cursor", path: cursorPath, status: "updated" });
  }

  // 5. Windsurf — detected via ~/.codeium/windsurf
  if (fs.existsSync(path.join(homeDir, ".codeium", "windsurf"))) {
    const wsPath = path.join(homeDir, ".codeium", "windsurf", "mcp_config.json");
    injectGenericMcpConfig(wsPath, { serverUrl: mcpUrl });
    results.push({ agent: "windsurf", path: wsPath, status: "updated" });
  }

  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const targetIdx = args.indexOf("--target");
  const useSse = args.includes("--sse");
  const useStdio = args.includes("--stdio");
  const basePort = process.env.DEBCHROME_PORT || "19222";
  const mcpUrl =
    process.env.DEBCHROME_MCP_URL ||
    `http://127.0.0.1:${basePort}/${useSse ? "sse" : "mcp"}`;

  if (targetIdx !== -1 && args[targetIdx + 1]) {
    const targetFile = path.resolve(args[targetIdx + 1]);
    const entry = useStdio
      ? { command: "debchrome", args: ["mcp"] }
      : { url: mcpUrl };
    injectGenericMcpConfig(targetFile, entry);
    console.log(`✓ Injected debchrome MCP into: ${targetFile}`);
  } else {
    const list = syncDetectedAgents({ mcpUrl });
    if (list.length === 0) {
      console.log(
        "No pre-known agent config folders found. Use `--target /path/to/mcp.json` or copy the universal endpoint from `configs/universal-mcp.json`."
      );
    } else {
      for (const r of list) {
        console.log(`✓ ${r.agent}: ${r.path}`);
      }
    }
  }
}

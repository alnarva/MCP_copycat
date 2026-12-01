import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ExtensionBridge } from "../src/bridge.mjs";
import { loadConfig } from "../src/protocol.mjs";
import { createHubHttpServer } from "../src/server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STDIO_PROXY_PATH = path.resolve(__dirname, "..", "src", "stdio-proxy.mjs");

describe("Universal Triple-Transport MCP Server (/mcp + /sse + stdio)", () => {
  let cleanup = null;

  afterEach(async () => {
    if (cleanup) await cleanup();
    cleanup = null;
  });

  it("connects HTTP, SSE, and Stdio agents simultaneously with isolated tabs and live /agents tracking", async () => {
    const token = "tok-12345678901234567890123456789012";
    const cfg = loadConfig({});
    const bridge = new ExtensionBridge(token, cfg);
    const { httpServer, closeAll } = createHubHttpServer(bridge, cfg);

    await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
    const { port } = httpServer.address();
    cleanup = closeAll;

    // Connect simulated Chrome Extension
    let nextTab = 100;
    const extWs = new WebSocket(`ws://127.0.0.1:${port}/ext?token=${token}`);
    await new Promise((r) => extWs.addEventListener("open", () => r(), { once: true }));
    extWs.addEventListener("message", (ev) => {
      const req = JSON.parse(String(ev.data));
      if (req.method === "tabs.open") {
        nextTab += 1;
        extWs.send(
          JSON.stringify({
            id: req.id,
            ok: true,
            result: { tabId: nextTab, url: req.params.url, title: "Test Page" },
          })
        );
      } else if (req.method === "page.snapshot") {
        extWs.send(
          JSON.stringify({
            id: req.id,
            ok: true,
            result: {
              url: "https://web.whatsapp.com/",
              title: "WhatsApp",
              nodes: [{ role: "textbox", name: "Escribe un mensaje", backendDOMNodeId: 777 }],
            },
          })
        );
      }
    });

    // --- 1. Streamable HTTP Agent ---
    const initHttp = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "http-agent-agy", version: "1.2.0" },
        },
      }),
    });
    const httpSessionId = initHttp.headers.get("mcp-session-id");
    assert.ok(httpSessionId, "Streamable HTTP returned mcp-session-id");
    const initHttpBody = await initHttp.json();
    assert.equal(initHttpBody.result.serverInfo.name, "debchrome");

    // --- 2. SSE Agent ---
    const sseController = new AbortController();
    const sseRes = await fetch(`http://127.0.0.1:${port}/sse`, { signal: sseController.signal });
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = "";
    let postEndpoint = null;
    const sseMessages = [];

    const pumpSse = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = sseBuf.indexOf("\n\n")) !== -1) {
            const block = sseBuf.slice(0, idx);
            sseBuf = sseBuf.slice(idx + 2);
            const lines = block.split("\n");
            const evLine = lines.find((l) => l.startsWith("event:"));
            const dataLine = lines.find((l) => l.startsWith("data:"));
            if (!evLine || !dataLine) continue;
            const evName = evLine.slice(6).trim();
            const dataVal = dataLine.slice(5).trim();
            if (evName === "endpoint") postEndpoint = dataVal;
            if (evName === "message") sseMessages.push(JSON.parse(dataVal));
          }
        }
      } catch {}
    })();

    while (!postEndpoint) await new Promise((r) => setTimeout(r, 10));

    await fetch(`http://127.0.0.1:${port}${postEndpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "sse-agent-hermes", version: "0.9.0" },
        },
      }),
    });
    while (sseMessages.length < 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(sseMessages[0].result.serverInfo.name, "debchrome");

    // --- 3. Stdio Agent (via stdio-proxy.mjs) ---
    const child = spawn(process.execPath, [STDIO_PROXY_PATH], {
      env: { ...process.env, DEBCHROME_MCP_URL: `http://127.0.0.1:${port}/mcp` },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdioReplies = [];
    child.stdout.on("data", (chunk) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) {
        stdioReplies.push(JSON.parse(line));
      }
    });
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "stdio-agent-codex", version: "3.0.0" },
        },
      }) + "\n"
    );
    while (stdioReplies.length < 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(stdioReplies[0].result.serverInfo.name, "debchrome");

    // Open distinct tabs from HTTP agent and Stdio agent to verify isolation
    const openHttp = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Mcp-Session-Id": httpSessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "tab_open", arguments: { url: "https://web.whatsapp.com/" } },
      }),
    }).then((r) => r.json());
    assert.match(openHttp.result.content[0].text, /"tabId": 101/);

    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "tab_open", arguments: { url: "https://www.linkedin.com/feed/" } },
      }) + "\n"
    );
    while (stdioReplies.length < 2) await new Promise((r) => setTimeout(r, 10));
    assert.match(stdioReplies[1].result.content[0].text, /"tabId": 102/);

    // Check GET /agents tracks all 3 agents with their isolated assignedTabId
    const agentsData = await fetch(`http://127.0.0.1:${port}/agents`).then((r) => r.json());
    const byName = Object.fromEntries(agentsData.agents.map((a) => [a.clientName, a]));
    assert.equal(byName["http-agent-agy"].assignedTabId, 101);
    assert.equal(byName["stdio-agent-codex"].assignedTabId, 102);
    assert.equal(byName["sse-agent-hermes"].transport, "sse");

    child.kill();
    sseController.abort();
    await pumpSse;
    extWs.close();
  });
});

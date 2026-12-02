import crypto from "node:crypto";
import http from "node:http";
import { createSessionToolExecutor, TOOL_DEFINITIONS } from "./tools.mjs";

const SUPPORTED_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : null);
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

async function handleJsonRpcMessage(msg, sessionState) {
  if (!msg || typeof msg !== "object") {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
  }

  // Notifications have no `id`
  if (msg.id === undefined) {
    return null;
  }

  switch (msg.method) {
    case "initialize": {
      const requested = msg.params?.protocolVersion || "2025-03-26";
      const protocolVersion = SUPPORTED_VERSIONS.has(requested) ? requested : "2025-03-26";
      const clientInfo = msg.params?.clientInfo;
      if (clientInfo?.name) {
        sessionState.info.clientName = String(clientInfo.name);
        sessionState.info.clientVersion = String(clientInfo.version || "0.0.0");
      }
      return {
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "debchrome", version: "0.2.0" },
          instructions:
            "Copycat drives the user's real browser. Work in background tabs (tab_open active:false) and use refs, never CSS selectors. Save tokens: locate with page_find or page_snapshot query, read with page_text (withinRef for one post), chain steps with batch; avoid full snapshots and screenshots. Before drafting or publishing anything (comments, posts, messages), call skills_list and load the relevant skills with skill_read (e.g. publicar-linkedin plus the voice skill for the account). Only write (comment, post, send) when the user asked for it; comment each post while it is on screen and never comment the same post twice.",
        },
      };
    }

    case "ping":
      return { jsonrpc: "2.0", id: msg.id, result: {} };

    case "tools/list":
      return { jsonrpc: "2.0", id: msg.id, result: { tools: TOOL_DEFINITIONS } };

    case "tools/call": {
      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments || {};
      try {
        const result = await sessionState.executeTool(toolName, toolArgs);
        return { jsonrpc: "2.0", id: msg.id, result };
      } catch (err) {
        if (err?.rpcCode) {
          return {
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: err.rpcCode, message: err.message },
          };
        }
        return {
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
            isError: true,
          },
        };
      }
    }

    case "resources/list":
      return { jsonrpc: "2.0", id: msg.id, result: { resources: [] } };

    case "prompts/list":
      return { jsonrpc: "2.0", id: msg.id, result: { prompts: [] } };

    default:
      return {
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      };
  }
}

export function createHubHttpServer(bridge, config) {
  const sessions = new Map();

  function createSession(transport, sseRes = null) {
    const id = crypto.randomUUID();
    const info = {
      sessionId: id,
      clientName: `connecting-${transport}-agent`,
      clientVersion: "0.0.0",
      transport,
      assignedTabId: null,
      connectedAt: new Date().toISOString(),
    };
    const executeTool = createSessionToolExecutor(bridge, config, (tabId) => {
      info.assignedTabId = tabId;
    });
    const state = { id, info, executeTool, sseRes };
    sessions.set(id, state);
    return state;
  }

  function setExtensionCors(req, res) {
    const origin = req.headers.origin || "";
    if (origin.startsWith("chrome-extension://")) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    }
  }

  const httpServer = http.createServer(async (req, res) => {
    try {
      setExtensionCors(req, res);
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);

      if (url.pathname === "/health" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            extensionConnected: bridge.isConnected(),
            browsers: bridge.connectedBrowsers(),
            activeAgentSessions: sessions.size,
            endpoints: {
              streamableHttp: `http://${config.host}:${config.port}/mcp`,
              sse: `http://${config.host}:${config.port}/sse`,
            },
          })
        );
        return;
      }

      if (url.pathname === "/agents" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            agents: Array.from(sessions.values()).map((s) => s.info),
          })
        );
        return;
      }

      // --- Universal Transport #1: Streamable HTTP (/mcp) ---
      if (url.pathname === "/mcp") {
        if (req.method === "GET") {
          res.writeHead(405, { Allow: "POST, DELETE" });
          res.end();
          return;
        }

        const headerSessionId = req.headers["mcp-session-id"];

        if (req.method === "DELETE") {
          if (headerSessionId) sessions.delete(headerSessionId);
          res.writeHead(200);
          res.end();
          return;
        }

        if (req.method === "POST") {
          const body = await readJsonBody(req);
          let state;

          if (headerSessionId) {
            state = sessions.get(headerSessionId);
            if (!state) {
              res.writeHead(404, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "Unknown MCP session" }));
              return;
            }
          } else {
            state = createSession("streamable-http");
          }

          if (Array.isArray(body)) {
            const replies = (
              await Promise.all(body.map((item) => handleJsonRpcMessage(item, state)))
            ).filter(Boolean);
            if (replies.length === 0) {
              res.writeHead(202, { "Mcp-Session-Id": state.id });
              res.end();
              return;
            }
            res.writeHead(200, {
              "Content-Type": "application/json",
              "Mcp-Session-Id": state.id,
            });
            res.end(JSON.stringify(replies));
            return;
          }

          const reply = await handleJsonRpcMessage(body, state);
          if (!reply) {
            res.writeHead(202, { "Mcp-Session-Id": state.id });
            res.end();
            return;
          }
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Mcp-Session-Id": state.id,
          });
          res.end(JSON.stringify(reply));
          return;
        }
      }

      // --- Universal Transport #2: Legacy HTTP + SSE (/sse & POST /messages) ---
      if (url.pathname === "/sse" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        const state = createSession("sse", res);
        res.write(`event: endpoint\ndata: /messages?sessionId=${state.id}\n\n`);

        req.on("close", () => {
          sessions.delete(state.id);
        });
        return;
      }

      if (url.pathname === "/messages" && req.method === "POST") {
        const sessionId = url.searchParams.get("sessionId") || "";
        const state = sessions.get(sessionId);
        if (!state || !state.sseRes) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Unknown SSE sessionId" }));
          return;
        }

        const body = await readJsonBody(req);
        res.writeHead(202);
        res.end("Accepted");

        const items = Array.isArray(body) ? body : [body];
        for (const item of items) {
          const reply = await handleJsonRpcMessage(item, state);
          if (reply && !state.sseRes.writableEnded) {
            state.sseRes.write(`event: message\ndata: ${JSON.stringify(reply)}\n\n`);
          }
        }
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
      }
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  });

  bridge.attachUpgrade(httpServer);

  async function closeAll() {
    for (const s of sessions.values()) {
      if (s.sseRes && !s.sseRes.writableEnded) {
        s.sseRes.end();
      }
    }
    sessions.clear();
    await bridge.close();
    if (httpServer.listening) {
      await new Promise((resolve) => httpServer.close(() => resolve()));
    }
  }

  return { httpServer, closeAll };
}

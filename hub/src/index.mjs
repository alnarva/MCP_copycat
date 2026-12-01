import path from "node:path";
import { fileURLToPath } from "node:url";
import { ExtensionBridge } from "./bridge.mjs";
import { loadConfig } from "./protocol.mjs";
import { createHubHttpServer } from "./server.mjs";
import { ensureAuthToken } from "./token.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const TOKEN_PATH = path.join(PROJECT_ROOT, ".debchrome-token");

const config = loadConfig(process.env);
const authToken = ensureAuthToken(TOKEN_PATH);
const bridge = new ExtensionBridge(authToken, config);
const { httpServer, closeAll } = createHubHttpServer(bridge, config);

httpServer.listen(config.port, config.host, () => {
  console.log(`[DEBChrome MCP] Streamable HTTP : http://${config.host}:${config.port}/mcp`);
  console.log(`[DEBChrome MCP] Legacy SSE      : http://${config.host}:${config.port}/sse`);
  console.log(`[DEBChrome MCP] Connected Agents: http://${config.host}:${config.port}/agents`);
  console.log(`[DEBChrome MCP] Extension WS    : ws://${config.host}:${config.port}/ext`);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    await closeAll();
    process.exit(0);
  });
}

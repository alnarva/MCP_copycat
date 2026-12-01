# MCP_DEBChrome Implementation Plan (Universal Multi-Transport MCP)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir `MCP_DEBChrome` — una extensión de Google Chrome (Manifest V3) con **su propio servidor MCP universal** capaz de conectar **cualquier agente de IA existente o futuro** (vía Streamable HTTP `/mcp`, HTTP+SSE `/sse` o Stdio `debchrome mcp`) al navegador Chrome real del usuario en segundo plano, usando el Árbol de Accesibilidad y eventos CDP nativos (`isTrusted: true`).

**Architecture:** La extensión MV3 (`extension/`) mantiene un puente WebSocket persistente hacia su propio servidor MCP local en Node.js/TypeScript (`hub/` en `127.0.0.1:19222`). El servidor MCP es 100 % agnóstico de agente: expone simultáneamente los tres transportes del estándar MCP (`/mcp`, `/sse` + `/messages`, y `debchrome mcp` sobre `stdio`), identifica automáticamente a cualquier agente entrante por su handshake MCP (`clientInfo`), aísla su pestaña por sesión y muestra los agentes activos más botones de conexión en 1 clic directamente en el Popup de Chrome.

**Tech Stack:** Node.js `>= 22` (`v26.13.1`), TypeScript `5.8+`, `@modelcontextprotocol/sdk` (`McpServer`, `StreamableHTTPServerTransport`, `SSEServerTransport`, `StdioServerTransport`), `ws`, `zod`, `vitest`, Chrome Extension Manifest V3 (`chrome.debugger` CDP `1.3`, `chrome.tabs`, `chrome.tabGroups`, `chrome.offscreen`).

## Global Constraints

- Plataforma: Linux (Omarchy / Arch Linux), Google Chrome `>= 144` o Chromium `>= 144`, Node.js `>= 22`.
- Escucha exclusiva en `127.0.0.1` (puerto por defecto `19222`, configurable por `DEBCHROME_PORT`).
- Soporte obligatorio y simultáneo de los **3 transportes universales MCP**:
  1. Streamable HTTP: `http://127.0.0.1:19222/mcp`
  2. Legacy HTTP+SSE: `http://127.0.0.1:19222/sse` + `POST /messages`
  3. Stdio con auto-arranque del Hub: `/home/alnar/Projects/MCP_DEBChrome/bin/debchrome mcp`
- Cero lógica acoplada a agentes concretos en el servidor MCP: cualquier cliente MCP estándar se registra dinámicamente mediante `mcpServer.server.getClientVersion()`.
- Cero selectores CSS quemados de sitios web; toda interacción usa referencias `ref` (`e1`, `e2`...) respaldadas por `backendDOMNodeId` del Árbol de Accesibilidad.
- Ejecución en segundo plano por defecto (`active: false`) agrupando pestañas en `DEBChrome` (`purple`), bloqueando esquemas internos (`chrome://`, `file://`) y dominios en `DEBCHROME_BLOCKED_DOMAINS`.

---

## Mapa de Archivos del Proyecto

```text
/home/alnar/Projects/MCP_DEBChrome/
├── .env.example                        # Variables de entorno documentadas (ya creado)
├── .gitignore                          # Exclusiones de git (ya creado)
├── configs/
│   ├── universal-mcp.json              # Las 3 plantillas estándar MCP válidas para CUALQUIER agente
│   ├── debchrome-hub.service           # Unidad systemd --user para auto-inicio en sesión
│   └── examples/                       # Ejemplos rápidos (agy, claude, opencode)
├── hub/
│   ├── package.json                    # Dependencias del servidor MCP y scripts de build/test
│   ├── tsconfig.json                   # Configuración TypeScript NodeNext ESM
│   ├── src/
│   │   ├── protocol.ts                 # Configuración, tipos (ConnectedAgentInfo) y guardia de URLs
│   │   ├── token.ts                    # Generación/lectura segura de .debchrome-token (0600)
│   │   ├── bridge.ts                   # Servidor WS /ext + correlación RPC + tabla ref->backendDOMNodeId
│   │   ├── tools.ts                    # Fábrica McpServer con las 13 herramientas y tabId aislado
│   │   ├── server.ts                   # App HTTP unificada (/mcp, /sse, /messages, /agents, /health)
│   │   ├── index.ts                    # Punto de entrada del proceso Hub
│   │   └── stdio-proxy.ts             # Puente Stdio <-> Streamable HTTP invocado por `debchrome mcp`
│   └── test/
│       ├── security-and-token.test.ts  # Tests de bloqueo de URLs/dominios y token seguro
│       ├── bridge.test.ts              # Tests de auth WS, RPC concurrente y mapa de refs por pestaña
│       ├── universal-mcp.test.ts       # Test E2E de múltiples agentes (HTTP + SSE) conectándose al MCP
│       └── sync-agents.test.ts         # Tests de inyección genérica (--target) y autodetección
├── extension/
│   ├── manifest.json                   # Manifest V3 de la extensión Chrome
│   ├── offscreen.html                  # Documento offscreen para latido MV3
│   ├── offscreen.js                    # Ping cada 20s para mantener vivo el Service Worker
│   ├── background.js                   # Cliente WS + chrome.debugger CDP 1.3 + grupo DEBChrome
│   ├── popup.html                      # Centro de Conexión Universal (agentes activos + copiar MCP en 1 clic)
│   └── popup.js                        # Lógica del popup conectada al Hub (/agents) y storage
├── scripts/
│   └── sync-agents.mjs                 # Auto-descubridor opcional + inyector universal `--target <json>`
└── bin/
    └── debchrome                       # CLI: mcp | start | stop | status | agents | token | sync-agents | install-service
```

---

### Task 1: Base del Servidor MCP, Seguridad de Dominios y Token de Emparejamiento

**Files:**
- Create: `hub/package.json`
- Create: `hub/tsconfig.json`
- Create: `hub/src/protocol.ts`
- Create: `hub/src/token.ts`
- Test: `hub/test/security-and-token.test.ts`

**Interfaces:**
- Produces:
  - `loadConfig(env?: NodeJS.ProcessEnv): HubConfig`
  - `assertAllowedUrl(rawUrl: string, blockedDomains: string[]): URL`
  - `ensureAuthToken(tokenFilePath: string): string`
  - `verifyTokenConstantTime(expected: string, candidate: string): boolean`
  - Types: `HubConfig`, `ConnectedAgentInfo`, `ExtensionRequest`, `ExtensionResponse`, `SnapshotNode`, `RefTarget`

- [ ] **Step 1: Crear `hub/package.json` y `hub/tsconfig.json` e instalar dependencias**

Crear `/home/alnar/Projects/MCP_DEBChrome/hub/package.json`:

```json
{
  "name": "@debchrome/hub",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "test": "vitest run",
    "start": "node dist/index.js"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.18.0",
    "ws": "^8.18.1",
    "zod": "^3.24.2"
  },
  "devDependencies": {
    "@types/node": "^22.13.0",
    "@types/ws": "^8.18.0",
    "typescript": "^5.8.2",
    "vitest": "^3.0.8"
  }
}
```

Crear `/home/alnar/Projects/MCP_DEBChrome/hub/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "rootDir": "src",
    "outDir": "dist",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "declaration": true
  },
  "include": ["src/**/*.ts"]
}
```

Instalar dependencias:
```bash
cd /home/alnar/Projects/MCP_DEBChrome/hub && npm install
```

- [ ] **Step 2: Escribir el test fallido en `hub/test/security-and-token.test.ts`**

```typescript
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertAllowedUrl, loadConfig } from "../src/protocol.js";
import { ensureAuthToken, verifyTokenConstantTime } from "../src/token.js";

describe("URL & domain security policy", () => {
  const blocked = ["bcp.com.pe", "interbank.pe", "accounts.google.com"];

  it("allows standard https URLs like WhatsApp Web and LinkedIn", () => {
    expect(assertAllowedUrl("https://web.whatsapp.com/", blocked).hostname).toBe("web.whatsapp.com");
    expect(assertAllowedUrl("https://www.linkedin.com/feed/", blocked).hostname).toBe("www.linkedin.com");
  });

  it("blocks internal browser schemes and file URLs", () => {
    expect(() => assertAllowedUrl("chrome://extensions", blocked)).toThrow(/blocked scheme/i);
    expect(() => assertAllowedUrl("chrome-extension://abcd/popup.html", blocked)).toThrow(/blocked scheme/i);
    expect(() => assertAllowedUrl("file:///etc/passwd", blocked)).toThrow(/blocked scheme/i);
  });

  it("blocks exact domains and subdomains in blocklist", () => {
    expect(() => assertAllowedUrl("https://bcp.com.pe/login", blocked)).toThrow(/blocked domain/i);
    expect(() => assertAllowedUrl("https://banca.bcp.com.pe/", blocked)).toThrow(/blocked domain/i);
    expect(() => assertAllowedUrl("https://accounts.google.com/signin", blocked)).toThrow(/blocked domain/i);
  });

  it("loads defaults cleanly from environment", () => {
    const cfg = loadConfig({});
    expect(cfg.host).toBe("127.0.0.1");
    expect(cfg.port).toBe(19222);
    expect(cfg.groupTitle).toBe("DEBChrome");
  });
});

describe("Local pairing token", () => {
  it("creates a 64-char hex token with 0600 permissions and reuses it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "debchrome-tok-"));
    const tokenPath = path.join(dir, ".debchrome-token");

    const first = ensureAuthToken(tokenPath);
    const second = ensureAuthToken(tokenPath);
    const mode = fs.statSync(tokenPath).mode & 0o777;

    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
    expect(mode).toBe(0o600);
    expect(verifyTokenConstantTime(first, first)).toBe(true);
    expect(verifyTokenConstantTime(first, "wrong")).toBe(false);
  });
});
```

- [ ] **Step 3: Ejecutar el test y verificar que falla**

Run: `cd /home/alnar/Projects/MCP_DEBChrome/hub && npm test`  
Expected: FAIL (`Cannot find module '../src/protocol.js'`).

- [ ] **Step 4: Implementar `hub/src/protocol.ts` y `hub/src/token.ts`**

Crear `/home/alnar/Projects/MCP_DEBChrome/hub/src/protocol.ts`:

```typescript
export interface HubConfig {
  host: string;
  port: number;
  groupTitle: string;
  groupColor: "grey" | "blue" | "red" | "yellow" | "green" | "pink" | "purple" | "cyan" | "orange";
  blockedDomains: string[];
  cmdTimeoutMs: number;
}

export interface ConnectedAgentInfo {
  sessionId: string;
  clientName: string;
  clientVersion: string;
  transport: "streamable-http" | "sse";
  assignedTabId: number | null;
  connectedAt: string;
}

export interface ExtensionRequest {
  id: string;
  method: string;
  params?: Record<string, unknown>;
}

export interface ExtensionResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: {
    code: string;
    message: string;
  };
}

export interface SnapshotNode {
  role: string;
  name: string;
  value?: string;
  description?: string;
  focused?: boolean;
  disabled?: boolean;
  backendDOMNodeId: number;
}

export interface RefTarget {
  tabId: number;
  backendDOMNodeId: number;
  role: string;
  name: string;
}

const ALLOWED_SCHEMES = new Set(["http:", "https:"]);
const DEFAULT_BLOCKED = [
  "bcp.com.pe",
  "interbank.pe",
  "bbva.pe",
  "scotiabank.com.pe",
  "sunat.gob.pe",
  "accounts.google.com",
];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): HubConfig {
  const rawBlocked = env.DEBCHROME_BLOCKED_DOMAINS;
  const blockedDomains = rawBlocked !== undefined
    ? rawBlocked.split(",").map((d) => d.trim().toLowerCase()).filter(Boolean)
    : DEFAULT_BLOCKED;

  return {
    host: env.DEBCHROME_HOST || "127.0.0.1",
    port: Number(env.DEBCHROME_PORT || "19222"),
    groupTitle: env.DEBCHROME_GROUP_TITLE || "DEBChrome",
    groupColor: (env.DEBCHROME_GROUP_COLOR as HubConfig["groupColor"]) || "purple",
    blockedDomains,
    cmdTimeoutMs: Number(env.DEBCHROME_CMD_TIMEOUT_MS || "25000"),
  };
}

export function assertAllowedUrl(rawUrl: string, blockedDomains: string[]): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    throw new Error(`Blocked scheme "${parsed.protocol}" in URL "${rawUrl}". Only http/https are permitted.`);
  }

  const host = parsed.hostname.toLowerCase();
  for (const domain of blockedDomains) {
    const clean = domain.toLowerCase();
    if (host === clean || host.endsWith(`.${clean}`)) {
      throw new Error(`Blocked domain "${host}" matches security policy "${clean}".`);
    }
  }

  return parsed;
}
```

Crear `/home/alnar/Projects/MCP_DEBChrome/hub/src/token.ts`:

```typescript
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function ensureAuthToken(tokenFilePath: string): string {
  if (fs.existsSync(tokenFilePath)) {
    const existing = fs.readFileSync(tokenFilePath, "utf8").trim();
    if (existing.length >= 32) {
      fs.chmodSync(tokenFilePath, 0o600);
      return existing;
    }
  }

  fs.mkdirSync(path.dirname(tokenFilePath), { recursive: true });
  const token = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(tokenFilePath, `${token}\n`, { mode: 0o600 });
  fs.chmodSync(tokenFilePath, 0o600);
  return token;
}

export function verifyTokenConstantTime(expected: string, candidate: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(candidate, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}
```

- [ ] **Step 5: Ejecutar tests y hacer commit**

Run: `cd /home/alnar/Projects/MCP_DEBChrome/hub && npm test`  
Expected: PASS (5 tests passing).

```bash
git -C /home/alnar/Projects/MCP_DEBChrome add hub/package.json hub/package-lock.json hub/tsconfig.json hub/src/protocol.ts hub/src/token.ts hub/test/security-and-token.test.ts
git -C /home/alnar/Projects/MCP_DEBChrome commit -m "feat(hub): add protocol policy, URL guard, and local pairing token"
```

---

### Task 2: Puente WebSocket Multiplexado (`ExtensionBridge`) y Tabla de Referencias A11y

**Files:**
- Create: `hub/src/bridge.ts`
- Test: `hub/test/bridge.test.ts`

**Interfaces:**
- Consumes: `HubConfig`, `ExtensionRequest`, `ExtensionResponse`, `SnapshotNode`, `RefTarget` (`protocol.ts`), `verifyTokenConstantTime` (`token.ts`)
- Produces:
  - `class ExtensionBridge` (`attachUpgrade`, `isConnected`, `call`, `storeSnapshotRefs`, `resolveRef`, `close`)

- [ ] **Step 1: Escribir el test fallido en `hub/test/bridge.test.ts`**

```typescript
import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import { WebSocket } from "ws";
import { ExtensionBridge } from "../src/bridge.js";
import { loadConfig } from "../src/protocol.js";

describe("ExtensionBridge WebSocket RPC & A11y ref isolation", () => {
  let server: http.Server | null = null;
  let bridge: ExtensionBridge | null = null;

  afterEach(async () => {
    if (bridge) await bridge.close();
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    bridge = null;
    server = null;
  });

  it("rejects unauthorized WebSocket connections and non-extension origins", async () => {
    server = http.createServer();
    bridge = new ExtensionBridge("secret-token-12345678901234567890", loadConfig({}));
    bridge.attachUpgrade(server);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;

    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ext?token=bad`, {
          headers: { Origin: "chrome-extension://abcdefghijklmnop" },
        });
        ws.on("open", resolve);
        ws.on("error", reject);
      })
    ).rejects.toThrow();

    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ext?token=secret-token-12345678901234567890`, {
          headers: { Origin: "https://evil.example.com" },
        });
        ws.on("open", resolve);
        ws.on("error", reject);
      })
    ).rejects.toThrow();
  });

  it("multiplexes concurrent calls and isolates refs per tabId", async () => {
    server = http.createServer();
    bridge = new ExtensionBridge("secret-token-12345678901234567890", loadConfig({}));
    bridge.attachUpgrade(server);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;

    const extWs = new WebSocket(`ws://127.0.0.1:${port}/ext?token=secret-token-12345678901234567890`, {
      headers: { Origin: "chrome-extension://abcdefghijklmnop" },
    });
    await new Promise<void>((r) => extWs.on("open", () => r()));

    extWs.on("message", (raw) => {
      const req = JSON.parse(raw.toString());
      setTimeout(() => {
        extWs.send(JSON.stringify({ id: req.id, ok: true, result: { echoed: req.params } }));
      }, req.params?.delayMs ?? 5);
    });

    const [resA, resB] = await Promise.all([
      bridge.call<{ echoed: { agent: string } }>("tabs.ping", { agent: "agent-alpha", delayMs: 25 }),
      bridge.call<{ echoed: { agent: string } }>("tabs.ping", { agent: "agent-beta", delayMs: 5 }),
    ]);

    expect(resA.echoed.agent).toBe("agent-alpha");
    expect(resB.echoed.agent).toBe("agent-beta");

    const snapTab10 = bridge.storeSnapshotRefs(10, [
      { role: "button", name: "Comentar", backendDOMNodeId: 501 },
    ]);
    const snapTab20 = bridge.storeSnapshotRefs(20, [
      { role: "textbox", name: "Escribe un mensaje", backendDOMNodeId: 999 },
    ]);

    expect(snapTab10[0].ref).toBe("e1");
    expect(snapTab20[0].ref).toBe("e1");
    expect(bridge.resolveRef(10, "e1").backendDOMNodeId).toBe(501);
    expect(bridge.resolveRef(20, "e1").backendDOMNodeId).toBe(999);

    extWs.close();
  });
});
```

- [ ] **Step 2: Ejecutar el test y verificar que falla**

Run: `cd /home/alnar/Projects/MCP_DEBChrome/hub && npm test`  
Expected: FAIL (`Cannot find module '../src/bridge.js'`).

- [ ] **Step 3: Implementar `hub/src/bridge.ts`**

Crear `/home/alnar/Projects/MCP_DEBChrome/hub/src/bridge.ts`:

```typescript
import crypto from "node:crypto";
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import {
  ExtensionRequest,
  ExtensionResponse,
  HubConfig,
  RefTarget,
  SnapshotNode,
} from "./protocol.js";
import { verifyTokenConstantTime } from "./token.js";

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class ExtensionBridge {
  private wss: WebSocketServer;
  private activeSocket: WebSocket | null = null;
  private pending = new Map<string, PendingCall>();
  private tabRefs = new Map<number, Map<string, RefTarget>>();
  private pingTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly authToken: string,
    private readonly config: HubConfig
  ) {
    this.wss = new WebSocketServer({ noServer: true });
    this.wss.on("connection", (ws) => this.handleConnection(ws));
  }

  public attachUpgrade(server: http.Server): void {
    server.on("upgrade", (req, socket, head) => {
      try {
        const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
        if (url.pathname !== "/ext") {
          socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
          socket.destroy();
          return;
        }

        const origin = req.headers.origin || "";
        if (origin && !origin.startsWith("chrome-extension://")) {
          socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
          socket.destroy();
          return;
        }

        const candidate =
          url.searchParams.get("token") ||
          (req.headers.authorization?.startsWith("Bearer ")
            ? req.headers.authorization.slice(7)
            : "");

        if (!candidate || !verifyTokenConstantTime(this.authToken, candidate)) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }

        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.wss.emit("connection", ws, req);
        });
      } catch {
        socket.destroy();
      }
    });
  }

  private handleConnection(ws: WebSocket): void {
    if (this.activeSocket && this.activeSocket.readyState === WebSocket.OPEN) {
      this.activeSocket.close(1000, "Replaced by newer extension connection");
    }
    this.activeSocket = ws;

    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.activeSocket?.readyState === WebSocket.OPEN) {
        this.activeSocket.ping();
      }
    }, 20_000);

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as ExtensionResponse;
        if (!msg.id) return;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(msg.id);

        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(
            new Error(`[${msg.error?.code || "EXT_ERR"}] ${msg.error?.message || "Extension error"}`)
          );
        }
      } catch {
        // Ignore non-RPC frames
      }
    });

    ws.on("close", () => {
      if (this.activeSocket === ws) {
        this.activeSocket = null;
      }
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("Chrome extension disconnected while executing command."));
        this.pending.delete(id);
      }
    });
  }

  public isConnected(): boolean {
    return this.activeSocket !== null && this.activeSocket.readyState === WebSocket.OPEN;
  }

  public async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.isConnected() || !this.activeSocket) {
      throw new Error(
        "DEBChrome extension is not connected. Open Chrome, click the DEBChrome icon, and verify the pairing token."
      );
    }

    const id = crypto.randomUUID();
    const payload: ExtensionRequest = { id, method, params };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout (${this.config.cmdTimeoutMs}ms) waiting for "${method}".`));
      }, this.config.cmdTimeoutMs);

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      this.activeSocket!.send(JSON.stringify(payload), (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  public storeSnapshotRefs(
    tabId: number,
    nodes: SnapshotNode[]
  ): Array<SnapshotNode & { ref: string }> {
    const map = new Map<string, RefTarget>();
    const enriched = nodes.map((node, index) => {
      const ref = `e${index + 1}`;
      map.set(ref, {
        tabId,
        backendDOMNodeId: node.backendDOMNodeId,
        role: node.role,
        name: node.name,
      });
      return { ...node, ref };
    });
    this.tabRefs.set(tabId, map);
    return enriched;
  }

  public resolveRef(tabId: number, ref: string): RefTarget {
    const map = this.tabRefs.get(tabId);
    if (!map) {
      throw new Error(`No snapshot cached for tabId=${tabId}. Run page_snapshot first.`);
    }
    const target = map.get(ref);
    if (!target) {
      throw new Error(
        `Unknown ref="${ref}" on tabId=${tabId}. Run page_snapshot again to refresh element refs.`
      );
    }
    return target;
  }

  public async close(): Promise<void> {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.activeSocket) this.activeSocket.close();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}
```

- [ ] **Step 4: Ejecutar tests y hacer commit**

Run: `cd /home/alnar/Projects/MCP_DEBChrome/hub && npm test`  
Expected: PASS.

```bash
git -C /home/alnar/Projects/MCP_DEBChrome add hub/src/bridge.ts hub/test/bridge.test.ts
git -C /home/alnar/Projects/MCP_DEBChrome commit -m "feat(hub): add authenticated WebSocket bridge and per-tab A11y ref table"
```

---

### Task 3: Servidor MCP Universal Triple-Transporte (`/mcp`, `/sse`, `stdio`) y Registro Dinámico de Agentes

**Files:**
- Create: `hub/src/tools.ts`
- Create: `hub/src/server.ts`
- Create: `hub/src/index.ts`
- Create: `hub/src/stdio-proxy.ts`
- Test: `hub/test/universal-mcp.test.ts`

**Interfaces:**
- Consumes: `ExtensionBridge` (`bridge.ts`), `HubConfig`, `ConnectedAgentInfo`, `assertAllowedUrl` (`protocol.ts`)
- Produces:
  - `createAgentMcpServer(bridge, config, onTabAssigned?: (tabId: number | null) => void): McpServer`
  - `createHubHttpServer(bridge, config): { httpServer: http.Server; closeAll: () => Promise<void> }`
    - `POST/GET/DELETE /mcp` (Streamable HTTP para cualquier agente moderno)
    - `GET /sse` + `POST /messages` (HTTP+SSE para cualquier agente/orquestador clásico)
    - `GET /agents` (lista en tiempo real de todos los agentes conectados con su `clientName`, `clientVersion`, `transport` y `assignedTabId`)
    - `GET /health`
  - `hub/src/stdio-proxy.ts` (Stdio universal invocado por `debchrome mcp`)

- [ ] **Step 1: Escribir el test fallido en `hub/test/universal-mcp.test.ts` probando dos agentes distintos conectándose por Streamable HTTP y SSE a la vez**

```typescript
import { describe, it, expect, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { ExtensionBridge } from "../src/bridge.js";
import { loadConfig } from "../src/protocol.js";
import { createHubHttpServer } from "../src/server.js";

describe("Universal Multi-Transport MCP Server (/mcp + /sse + /agents)", () => {
  let cleanup: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (cleanup) await cleanup();
    cleanup = null;
  });

  it("connects arbitrary agents simultaneously over Streamable HTTP and SSE and tracks clientInfo", async () => {
    const cfg = loadConfig({});
    const bridge = new ExtensionBridge("tok-12345678901234567890123456789012", cfg);
    const { httpServer, closeAll } = createHubHttpServer(bridge, cfg);

    await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
    const port = (httpServer.address() as { port: number }).port;
    cleanup = closeAll;

    // Agente arbitrario #1 vía Streamable HTTP
    const agentHttp = new Client({ name: "any-modern-agent", version: "2.4.0" });
    const httpTransport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
    await agentHttp.connect(httpTransport);

    // Agente arbitrario #2 vía SSE clásico
    const agentSse = new Client({ name: "custom-python-or-hermes-agent", version: "1.0.3" });
    const sseTransport = new SSEClientTransport(new URL(`http://127.0.0.1:${port}/sse`));
    await agentSse.connect(sseTransport);

    // Ambos descubren exactamente las 13 herramientas del MCP propio de la extensión
    const [toolsHttp, toolsSse] = await Promise.all([agentHttp.listTools(), agentSse.listTools()]);
    expect(toolsHttp.tools.map((t) => t.name)).toContain("page_snapshot");
    expect(toolsSse.tools.map((t) => t.name)).toContain("page_type");
    expect(toolsHttp.tools).toHaveLength(13);

    // El endpoint /agents reporta en vivo ambos agentes sin configuración previa
    const agentsRes = await fetch(`http://127.0.0.1:${port}/agents`);
    const agentsBody = (await agentsRes.json()) as { agents: Array<{ clientName: string; transport: string }> };

    expect(agentsBody.agents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ clientName: "any-modern-agent", transport: "streamable-http" }),
        expect.objectContaining({ clientName: "custom-python-or-hermes-agent", transport: "sse" }),
      ])
    );

    await agentHttp.close();
    await agentSse.close();
  });
});
```

- [ ] **Step 2: Ejecutar el test y verificar que falla**

Run: `cd /home/alnar/Projects/MCP_DEBChrome/hub && npm test`  
Expected: FAIL (`Cannot find module '../src/server.js'`).

- [ ] **Step 3: Implementar `hub/src/tools.ts`, `hub/src/server.ts`, `hub/src/index.ts` y `hub/src/stdio-proxy.ts`**

Crear `/home/alnar/Projects/MCP_DEBChrome/hub/src/tools.ts`:

```typescript
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ExtensionBridge } from "./bridge.js";
import { assertAllowedUrl, HubConfig, SnapshotNode } from "./protocol.js";

export function createAgentMcpServer(
  bridge: ExtensionBridge,
  config: HubConfig,
  onTabAssigned?: (tabId: number | null) => void
): McpServer {
  const server = new McpServer({
    name: "debchrome",
    version: "0.2.0",
  });

  let sessionTabId: number | null = null;
  const setSessionTab = (id: number | null) => {
    sessionTabId = id;
    onTabAssigned?.(id);
  };

  const resolveTabId = (explicit?: number): number => {
    const id = explicit ?? sessionTabId;
    if (!id) {
      throw new Error(
        "No active tab assigned to this agent session yet. Call tab_open first or pass an explicit tabId from tabs_list."
      );
    }
    return id;
  };

  server.tool(
    "tabs_list",
    "List open Chrome tabs with their tabId, title, URL, and whether they belong to the DEBChrome agent group.",
    {
      onlyAgentGroup: z.boolean().optional().default(false),
    },
    async ({ onlyAgentGroup }) => {
      const tabs = await bridge.call("tabs.list", {
        onlyAgentGroup,
        groupTitle: config.groupTitle,
      });
      return { content: [{ type: "text", text: JSON.stringify(tabs, null, 2) }] };
    }
  );

  server.tool(
    "tab_open",
    "Open a new tab inside the DEBChrome tab group (in background by default so it never steals focus) and set it as this agent's default tab.",
    {
      url: z.string().describe("Full http/https URL to open"),
      active: z.boolean().optional().default(false).describe("Keep false to work silently in background"),
    },
    async ({ url, active }) => {
      assertAllowedUrl(url, config.blockedDomains);
      const res = await bridge.call<{ tabId: number; url: string; title: string }>("tabs.open", {
        url,
        active,
        groupTitle: config.groupTitle,
        groupColor: config.groupColor,
      });
      setSessionTab(res.tabId);
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
  );

  server.tool(
    "tab_close",
    "Close a tab. Protects personal non-agent tabs unless force=true.",
    {
      tabId: z.number().optional(),
      force: z.boolean().optional().default(false),
    },
    async ({ tabId, force }) => {
      const targetId = resolveTabId(tabId);
      const res = await bridge.call("tabs.close", {
        tabId: targetId,
        force,
        groupTitle: config.groupTitle,
      });
      if (sessionTabId === targetId) setSessionTab(null);
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
  );

  server.tool(
    "page_navigate",
    "Navigate a tab to a new URL and wait for initial load.",
    {
      url: z.string(),
      tabId: z.number().optional(),
    },
    async ({ url, tabId }) => {
      assertAllowedUrl(url, config.blockedDomains);
      const targetId = resolveTabId(tabId);
      setSessionTab(targetId);
      const res = await bridge.call("page.navigate", { tabId: targetId, url });
      return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
    }
  );

  server.tool(
    "page_snapshot",
    "Capture the live Accessibility Tree of the tab with stable refs (e1, e2...) resilient to DOM/CSS class changes (ideal for LinkedIn, WhatsApp Web, Facebook, apps).",
    {
      tabId: z.number().optional(),
      interactiveOnly: z.boolean().optional().default(false),
    },
    async ({ tabId, interactiveOnly }) => {
      const targetId = resolveTabId(tabId);
      setSessionTab(targetId);
      const raw = await bridge.call<{
        url: string;
        title: string;
        nodes: SnapshotNode[];
      }>("page.snapshot", {
        tabId: targetId,
        interactiveOnly,
        blockedDomains: config.blockedDomains,
      });

      assertAllowedUrl(raw.url, config.blockedDomains);
      const withRefs = bridge.storeSnapshotRefs(targetId, raw.nodes);
      const lines = withRefs.map((n) => {
        const parts = [`[${n.ref}] ${n.role}`];
        if (n.name) parts.push(`"${n.name}"`);
        if (n.value) parts.push(`value="${n.value}"`);
        if (n.focused) parts.push("(focused)");
        if (n.disabled) parts.push("(disabled)");
        return parts.join(" ");
      });

      const header = `Tab ${targetId}: ${raw.title}\nURL: ${raw.url}\nElements (${withRefs.length}):\n`;
      return { content: [{ type: "text", text: header + lines.join("\n") }] };
    }
  );

  server.tool(
    "page_click",
    "Perform a native CDP mouse click (isTrusted: true) on an element ref from page_snapshot without moving the user's physical cursor.",
    {
      ref: z.string().describe("Element reference from page_snapshot, e.g. 'e12'"),
      tabId: z.number().optional(),
      doubleClick: z.boolean().optional().default(false),
    },
    async ({ ref, tabId, doubleClick }) => {
      const targetId = resolveTabId(tabId);
      const resolved = bridge.resolveRef(targetId, ref);
      const res = await bridge.call("page.click", {
        tabId: targetId,
        backendDOMNodeId: resolved.backendDOMNodeId,
        doubleClick,
      });
      return {
        content: [
          {
            type: "text",
            text: `Clicked [${ref}] (${resolved.role} "${resolved.name}"): ${JSON.stringify(res)}`,
          },
        ],
      };
    }
  );

  server.tool(
    "page_type",
    "Focus an element ref and insert text via native CDP Input.insertText (works with React, Lexical on WhatsApp Web/Facebook, and LinkedIn editors).",
    {
      ref: z.string(),
      text: z.string(),
      clear: z.boolean().optional().default(false),
      submit: z.boolean().optional().default(false).describe("Press Enter after typing"),
      tabId: z.number().optional(),
    },
    async ({ ref, text, clear, submit, tabId }) => {
      const targetId = resolveTabId(tabId);
      const resolved = bridge.resolveRef(targetId, ref);
      await bridge.call("page.type", {
        tabId: targetId,
        backendDOMNodeId: resolved.backendDOMNodeId,
        text,
        clear,
        submit,
      });
      return {
        content: [
          {
            type: "text",
            text: `Typed ${text.length} chars into [${ref}] (${resolved.role} "${resolved.name}")${submit ? " + Enter" : ""}`,
          },
        ],
      };
    }
  );

  server.tool(
    "page_press_key",
    "Send a native keyboard key press (Enter, Escape, Tab, ArrowDown, ArrowUp, PageDown, Backspace) to the tab.",
    {
      key: z.string(),
      tabId: z.number().optional(),
    },
    async ({ key, tabId }) => {
      const targetId = resolveTabId(tabId);
      await bridge.call("page.pressKey", { tabId: targetId, key });
      return { content: [{ type: "text", text: `Pressed key "${key}" on tab ${targetId}` }] };
    }
  );

  server.tool(
    "page_scroll",
    "Scroll the page up or down in the background using CDP mouseWheel events.",
    {
      direction: z.enum(["up", "down"]),
      amount: z.number().optional().default(600),
      tabId: z.number().optional(),
    },
    async ({ direction, amount, tabId }) => {
      const targetId = resolveTabId(tabId);
      await bridge.call("page.scroll", { tabId: targetId, direction, amount });
      return {
        content: [{ type: "text", text: `Scrolled ${direction} by ${amount}px on tab ${targetId}` }],
      };
    }
  );

  server.tool(
    "page_wait_for",
    "Wait until specific text appears on the page or for a short delay.",
    {
      text: z.string().optional(),
      timeoutMs: z.number().optional().default(10000),
      tabId: z.number().optional(),
    },
    async ({ text, timeoutMs, tabId }) => {
      const targetId = resolveTabId(tabId);
      const res = await bridge.call("page.waitFor", { tabId: targetId, text, timeoutMs });
      return { content: [{ type: "text", text: JSON.stringify(res) }] };
    }
  );

  server.tool(
    "page_screenshot",
    "Capture a PNG screenshot of the tab via CDP Page.captureScreenshot.",
    {
      tabId: z.number().optional(),
    },
    async ({ tabId }) => {
      const targetId = resolveTabId(tabId);
      const res = await bridge.call<{ dataBase64: string }>("page.screenshot", { tabId: targetId });
      return {
        content: [
          {
            type: "image",
            data: res.dataBase64,
            mimeType: "image/png",
          },
        ],
      };
    }
  );

  server.tool(
    "console_logs",
    "Read captured console messages and runtime exceptions for the tab (DevTools diagnostics).",
    {
      tabId: z.number().optional(),
      clear: z.boolean().optional().default(false),
    },
    async ({ tabId, clear }) => {
      const targetId = resolveTabId(tabId);
      const logs = await bridge.call("devtools.console", { tabId: targetId, clear });
      return { content: [{ type: "text", text: JSON.stringify(logs, null, 2) }] };
    }
  );

  server.tool(
    "network_requests",
    "Read captured HTTP/XHR/Fetch network requests and status codes for the tab.",
    {
      tabId: z.number().optional(),
      onlyErrors: z.boolean().optional().default(false),
    },
    async ({ tabId, onlyErrors }) => {
      const targetId = resolveTabId(tabId);
      const reqs = await bridge.call("devtools.network", { tabId: targetId, onlyErrors });
      return { content: [{ type: "text", text: JSON.stringify(reqs, null, 2) }] };
    }
  );

  return server;
}
```

Crear `/home/alnar/Projects/MCP_DEBChrome/hub/src/server.ts`:

```typescript
import crypto from "node:crypto";
import http from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { ExtensionBridge } from "./bridge.js";
import { ConnectedAgentInfo, HubConfig } from "./protocol.js";
import { createAgentMcpServer } from "./tools.js";

export function createHubHttpServer(bridge: ExtensionBridge, config: HubConfig) {
  const httpSessions = new Map<string, StreamableHTTPServerTransport>();
  const sseSessions = new Map<string, SSEServerTransport>();
  const agentRegistry = new Map<string, ConnectedAgentInfo>();

  function setExtensionCors(req: http.IncomingMessage, res: http.ServerResponse) {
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

      // 1. Estado de salud y agentes conectados (consumido por CLI y Popup de Chrome)
      if (url.pathname === "/health" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            extensionConnected: bridge.isConnected(),
            activeAgentSessions: agentRegistry.size,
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
        res.end(JSON.stringify({ agents: Array.from(agentRegistry.values()) }));
        return;
      }

      // 2. Transporte Universal #1: Streamable HTTP (/mcp)
      if (url.pathname === "/mcp") {
        const sessionId = req.headers["mcp-session-id"] as string | undefined;

        if (sessionId && httpSessions.has(sessionId)) {
          await httpSessions.get(sessionId)!.handleRequest(req, res);
          return;
        }

        if (!sessionId && req.method === "POST") {
          let currentSessionId = "";
          const mcpServer = createAgentMcpServer(bridge, config, (tabId) => {
            const info = agentRegistry.get(currentSessionId);
            if (info) info.assignedTabId = tabId;
          });

          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => crypto.randomUUID(),
            onsessioninitialized: (id) => {
              currentSessionId = id;
              httpSessions.set(id, transport);
              const client = mcpServer.server.getClientVersion();
              agentRegistry.set(id, {
                sessionId: id,
                clientName: client?.name || "unknown-mcp-agent",
                clientVersion: client?.version || "0.0.0",
                transport: "streamable-http",
                assignedTabId: null,
                connectedAt: new Date().toISOString(),
              });
            },
          });

          mcpServer.server.oninitialized = () => {
            const client = mcpServer.server.getClientVersion();
            const entry = agentRegistry.get(currentSessionId);
            if (entry && client) {
              entry.clientName = client.name;
              entry.clientVersion = client.version;
            }
          };

          transport.onclose = () => {
            if (currentSessionId) {
              httpSessions.delete(currentSessionId);
              agentRegistry.delete(currentSessionId);
            }
          };

          await mcpServer.connect(transport);
          await transport.handleRequest(req, res);
          return;
        }

        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid or missing MCP session" }));
        return;
      }

      // 3. Transporte Universal #2: HTTP + SSE (/sse y POST /messages)
      if (url.pathname === "/sse" && req.method === "GET") {
        const sseTransport = new SSEServerTransport("/messages", res);
        const id = sseTransport.sessionId;
        sseSessions.set(id, sseTransport);

        agentRegistry.set(id, {
          sessionId: id,
          clientName: "connecting-sse-agent",
          clientVersion: "0.0.0",
          transport: "sse",
          assignedTabId: null,
          connectedAt: new Date().toISOString(),
        });

        const mcpServer = createAgentMcpServer(bridge, config, (tabId) => {
          const info = agentRegistry.get(id);
          if (info) info.assignedTabId = tabId;
        });

        mcpServer.server.oninitialized = () => {
          const client = mcpServer.server.getClientVersion();
          const entry = agentRegistry.get(id);
          if (entry && client) {
            entry.clientName = client.name;
            entry.clientVersion = client.version;
          }
        };

        sseTransport.onclose = () => {
          sseSessions.delete(id);
          agentRegistry.delete(id);
        };

        await mcpServer.connect(sseTransport);
        return;
      }

      if (url.pathname === "/messages" && req.method === "POST") {
        const sessionId = url.searchParams.get("sessionId") || "";
        const sseTransport = sseSessions.get(sessionId);
        if (!sseTransport) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Unknown SSE sessionId" }));
          return;
        }
        await sseTransport.handlePostMessage(req, res);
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
    for (const t of httpSessions.values()) await t.close().catch(() => {});
    for (const t of sseSessions.values()) await t.close().catch(() => {});
    await bridge.close();
    if (httpServer.listening) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  }

  return { httpServer, closeAll };
}
```

Crear `/home/alnar/Projects/MCP_DEBChrome/hub/src/index.ts`:

```typescript
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ExtensionBridge } from "./bridge.js";
import { loadConfig } from "./protocol.js";
import { createHubHttpServer } from "./server.js";
import { ensureAuthToken } from "./token.js";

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

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await closeAll();
    process.exit(0);
  });
}
```

Crear `/home/alnar/Projects/MCP_DEBChrome/hub/src/stdio-proxy.ts`:

```typescript
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const targetUrl = new URL(process.env.DEBCHROME_MCP_URL || "http://127.0.0.1:19222/mcp");
const stdio = new StdioServerTransport();
const httpTransport = new StreamableHTTPClientTransport(targetUrl);

stdio.onmessage = async (msg) => {
  await httpTransport.send(msg);
};
httpTransport.onmessage = async (msg) => {
  await stdio.send(msg);
};
stdio.onclose = async () => {
  await httpTransport.close();
  process.exit(0);
};
httpTransport.onclose = async () => {
  await stdio.close();
  process.exit(0);
};

await httpTransport.start();
await stdio.start();
```

- [ ] **Step 4: Compilar y ejecutar tests verificando ambos protocolos MCP en paralelo**

Run: `cd /home/alnar/Projects/MCP_DEBChrome/hub && npm run build && npm test`  
Expected: PASS en todas las suites incluyendo `universal-mcp.test.ts`.

```bash
git -C /home/alnar/Projects/MCP_DEBChrome add hub/src/tools.ts hub/src/server.ts hub/src/index.ts hub/src/stdio-proxy.ts hub/test/universal-mcp.test.ts
git -C /home/alnar/Projects/MCP_DEBChrome commit -m "feat(hub): add universal triple-transport MCP server (/mcp, /sse, stdio) and live agent registry"
```


---

### Task 4: Extensión Chrome MV3 con Centro de Conexión Universal (`extension/`)

**Files:**
- Create: `extension/manifest.json`
- Create: `extension/offscreen.html`
- Create: `extension/offscreen.js`
- Create: `extension/background.js`
- Create: `extension/popup.html`
- Create: `extension/popup.js`

**Interfaces:**
- Consumes: `ws://127.0.0.1:19222/ext?token=<HEX_TOKEN>` y `http://127.0.0.1:19222/agents`.
- Produces: Extensión MV3 con ejecución CDP en segundo plano, grupo `DEBChrome`, y Popup con lista en vivo de agentes conectados + copiador en 1 clic de los 3 conectores MCP universales (`/mcp`, `/sse`, `stdio`).

- [ ] **Step 1: Crear `extension/manifest.json`, `extension/offscreen.html` y `extension/offscreen.js`**

Crear `/home/alnar/Projects/MCP_DEBChrome/extension/manifest.json`:

```json
{
  "manifest_version": 3,
  "name": "DEBChrome — Universal Agent MCP",
  "version": "0.2.0",
  "description": "Conecta cualquier agente de IA a tu Chrome real en segundo plano mediante su propio servidor MCP universal (HTTP, SSE y Stdio).",
  "permissions": [
    "debugger",
    "tabs",
    "tabGroups",
    "storage",
    "offscreen",
    "alarms"
  ],
  "host_permissions": [
    "<all_urls>"
  ],
  "background": {
    "service_worker": "background.js",
    "type": "module"
  },
  "action": {
    "default_title": "DEBChrome Universal MCP",
    "default_popup": "popup.html"
  }
}
```

Crear `/home/alnar/Projects/MCP_DEBChrome/extension/offscreen.html`:

```html
<!doctype html>
<html>
  <head><meta charset="utf-8" /></head>
  <body>
    <script src="offscreen.js"></script>
  </body>
</html>
```

Crear `/home/alnar/Projects/MCP_DEBChrome/extension/offscreen.js`:

```javascript
setInterval(() => {
  chrome.runtime.sendMessage({ type: "DEBCHROME_KEEPALIVE" }).catch(() => {});
}, 20000);
```

- [ ] **Step 2: Crear `extension/background.js` (motor CDP 1.3 + Árbol de Accesibilidad + grupo de pestañas)**

Crear `/home/alnar/Projects/MCP_DEBChrome/extension/background.js`:

```javascript
const DEFAULT_HUB_WS = "ws://127.0.0.1:19222/ext";
const MAX_LOG_ENTRIES = 200;
const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "menuitem",
  "tab",
  "option",
  "switch",
]);

let socket = null;
let attachedTabs = new Set();
let consoleBuffers = new Map();
let networkBuffers = new Map();

async function ensureOffscreenKeepalive() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
  });
  if (existing.length === 0) {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["BLOBS"],
      justification: "Keep local universal MCP WebSocket bridge alive for background AI agents",
    });
  }
}

async function getSettings() {
  return chrome.storage.local.get({
    hubWsUrl: DEFAULT_HUB_WS,
    token: "",
    paused: false,
  });
}

async function setBadge(state) {
  const map = {
    connected: { text: "MCP", color: "#16a34a" },
    paused: { text: "PAUS", color: "#d97706" },
    disconnected: { text: "OFF", color: "#6b7280" },
  };
  const item = map[state] || map.disconnected;
  await chrome.action.setBadgeText({ text: item.text });
  await chrome.action.setBadgeBackgroundColor({ color: item.color });
}

async function connectHub() {
  const { hubWsUrl, token, paused } = await getSettings();
  if (paused) {
    if (socket) socket.close();
    await detachAllDebuggers();
    await setBadge("paused");
    return;
  }
  if (!token) {
    await setBadge("disconnected");
    return;
  }
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const sep = hubWsUrl.includes("?") ? "&" : "?";
  const ws = new WebSocket(`${hubWsUrl}${sep}token=${encodeURIComponent(token)}`);
  socket = ws;

  ws.onopen = () => setBadge("connected");
  ws.onclose = () => {
    if (socket === ws) socket = null;
    setBadge("disconnected");
  };
  ws.onerror = () => ws.close();
  ws.onmessage = async (event) => {
    let req;
    try {
      req = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!req?.id || !req?.method) return;

    try {
      const current = await getSettings();
      if (current.paused) {
        throw Object.assign(new Error("Extension is paused by user."), { code: "ERR_PAUSED" });
      }
      const result = await dispatchRpc(req.method, req.params || {});
      ws.send(JSON.stringify({ id: req.id, ok: true, result }));
    } catch (err) {
      ws.send(
        JSON.stringify({
          id: req.id,
          ok: false,
          error: {
            code: err?.code || "ERR_CDP",
            message: err?.message || String(err),
          },
        })
      );
    }
  };
}

function assertTabUrlSafe(rawUrl, blockedDomains = []) {
  const u = new URL(rawUrl);
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error(`Refusing to attach debugger to restricted scheme: ${u.protocol}`);
  }
  const host = u.hostname.toLowerCase();
  for (const d of blockedDomains) {
    const clean = d.toLowerCase();
    if (host === clean || host.endsWith(`.${clean}`)) {
      throw new Error(`Blocked domain in extension guard: ${host}`);
    }
  }
}

async function ensureDebugger(tabId, blockedDomains = []) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.url) assertTabUrlSafe(tab.url, blockedDomains);

  if (!attachedTabs.has(tabId)) {
    await chrome.debugger.attach({ tabId }, "1.3");
    attachedTabs.add(tabId);
    consoleBuffers.set(tabId, []);
    networkBuffers.set(tabId, []);
    await chrome.debugger.sendCommand({ tabId }, "DOM.enable");
    await chrome.debugger.sendCommand({ tabId }, "Accessibility.enable");
    await chrome.debugger.sendCommand({ tabId }, "Page.enable");
    await chrome.debugger.sendCommand({ tabId }, "Runtime.enable");
    await chrome.debugger.sendCommand({ tabId }, "Log.enable");
    await chrome.debugger.sendCommand({ tabId }, "Network.enable");
  }
}

async function detachAllDebuggers() {
  for (const tabId of Array.from(attachedTabs)) {
    try {
      await chrome.debugger.detach({ tabId });
    } catch {}
    attachedTabs.delete(tabId);
  }
}

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId) attachedTabs.delete(source.tabId);
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (!tabId) return;

  if (method === "Runtime.consoleAPICalled") {
    const list = consoleBuffers.get(tabId) || [];
    const text = (params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
    list.push({ level: params.type, text, ts: Date.now() });
    if (list.length > MAX_LOG_ENTRIES) list.shift();
    consoleBuffers.set(tabId, list);
  } else if (method === "Log.entryAdded" && params.entry) {
    const list = consoleBuffers.get(tabId) || [];
    list.push({ level: params.entry.level, text: params.entry.text, ts: Date.now() });
    if (list.length > MAX_LOG_ENTRIES) list.shift();
    consoleBuffers.set(tabId, list);
  } else if (method === "Network.responseReceived" && params.response) {
    const list = networkBuffers.get(tabId) || [];
    list.push({
      requestId: params.requestId,
      url: params.response.url,
      status: params.response.status,
      mimeType: params.response.mimeType,
      type: params.type,
      ts: Date.now(),
    });
    if (list.length > MAX_LOG_ENTRIES) list.shift();
    networkBuffers.set(tabId, list);
  }
});

async function findAgentGroupId(windowId, groupTitle) {
  const groups = await chrome.tabGroups.query({ windowId, title: groupTitle });
  return groups[0]?.id ?? null;
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const current = await chrome.tabs.get(tabId);
  if (current.status === "complete") return current;

  return new Promise((resolve) => {
    const timer = setTimeout(async () => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve(await chrome.tabs.get(tabId));
    }, timeoutMs);

    function listener(updatedId, info, tab) {
      if (updatedId === tabId && info.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(tab);
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function getElementCenter(tabId, backendNodeId) {
  try {
    await chrome.debugger.sendCommand({ tabId }, "DOM.scrollIntoViewIfNeeded", { backendNodeId });
    const { model } = await chrome.debugger.sendCommand({ tabId }, "DOM.getBoxModel", { backendNodeId });
    const b = model.border;
    return {
      x: Math.round((b[0] + b[2] + b[4] + b[6]) / 4),
      y: Math.round((b[1] + b[3] + b[5] + b[7]) / 4),
    };
  } catch {
    throw new Error(
      "Stale element reference (element moved or removed from DOM). Run page_snapshot again."
    );
  }
}

async function clickCenter(tabId, x, y, doubleClick = false) {
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
  });
  const count = doubleClick ? 2 : 1;
  for (let i = 1; i <= count; i++) {
    await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: i,
    });
    await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: i,
    });
  }
}

const KEY_DEFS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  Backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  PageDown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  PageUp: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
};

async function sendNamedKey(tabId, keyName) {
  const def = KEY_DEFS[keyName] || { key: keyName, code: keyName, windowsVirtualKeyCode: 0 };
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    ...def,
  });
  if (keyName === "Enter") {
    await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
      type: "char",
      text: "\r",
      ...def,
    });
  }
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
    type: "keyUp",
    ...def,
  });
}

async function dispatchRpc(method, params) {
  switch (method) {
    case "tabs.list": {
      const allGroups = await chrome.tabGroups.query({ title: params.groupTitle || "DEBChrome" });
      const agentGroupIds = new Set(allGroups.map((g) => g.id));
      const tabs = await chrome.tabs.query({});
      return tabs
        .map((t) => ({
          tabId: t.id,
          title: t.title || "",
          url: t.url || "",
          active: Boolean(t.active),
          inAgentGroup: agentGroupIds.has(t.groupId),
        }))
        .filter((t) => (!params.onlyAgentGroup ? true : t.inAgentGroup));
    }

    case "tabs.open": {
      const tab = await chrome.tabs.create({
        url: params.url,
        active: Boolean(params.active),
      });
      const existingGroupId = await findAgentGroupId(tab.windowId, params.groupTitle || "DEBChrome");
      if (existingGroupId !== null) {
        await chrome.tabs.group({ groupId: existingGroupId, tabIds: [tab.id] });
      } else {
        const gid = await chrome.tabs.group({ tabIds: [tab.id] });
        await chrome.tabGroups.update(gid, {
          title: params.groupTitle || "DEBChrome",
          color: params.groupColor || "purple",
          collapsed: false,
        });
      }
      const ready = await waitForTabComplete(tab.id);
      return { tabId: ready.id, url: ready.url || params.url, title: ready.title || "" };
    }

    case "tabs.close": {
      const tab = await chrome.tabs.get(params.tabId);
      const groupId = await findAgentGroupId(tab.windowId, params.groupTitle || "DEBChrome");
      if (!params.force && tab.groupId !== groupId) {
        throw new Error(
          `Tab ${params.tabId} is a personal tab outside group "${params.groupTitle}". Pass force=true to close it.`
        );
      }
      if (attachedTabs.has(params.tabId)) {
        await chrome.debugger.detach({ tabId: params.tabId }).catch(() => {});
        attachedTabs.delete(params.tabId);
      }
      await chrome.tabs.remove(params.tabId);
      return { closed: true, tabId: params.tabId };
    }

    case "page.navigate": {
      await chrome.tabs.update(params.tabId, { url: params.url });
      const ready = await waitForTabComplete(params.tabId);
      return { tabId: ready.id, url: ready.url || params.url, title: ready.title || "" };
    }

    case "page.snapshot": {
      await ensureDebugger(params.tabId, params.blockedDomains || []);
      const tab = await chrome.tabs.get(params.tabId);
      const { nodes } = await chrome.debugger.sendCommand(
        { tabId: params.tabId },
        "Accessibility.getFullAXTree"
      );

      const cleaned = [];
      for (const n of nodes || []) {
        if (n.ignored || !n.backendDOMNodeId) continue;
        const role = n.role?.value || "";
        const name = (n.name?.value || "").trim();
        const value = n.value?.value !== undefined ? String(n.value.value) : undefined;
        if (!role || role === "none" || role === "generic" || role === "InlineTextBox") continue;
        if (params.interactiveOnly && !INTERACTIVE_ROLES.has(role)) continue;
        if (!name && !value && !INTERACTIVE_ROLES.has(role)) continue;

        const props = Object.fromEntries((n.properties || []).map((p) => [p.name, p.value?.value]));
        cleaned.push({
          role,
          name: name.slice(0, 240),
          value: value ? value.slice(0, 240) : undefined,
          focused: Boolean(props.focused),
          disabled: Boolean(props.disabled),
          backendDOMNodeId: n.backendDOMNodeId,
        });
        if (cleaned.length >= 450) break;
      }

      return {
        url: tab.url || "",
        title: tab.title || "",
        nodes: cleaned,
      };
    }

    case "page.click": {
      await ensureDebugger(params.tabId);
      const { x, y } = await getElementCenter(params.tabId, params.backendDOMNodeId);
      await clickCenter(params.tabId, x, y, Boolean(params.doubleClick));
      return { x, y };
    }

    case "page.type": {
      await ensureDebugger(params.tabId);
      const { x, y } = await getElementCenter(params.tabId, params.backendDOMNodeId);
      await clickCenter(params.tabId, x, y, false);
      await chrome.debugger
        .sendCommand({ tabId: params.tabId }, "DOM.focus", { backendNodeId: params.backendDOMNodeId })
        .catch(() => {});

      if (params.clear) {
        await chrome.debugger.sendCommand({ tabId: params.tabId }, "Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "a",
          code: "KeyA",
          windowsVirtualKeyCode: 65,
          modifiers: 2,
        });
        await chrome.debugger.sendCommand({ tabId: params.tabId }, "Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "a",
          code: "KeyA",
          windowsVirtualKeyCode: 65,
          modifiers: 2,
        });
        await sendNamedKey(params.tabId, "Backspace");
      }

      await chrome.debugger.sendCommand({ tabId: params.tabId }, "Input.insertText", {
        text: params.text,
      });

      if (params.submit) {
        await sendNamedKey(params.tabId, "Enter");
      }
      return { ok: true };
    }

    case "page.pressKey": {
      await ensureDebugger(params.tabId);
      await sendNamedKey(params.tabId, params.key);
      return { ok: true };
    }

    case "page.scroll": {
      await ensureDebugger(params.tabId);
      const deltaY = params.direction === "up" ? -Math.abs(params.amount || 600) : Math.abs(params.amount || 600);
      await chrome.debugger.sendCommand({ tabId: params.tabId }, "Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: 400,
        y: 400,
        deltaX: 0,
        deltaY,
      });
      return { ok: true };
    }

    case "page.waitFor": {
      await ensureDebugger(params.tabId);
      const start = Date.now();
      const timeout = params.timeoutMs || 10000;
      if (!params.text) {
        await new Promise((r) => setTimeout(r, Math.min(timeout, 5000)));
        return { matched: true, elapsedMs: Date.now() - start };
      }
      while (Date.now() - start < timeout) {
        const evalRes = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Runtime.evaluate", {
          expression: `document.body && document.body.innerText.includes(${JSON.stringify(params.text)})`,
          returnByValue: true,
        });
        if (evalRes?.result?.value === true) {
          return { matched: true, elapsedMs: Date.now() - start };
        }
        await new Promise((r) => setTimeout(r, 350));
      }
      return { matched: false, elapsedMs: Date.now() - start };
    }

    case "page.screenshot": {
      await ensureDebugger(params.tabId);
      const { data } = await chrome.debugger.sendCommand(
        { tabId: params.tabId },
        "Page.captureScreenshot",
        { format: "png" }
      );
      return { dataBase64: data };
    }

    case "devtools.console": {
      await ensureDebugger(params.tabId);
      const logs = consoleBuffers.get(params.tabId) || [];
      const copy = [...logs];
      if (params.clear) consoleBuffers.set(params.tabId, []);
      return copy;
    }

    case "devtools.network": {
      await ensureDebugger(params.tabId);
      const reqs = networkBuffers.get(params.tabId) || [];
      return params.onlyErrors ? reqs.filter((r) => r.status >= 400) : reqs;
    }

    default:
      throw new Error(`Unsupported RPC method: ${method}`);
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  chrome.alarms.create("debchrome-reconnect", { periodInMinutes: 0.4 });
  await ensureOffscreenKeepalive();
  await connectHub();
});

chrome.runtime.onStartup.addListener(async () => {
  chrome.alarms.create("debchrome-reconnect", { periodInMinutes: 0.4 });
  await ensureOffscreenKeepalive();
  await connectHub();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "debchrome-reconnect") {
    connectHub();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "DEBCHROME_KEEPALIVE" || msg?.type === "DEBCHROME_RECONNECT") {
    connectHub().then(() => sendResponse({ connected: Boolean(socket && socket.readyState === WebSocket.OPEN) }));
    return true;
  }
  if (msg?.type === "DEBCHROME_STATUS") {
    getSettings().then((s) =>
      sendResponse({
        connected: Boolean(socket && socket.readyState === WebSocket.OPEN),
        paused: s.paused,
        hubWsUrl: s.hubWsUrl,
      })
    );
    return true;
  }
});

ensureOffscreenKeepalive().then(connectHub);
```

- [ ] **Step 3: Crear `extension/popup.html` y `extension/popup.js` con lista en vivo de agentes conectados y copiador MCP universal**

Crear `/home/alnar/Projects/MCP_DEBChrome/extension/popup.html`:

```html
<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <style>
      body {
        width: 350px;
        font-family: system-ui, -apple-system, sans-serif;
        margin: 14px;
        color: #111827;
      }
      h2 { margin: 0 0 8px; font-size: 15px; }
      h3 { margin: 12px 0 6px; font-size: 12px; text-transform: uppercase; color: #4b5563; }
      .status {
        padding: 6px 10px;
        border-radius: 6px;
        font-size: 12px;
        font-weight: 600;
        margin-bottom: 10px;
      }
      .ok { background: #dcfce7; color: #166534; }
      .warn { background: #fef3c7; color: #92400e; }
      .off { background: #f3f4f6; color: #374151; }
      label { display: block; font-size: 11px; font-weight: 600; margin-bottom: 3px; }
      input {
        width: 100%;
        box-sizing: border-box;
        padding: 6px 8px;
        margin-bottom: 8px;
        border: 1px solid #d1d5db;
        border-radius: 6px;
        font-family: monospace;
        font-size: 11px;
      }
      .row { display: flex; gap: 6px; margin-bottom: 6px; }
      button {
        flex: 1;
        padding: 6px 8px;
        border: 0;
        border-radius: 6px;
        cursor: pointer;
        font-weight: 600;
        font-size: 11px;
      }
      .primary { background: #4f46e5; color: white; }
      .secondary { background: #e5e7eb; color: #111827; }
      .copy-btn { background: #eef2ff; color: #3730a3; }
      .agents-list {
        background: #f9fafb;
        border: 1px solid #e5e7eb;
        border-radius: 6px;
        padding: 6px 8px;
        font-size: 11px;
        max-height: 95px;
        overflow-y: auto;
      }
      .agent-item { display: flex; justify-content: space-between; padding: 2px 0; }
      .muted { color: #6b7280; }
    </style>
  </head>
  <body>
    <h2>DEBChrome — Universal MCP</h2>
    <div id="statusBox" class="status off">Comprobando servidor MCP...</div>

    <h3>Conectar Cualquier Agente (1 clic)</h3>
    <div class="row">
      <button id="copyHttp" class="copy-btn">Copiar URL /mcp</button>
      <button id="copySse" class="copy-btn">Copiar URL /sse</button>
      <button id="copyStdio" class="copy-btn">Copiar Stdio</button>
    </div>

    <h3>Agentes Conectados Ahora</h3>
    <div id="agentsBox" class="agents-list muted">Ningún agente activo</div>

    <h3>Emparejamiento Local</h3>
    <label for="wsInput">Hub WebSocket</label>
    <input id="wsInput" type="text" value="ws://127.0.0.1:19222/ext" />
    <label for="tokenInput">Token (./bin/debchrome token)</label>
    <input id="tokenInput" type="password" placeholder="Token hex de 64 caracteres" />

    <div class="row">
      <button id="saveBtn" class="primary">Guardar y Conectar</button>
      <button id="pauseBtn" class="secondary">Pausar Agentes</button>
    </div>

    <script src="popup.js"></script>
  </body>
</html>
```

Crear `/home/alnar/Projects/MCP_DEBChrome/extension/popup.js`:

```javascript
const statusBox = document.getElementById("statusBox");
const agentsBox = document.getElementById("agentsBox");
const wsInput = document.getElementById("wsInput");
const tokenInput = document.getElementById("tokenInput");
const saveBtn = document.getElementById("saveBtn");
const pauseBtn = document.getElementById("pauseBtn");

function deriveHttpBase(wsUrl) {
  try {
    const u = new URL(wsUrl);
    return `http://${u.host}`;
  } catch {
    return "http://127.0.0.1:19222";
  }
}

async function copySnippet(btn, text) {
  await navigator.clipboard.writeText(text);
  const prev = btn.textContent;
  btn.textContent = "✓ Copiado";
  setTimeout(() => {
    btn.textContent = prev;
  }, 1200);
}

async function refreshAgents(httpBase) {
  try {
    const res = await fetch(`${httpBase}/agents`);
    const data = await res.json();
    const list = data.agents || [];
    if (list.length === 0) {
      agentsBox.innerHTML = '<span class="muted">0 agentes conectados en este instante</span>';
      return;
    }
    agentsBox.innerHTML = list
      .map(
        (a) =>
          `<div class="agent-item"><span><strong>${a.clientName}</strong> (${a.transport})</span><span class="muted">${a.assignedTabId ? "tab #" + a.assignedTabId : "idle"}</span></div>`
      )
      .join("");
  } catch {
    agentsBox.innerHTML = '<span class="muted">Servidor MCP local apagado</span>';
  }
}

async function refreshUi() {
  const stored = await chrome.storage.local.get({
    hubWsUrl: "ws://127.0.0.1:19222/ext",
    token: "",
    paused: false,
  });
  wsInput.value = stored.hubWsUrl;
  tokenInput.value = stored.token;
  pauseBtn.textContent = stored.paused ? "Reanudar Agentes" : "Pausar Agentes";

  const httpBase = deriveHttpBase(stored.hubWsUrl);
  const status = await chrome.runtime.sendMessage({ type: "DEBCHROME_STATUS" });

  if (stored.paused) {
    statusBox.className = "status warn";
    statusBox.textContent = "Pausado manualmente (debuggers desconectados)";
  } else if (status?.connected) {
    statusBox.className = "status ok";
    statusBox.textContent = `MCP Activo en ${httpBase}/mcp`;
  } else {
    statusBox.className = "status off";
    statusBox.textContent = "Desconectado (inicia Hub y verifica Token)";
  }

  await refreshAgents(httpBase);
}

document.getElementById("copyHttp").addEventListener("click", (e) => {
  const base = deriveHttpBase(wsInput.value);
  copySnippet(e.currentTarget, `${base}/mcp`);
});

document.getElementById("copySse").addEventListener("click", (e) => {
  const base = deriveHttpBase(wsInput.value);
  copySnippet(e.currentTarget, `${base}/sse`);
});

document.getElementById("copyStdio").addEventListener("click", (e) => {
  const snippet = JSON.stringify(
    {
      mcpServers: {
        debchrome: {
          command: "/home/alnar/Projects/MCP_DEBChrome/bin/debchrome",
          args: ["mcp"],
        },
      },
    },
    null,
    2
  );
  copySnippet(e.currentTarget, snippet);
});

saveBtn.addEventListener("click", async () => {
  await chrome.storage.local.set({
    hubWsUrl: wsInput.value.trim(),
    token: tokenInput.value.trim(),
    paused: false,
  });
  await chrome.runtime.sendMessage({ type: "DEBCHROME_RECONNECT" });
  setTimeout(refreshUi, 250);
});

pauseBtn.addEventListener("click", async () => {
  const { paused } = await chrome.storage.local.get({ paused: false });
  await chrome.storage.local.set({ paused: !paused });
  await chrome.runtime.sendMessage({ type: "DEBCHROME_RECONNECT" });
  setTimeout(refreshUi, 250);
});

refreshUi();
```

- [ ] **Step 4: Validar sintaxis JS de la extensión y hacer commit**

Run:
```bash
node --check /home/alnar/Projects/MCP_DEBChrome/extension/background.js
node --check /home/alnar/Projects/MCP_DEBChrome/extension/popup.js
node --check /home/alnar/Projects/MCP_DEBChrome/extension/offscreen.js
```
Expected: Código `0` sin errores.

```bash
git -C /home/alnar/Projects/MCP_DEBChrome add extension/
git -C /home/alnar/Projects/MCP_DEBChrome commit -m "feat(extension): add Chrome MV3 universal MCP popup with live agent monitor"
```

---

### Task 5: CLI Universal (`debchrome mcp`) e Inyector Extensible de Agentes (`scripts/sync-agents.mjs`)

**Files:**
- Create: `scripts/sync-agents.mjs`
- Create: `bin/debchrome`
- Test: `hub/test/sync-agents.test.ts`

**Interfaces:**
- Produces:
  - `injectGenericMcpConfig(targetPath: string, entry: Record<string, unknown>): void` (inyecta el MCP en cualquier archivo JSON estándar `mcpServers` de cualquier agente nuevo mediante `--target`)
  - `syncDetectedAgents({ homeDir, mcpUrl }): Array<{ agent: string; path: string; status: string }>`
  - `bin/debchrome mcp` (comando `stdio` universal que auto-inicia el Hub en segundo plano si está apagado y puentea `stdin/stdout` hacia `/mcp`)

- [ ] **Step 1: Escribir el test fallido en `hub/test/sync-agents.test.ts`**

```typescript
import { describe, it, expect } from "vitest";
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
    expect(parsed.mcpServers.existingTool.command).toBe("echo");
    expect(parsed.mcpServers.debchrome.url).toBe("http://127.0.0.1:19222/mcp");
  });

  it("auto-discovers and updates local agent configs non-destructively", () => {
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "debchrome-home-"));
    fs.mkdirSync(path.join(fakeHome, ".cursor"), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, ".cursor", "mcp.json"), "{}");

    const results = syncDetectedAgents({
      homeDir: fakeHome,
      mcpUrl: "http://127.0.0.1:19222/mcp",
    });

    expect(results.map((r) => r.agent)).toEqual(
      expect.arrayContaining(["antigravity", "claude-code", "opencode", "cursor"])
    );

    const cursorCfg = JSON.parse(fs.readFileSync(path.join(fakeHome, ".cursor", "mcp.json"), "utf8"));
    expect(cursorCfg.mcpServers.debchrome.url).toBe("http://127.0.0.1:19222/mcp");
  });
});
```

- [ ] **Step 2: Ejecutar el test y verificar que falla**

Run: `cd /home/alnar/Projects/MCP_DEBChrome/hub && npm test`  
Expected: FAIL (`Cannot find module '../../scripts/sync-agents.mjs'`).

- [ ] **Step 3: Implementar `scripts/sync-agents.mjs` y `bin/debchrome` (incluyendo el modo `debchrome mcp` auto-iniciable)**

Crear `/home/alnar/Projects/MCP_DEBChrome/scripts/sync-agents.mjs`:

```javascript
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

  // Core always-configured local CLI agents
  injectGenericMcpConfig(path.join(homeDir, ".gemini", "config", "mcp_config.json"), {
    url: mcpUrl,
  });
  results.push({
    agent: "antigravity",
    path: path.join(homeDir, ".gemini", "config", "mcp_config.json"),
    status: "updated",
  });

  injectGenericMcpConfig(path.join(homeDir, ".claude.json"), {
    type: "http",
    url: mcpUrl,
  });
  results.push({
    agent: "claude-code",
    path: path.join(homeDir, ".claude.json"),
    status: "updated",
  });

  const opencodePath = path.join(homeDir, ".config", "opencode", "opencode.json");
  const opencodeData = readJsonSafe(opencodePath);
  if (!opencodeData.$schema) opencodeData.$schema = "https://opencode.ai/config.json";
  opencodeData.mcp = opencodeData.mcp || {};
  opencodeData.mcp.debchrome = { type: "remote", url: mcpUrl, enabled: true };
  writeJsonAtomic(opencodePath, opencodeData);
  results.push({ agent: "opencode", path: opencodePath, status: "updated" });

  // Optional auto-discovered IDE/CLI MCP directories if present on the machine
  const optionalTargets = [
    { agent: "cursor", dir: path.join(homeDir, ".cursor"), file: "mcp.json" },
    { agent: "windsurf", dir: path.join(homeDir, ".codeium", "windsurf"), file: "mcp_config.json" },
  ];

  for (const item of optionalTargets) {
    if (fs.existsSync(item.dir)) {
      const fullPath = path.join(item.dir, item.file);
      injectGenericMcpConfig(fullPath, { url: mcpUrl });
      results.push({ agent: item.agent, path: fullPath, status: "updated" });
    }
  }

  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const targetIdx = args.indexOf("--target");
  const mcpUrl = process.env.DEBCHROME_MCP_URL || "http://127.0.0.1:19222/mcp";

  if (targetIdx !== -1 && args[targetIdx + 1]) {
    const targetFile = path.resolve(args[targetIdx + 1]);
    injectGenericMcpConfig(targetFile, { url: mcpUrl });
    console.log(`✓ Injected debchrome MCP into custom target: ${targetFile}`);
  } else {
    for (const r of syncDetectedAgents({ mcpUrl })) {
      console.log(`✓ ${r.agent}: ${r.path}`);
    }
  }
}
```

Crear `/home/alnar/Projects/MCP_DEBChrome/bin/debchrome`:

```bash
#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
PID_FILE="$ROOT_DIR/.debchrome.pid"
LOG_DIR="$ROOT_DIR/logs"
TOKEN_FILE="$ROOT_DIR/.debchrome-token"
PORT="${DEBCHROME_PORT:-19222}"

mkdir -p "$LOG_DIR"

ensure_built() {
  if [ ! -f "$ROOT_DIR/hub/dist/index.js" ]; then
    (cd "$ROOT_DIR/hub" && npm run build >&2)
  fi
}

start_hub_quiet() {
  if curl -sf "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    return 0
  fi
  ensure_built
  nohup node "$ROOT_DIR/hub/dist/index.js" >>"$LOG_DIR/hub.log" 2>&1 &
  echo $! >"$PID_FILE"
  for _ in $(seq 1 20); do
    if curl -sf "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.2
  done
}

case "${1:-status}" in
  mcp)
    # Transporte universal Stdio: auto-levanta el Hub en 2º plano si no está corriendo y puentea stdin/stdout
    start_hub_quiet
    exec node "$ROOT_DIR/hub/dist/stdio-proxy.js"
    ;;

  start)
    start_hub_quiet
    echo "✓ DEBChrome Universal MCP activo:"
    echo "  • Streamable HTTP : http://127.0.0.1:$PORT/mcp"
    echo "  • Legacy SSE      : http://127.0.0.1:$PORT/sse"
    echo "  • Stdio command   : $ROOT_DIR/bin/debchrome mcp"
    ;;

  stop)
    if [ -f "$PID_FILE" ]; then
      kill "$(cat "$PID_FILE")" 2>/dev/null || true
      rm -f "$PID_FILE"
      echo "✓ DEBChrome Hub detenido."
    else
      echo "No hay PID registrado."
    fi
    ;;

  status)
    curl -s "http://127.0.0.1:$PORT/health" || echo '{"ok":false,"reason":"Hub offline"}'
    echo ""
    ;;

  agents)
    curl -s "http://127.0.0.1:$PORT/agents" || echo '{"agents":[]}'
    echo ""
    ;;

  token)
    ensure_built
    node -e "import('$ROOT_DIR/hub/dist/token.js').then(m => console.log(m.ensureAuthToken('$TOKEN_FILE')))"
    ;;

  sync-agents)
    shift
    node "$ROOT_DIR/scripts/sync-agents.mjs" "$@"
    ;;

  install-service)
    ensure_built
    mkdir -p "$HOME/.config/systemd/user"
    cp "$ROOT_DIR/configs/debchrome-hub.service" "$HOME/.config/systemd/user/debchrome-hub.service"
    systemctl --user daemon-reload
    systemctl --user enable --now debchrome-hub.service
    echo "✓ Servicio systemd --user 'debchrome-hub.service' activo."
    ;;

  *)
    echo "Uso: $0 {mcp|start|stop|status|agents|token|sync-agents [--target file.json]|install-service}"
    exit 1
    ;;
esac
```

Dar permisos de ejecución:
```bash
chmod +x /home/alnar/Projects/MCP_DEBChrome/bin/debchrome /home/alnar/Projects/MCP_DEBChrome/scripts/sync-agents.mjs
```

- [ ] **Step 4: Ejecutar la suite completa de tests y hacer commit**

Run: `cd /home/alnar/Projects/MCP_DEBChrome/hub && npm test`  
Expected: PASS en las 4 suites (`security-and-token`, `bridge`, `universal-mcp`, `sync-agents`).

```bash
git -C /home/alnar/Projects/MCP_DEBChrome add scripts/sync-agents.mjs bin/debchrome hub/test/sync-agents.test.ts
git -C /home/alnar/Projects/MCP_DEBChrome commit -m "feat(cli): add universal debchrome mcp stdio auto-start and extensible agent sync"
```

---

### Task 6: Puesta en Marcha y Prueba con Cualquier Agente

- [ ] **Step 1: Iniciar el servidor MCP propio de la extensión y copiar el token de emparejamiento**

```bash
/home/alnar/Projects/MCP_DEBChrome/bin/debchrome start
/home/alnar/Projects/MCP_DEBChrome/bin/debchrome token
```

- [ ] **Step 2: Cargar la extensión en Google Chrome**

1. Abrir `chrome://extensions` en tu Chrome habitual → activar **Modo de desarrollador**.
2. Clic en **Cargar descomprimida** → seleccionar `/home/alnar/Projects/MCP_DEBChrome/extension`.
3. Abrir el icono de **DEBChrome** en la barra de extensiones, pegar el token y pulsar **Guardar y Conectar** (badge cambia a `MCP` en verde).

- [ ] **Step 3: Conectar cualquier agente existente o nuevo**

Desde el propio Popup de la extensión en Chrome (con los botones de 1 clic) o desde consola:
- **Agente moderno HTTP:** apuntar a `http://127.0.0.1:19222/mcp`
- **Agente / Orquestador SSE (Hermes, OpenClaw, n8n, etc.):** apuntar a `http://127.0.0.1:19222/sse`
- **Agente CLI / Desktop / SDK en Python o TS:** comando `/home/alnar/Projects/MCP_DEBChrome/bin/debchrome` con argumento `mcp`
- **O autoinyectar en los agentes locales instalados / en un archivo arbitrario:**
  ```bash
  /home/alnar/Projects/MCP_DEBChrome/bin/debchrome sync-agents
  # O hacia cualquier otro cliente MCP nuevo:
  /home/alnar/Projects/MCP_DEBChrome/bin/debchrome sync-agents --target /ruta/a/otro-agente/mcp.json
  ```

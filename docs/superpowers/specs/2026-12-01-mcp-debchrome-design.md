# Especificación de Diseño: MCP_DEBChrome (Extensión de Chrome con MCP Universal Propio)

**Fecha:** 2026-12-01  
**Ubicación del proyecto:** `/home/alnar/Projects/MCP_DEBChrome`  
**Estado:** Diseño validado (v2 — MCP Universal Agnóstico de Agente)

---

## 1. Objetivo

Construir una extensión de Google Chrome (**DEBChrome**, estilo *Claude in Chrome*) equipada con **su propio servidor MCP universal local**, capaz de conectar **cualquier agente de IA existente o futuro** —sin ninguna lista cerrada de clientes— al navegador Chrome real del usuario, operando sus sesiones iniciadas (WhatsApp Web, LinkedIn, Facebook, ClickUp, portales web) en segundo plano, sin robar foco y sin romperse ante cambios del DOM.

---

## 2. Principio de Universalidad ("Conectarse a Cualquier Agente")

El servidor MCP propio de la extensión **no contiene lógica acoplada a ningún agente específico**. Cualquier software que implemente el estándar abierto *Model Context Protocol* puede conectarse inmediatamente eligiendo cualquiera de los **3 transportes estándar** expuestos simultáneamente por `DEBChrome`:

| Transporte Estándar MCP | Endpoint / Comando | Qué agentes conecta |
| :--- | :--- | :--- |
| **1. Streamable HTTP** *(MCP 2025-03-26+)* | `http://127.0.0.1:19222/mcp` | Agentes modernos HTTP: Antigravity (`agy`), Claude Code, OpenCode, VS Code, Windsurf, agentes remotos/contenedores locales. |
| **2. HTTP + SSE** *(MCP 2024-11-05)* | `http://127.0.0.1:19222/sse` *(+ `POST /messages`)* | Agentes de orquestación y clientes SSE: Hermes Agent, OpenClaw, n8n, LangChain, CrewAI, Cline/Cursor SSE. |
| **3. Stdio Universal** *(Local CLI / SDK)* | `/home/alnar/Projects/MCP_DEBChrome/bin/debchrome mcp` | **Cualquier agente CLI, de escritorio o SDK propio** (Claude Desktop, Codex, Cursor, Zed, Goose, Continue, scripts Python/TS/Rust/Go). Si el Hub no está encendido cuando el agente ejecuta `debchrome mcp`, lo auto-inicia silenciosamente en segundo plano. |

### Identificación Automática de Agentes (`clientInfo`)
En el handshake estándar `initialize` de MCP, todo agente envía automáticamente su nombre y versión (`clientInfo: { name, version }`). El servidor MCP de `DEBChrome`:
1. Registra dinámicamente al agente en una tabla en memoria (`AgentSessionRegistry`) usando `mcpServer.server.oninitialized` y `getClientVersion()`.
2. Le asigna un contexto de pestaña independiente (`sessionTabId`) para que múltiples agentes distintos trabajen en paralelo sin pisarse pestañas ni referencias `ref`.
3. Muestra en tiempo real en el **Popup de la Extensión de Chrome** la lista de todos los agentes conectados en ese instante (`nombre`, `versión`, `transporte`, `pestaña asignada`), junto con botones de **1 clic para copiar** cualquiera de los 3 formatos universales y conectarlo en segundos a cualquier agente nuevo.

---

## 3. Restricciones Globales

- **Plataforma:** Linux (Omarchy / Arch Linux), Google Chrome `>= 144` (instalado: `158.x`) o Chromium `>= 144`, Node.js `>= 22` (instalado: `v26.13.1`).
- **Red local exclusiva:** Escucha únicamente en `127.0.0.1` (puerto por defecto `19222`, sin colisionar con `:9222`, `:9227` ni `:9861` de `MCP_SIMBAD`).
- **Cero selectores CSS quemados:** Ninguna herramienta depende de clases CSS fijas de sitios web; toda interacción usa referencias efímeras (`ref`: `e1`, `e2`...) resueltas contra `backendDOMNodeId` del Árbol de Accesibilidad (`Accessibility.getFullAXTree`).
- **Ejecución silenciosa en segundo plano:** Las pestañas de agentes se abren con `active: false` dentro del grupo `DEBChrome` (`purple`) y reciben eventos nativos CDP (`isTrusted: true`) sin mover el ratón físico ni cambiar la ventana activa.

---

## 4. Arquitectura del Sistema

```mermaid
flowchart LR
    subgraph AGENTS["Cualquier Agente MCP (Presente o Futuro)"]
        A1["Clientes Streamable HTTP\n(agy, claude, opencode, vscode...)"]
        A2["Clientes HTTP+SSE\n(Hermes, OpenClaw, n8n, LangChain...)"]
        A3["Clientes Stdio / SDKs\n(Cursor, Codex, Desktop, Python...)"]
    end

    A1 -- "POST/GET /mcp" --> HUB
    A2 -- "GET /sse + POST /messages" --> HUB
    A3 -- "debchrome mcp (stdio -> /mcp)" --> HUB

    HUB["Servidor MCP Propio DEBChrome\n(127.0.0.1:19222)\n• /mcp (Streamable HTTP)\n• /sse + /messages (SSE)\n• /agents + /health\n• /ext (WebSocket Bridge)"]

    HUB <-- "WS autenticado\n(Origin chrome-extension:// + Token)" --> EXT["Extensión Chrome MV3\n• Popup Centro de Conexión Universal\n• Offscreen Keep-Alive\n• chrome.debugger CDP 1.3"]
    EXT <-- "A11y Tree + Input CDP\n(isTrusted: true, active: false)" --> TABS["Chrome Real del Usuario\nGrupo: DEBChrome\n(WhatsApp Web, LinkedIn, Webs)"]
```

---

## 5. Componentes del Proyecto

1. **`extension/` (Chrome Extension — Manifest V3):**
   - `manifest.json`: Permisos `debugger`, `tabs`, `tabGroups`, `storage`, `offscreen`, `alarms` y `host_permissions: ["<all_urls>"]`.
   - `offscreen.html` + `offscreen.js`: Latido cada 20s para impedir la suspensión del Service Worker en MV3.
   - `background.js`: Conexión WebSocket persistente hacia `ws://127.0.0.1:19222/ext`, gestión del grupo `DEBChrome`, adjunto `chrome.debugger` (`CDP 1.3`), extracción de `Accessibility.getFullAXTree`, despacho de eventos `Input.*` y buffers de consola/red.
   - `popup.html` + `popup.js`: **Centro de Conexión MCP Universal** dentro de Chrome:
     - Estado del puente y botón global **Pausar Agentes**.
     - Lista en vivo de **Agentes Conectados** consultando `http://127.0.0.1:19222/agents`.
     - Copiador en 1 clic de los 3 conectores universales (`URL /mcp`, `URL /sse`, `JSON Stdio`) para pegar en cualquier agente.

2. **`hub/` (Servidor MCP Universal Triple-Transporte en TypeScript):**
   - `src/protocol.ts`: Configuración, tipos RPC/sesiones (`ConnectedAgentInfo`) y guardia de esquemas/dominios bloqueados.
   - `src/token.ts`: Creación y verificación en tiempo constante (`timingSafeEqual`) de `.debchrome-token` (`0600`).
   - `src/bridge.ts`: Servidor WebSocket `/ext` + aislamiento `ref -> backendDOMNodeId` por `tabId`.
   - `src/tools.ts`: Fábrica `createAgentMcpServer(bridge, config, onTabAssigned)` con las 13 herramientas MCP y `sessionTabId` aislado por cada cliente conectado.
   - `src/index.ts`: Servidor HTTP unificado con:
     - `POST/GET/DELETE /mcp` (`StreamableHTTPServerTransport`)
     - `GET /sse` + `POST /messages` (`SSEServerTransport`)
     - `GET /agents` (lista en tiempo real de agentes conectados vía `getClientVersion()`, con CORS restringido a `chrome-extension://` y localhost)
     - `GET /health`
   - `src/stdio-proxy.ts`: Puente `StdioServerTransport <-> StreamableHTTPClientTransport` invocado por `debchrome mcp`.

3. **`bin/debchrome` y `scripts/sync-agents.mjs`:**
   - `debchrome mcp`: Modo `stdio` universal (auto-levanta el Hub en segundo plano si está apagado y conecta por `stdin/stdout`).
   - `debchrome start | stop | status | agents | token | install-service`.
   - `debchrome sync-agents [--target <ruta-json>]`: Inyector opcional no destructivo que autodetecta clientes instalados en el sistema (`agy`, `claude`, `opencode`, `cursor`, `windsurf`) y además acepta `--target /ruta/a/cualquier/mcp.json` para inyectar el MCP en cualquier agente nuevo.

---

## 6. Catálogo de Herramientas del MCP Propio (13 Tools)

| Herramienta | Parámetros principales | Comportamiento |
| :--- | :--- | :--- |
| `tabs_list` | `onlyAgentGroup?: boolean` | Lista pestañas abiertas (`tabId`, `title`, `url`, `inAgentGroup`, `active`). |
| `tab_open` | `url: string`, `active?: boolean` (`false`) | Abre pestaña en segundo plano en el grupo `DEBChrome` y la asigna a la sesión del agente. |
| `tab_close` | `tabId?: number`, `force?: boolean` (`false`) | Cierra la pestaña protegiendo pestañas personales fuera del grupo si `force=false`. |
| `page_navigate` | `url: string`, `tabId?: number` | Navega la pestaña del agente a `url` esperando su carga. |
| `page_snapshot` | `tabId?: number`, `interactiveOnly?: boolean` (`false`) | Extrae el Árbol de Accesibilidad en vivo con referencias `[e1]`, `[e2]`... inmunes a cambios de clases CSS. |
| `page_click` | `ref: string`, `tabId?: number`, `doubleClick?: boolean` | Ejecuta clic real CDP (`Input.dispatchMouseEvent`) sobre el `backendDOMNodeId` de `ref`. |
| `page_type` | `ref: string`, `text: string`, `clear?: boolean`, `submit?: boolean`, `tabId?: number` | Enfoca e inserta texto con `Input.insertText` (compatible con React/Lexical en WhatsApp Web, LinkedIn y Facebook). |
| `page_press_key` | `key: string`, `tabId?: number` | Envía teclas especiales (`Enter`, `Escape`, `Tab`, `ArrowDown`, `PageDown`, `Backspace`). |
| `page_scroll` | `direction: "up" \| "down"`, `amount?: number` (`600`), `tabId?: number` | Desplaza la pestaña en segundo plano vía `mouseWheel` CDP. |
| `page_wait_for` | `text?: string`, `timeoutMs?: number` (`10000`), `tabId?: number` | Espera hasta que aparezca un texto en la página o se cumpla el tiempo. |
| `page_screenshot` | `tabId?: number` | Devuelve captura PNG de la pestaña como imagen MCP (`image/png`). |
| `console_logs` | `tabId?: number`, `clear?: boolean` | Devuelve logs y excepciones de consola capturados en esa pestaña. |
| `network_requests` | `tabId?: number`, `onlyErrors?: boolean` | Devuelve peticiones de red y códigos HTTP capturados en esa pestaña. |

---

## 7. Seguridad y Pruebas

- **Doble validación de origen y token:** `/ext` solo acepta conexiones `Origin: chrome-extension://*` con `.debchrome-token` válido (`timingSafeEqual`).
- **Bloqueo de dominios sensibles y esquemas internos:** Ni `chrome://` ni dominios bancarios (`DEBCHROME_BLOCKED_DOMAINS`) pueden abrirse o inspeccionarse.
- **Pruebas automatizadas (`vitest`):**
  1. Verificación de política de dominios/esquemas y token (`0600`).
  2. Multiplexación WebSocket y tabla `ref` aislada por `tabId`.
  3. Conexión real simultánea de un cliente **Streamable HTTP** y un cliente **SSE** al mismo servidor MCP verificando que ambos agentes aparecen registrados en `GET /agents` con sus propios `clientInfo.name`.
  4. Inyección genérica `--target` y autodetección no destructiva en `sync-agents.mjs`.

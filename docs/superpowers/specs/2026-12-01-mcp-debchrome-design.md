# Especificación de Diseño: MCP_DEBChrome (Extensión de Chrome Multi-Agente)

**Fecha:** 2026-12-01  
**Ubicación del proyecto:** `/home/alnar/Projects/MCP_DEBChrome`  
**Estado:** Diseño validado y listo para implementación

---

## 1. Objetivo

Construir el equivalente local y abierto a la extensión **Claude in Chrome**, pero **desacoplado de un único proveedor** para que múltiples agentes de IA (`agy` / Antigravity, `claude` / Claude Code, `opencode`, `codex` y clientes MCP futuros) puedan acceder **simultáneamente** al navegador Google Chrome real del usuario, reutilizando sus sesiones iniciadas (WhatsApp Web, LinkedIn, Facebook, ClickUp, portales web) en segundo plano sin robar el foco del escritorio ni romperse cuando cambian las clases CSS del DOM.

---

## 2. Restricciones Globales

- **Plataforma:** Linux (Omarchy / Arch Linux), Google Chrome `>= 144` (instalado: `158.x`) o Chromium `>= 144`, Node.js `>= 22` (instalado: `v26.13.1`).
- **Red y transporte:** Escucha exclusivamente en `127.0.0.1` (puerto por defecto `19222`, sin colisionar con `:9222`, `:9227` ni `:9861` de `MCP_SIMBAD`).
- **Estándar MCP:** Transporte primario **Streamable HTTP** (`http://127.0.0.1:19222/mcp`, especificación MCP `2025-03-26`), más adaptador opcional `stdio` (`hub/dist/stdio-proxy.js`) para clientes heredados.
- **Cero selectores fijos de sitio:** Ninguna herramienta depende de clases CSS quemadas de LinkedIn, WhatsApp o Facebook; toda interacción pasa por referencias efímeras (`ref`, p. ej. `e14`) mapeadas a `backendDOMNodeId` del Árbol de Accesibilidad (`Accessibility.getFullAXTree`).
- **Trabajo en segundo plano:** Las pestañas creadas o controladas por agentes usan `active: false` por defecto dentro del grupo de pestañas `DEBChrome` (color `purple`) y disparan eventos CDP nativos (`isTrusted: true`) sin mover el cursor del sistema operativo ni activar la ventana de Chrome.

---

## 3. Arquitectura del Sistema

```mermaid
flowchart LR
    AGY["Antigravity (agy)"] -- "HTTP /mcp" --> HUB["Hub MCP Central\n(Node + TypeScript\n127.0.0.1:19222)"]
    CLAUDE["Claude Code"] -- "HTTP /mcp" --> HUB
    OPENCODE["OpenCode"] -- "HTTP /mcp" --> HUB
    FUTURE["Otros Agentes"] -- "HTTP o stdio-proxy" --> HUB

    HUB <-- "WebSocket JSON-RPC\nws://127.0.0.1:19222/ext\n(Bearer Token)" --> EXT["Extensión Chrome MV3\n(Service Worker + Offscreen)"]
    EXT <-- "chrome.debugger (CDP 1.3)\nchrome.tabs / tabGroups" --> TABS["Pestañas Chrome Real\nGrupo: DEBChrome\n(WhatsApp, LinkedIn, Webs)"]
```

### Componentes y Responsabilidades

1. **`extension/` (Chrome Extension — Manifest V3):**
   - `manifest.json`: Declara permisos `debugger`, `tabs`, `tabGroups`, `storage`, `offscreen`, `alarms` y `host_permissions: ["<all_urls>"]`.
   - `offscreen.html` + `offscreen.js`: Mantiene un latido periódico (`every 20s`) hacia el Service Worker para evitar que Chrome suspenda la conexión WebSocket a los 30 segundos de inactividad.
   - `background.js`:
     - Mantiene el cliente WebSocket hacia `ws://127.0.0.1:19222/ext` autenticado con el token configurado en `chrome.storage.local`.
     - Gestiona el grupo de pestañas `DEBChrome`, adjunta `chrome.debugger` bajo demanda (`CDP 1.3`), captura logs de consola/red por pestaña en buffers circulares y ejecuta comandos enviados por el Hub.
     - Valida que ninguna URL pertenezca a esquemas prohibidos (`chrome://`, `chrome-extension://`, `file://`, `about:`) ni a dominios bloqueados antes de adjuntar el depurador.
   - `popup.html` + `popup.js`: Interfaz ligera en la barra de Chrome para pegar el token la primera vez, ver estado de conexión (`Conectado / Pausado / Desconectado`), pausar el acceso de todos los agentes con un clic (`paused: true`) y editar dominios bloqueados.

2. **`hub/` (Servidor Multiplexor MCP en TypeScript):**
   - `src/protocol.ts`: Tipos compartidos JSON-RPC entre Hub y Extensión, códigos de error y configuración de entorno.
   - `src/token.ts`: Genera y lee `/home/alnar/Projects/MCP_DEBChrome/.debchrome-token` (`chmod 600`, 32 bytes hex).
   - `src/bridge.ts`: Servidor WebSocket (`/ext`) que valida el token de la extensión, correlaciona peticiones concurrentes mediante `requestId` con timeouts (`25000 ms`) y mantiene el mapa `ref -> { tabId, backendDOMNodeId }` por pestaña.
   - `src/tools.ts`: Definición y validación (`zod`) de las 13 herramientas MCP expuestas a los agentes, incluyendo aislamiento por `tabId` para que dos agentes operando a la vez nunca colisionen de pestaña.
   - `src/index.ts`: Servidor HTTP en `127.0.0.1:19222` con `/health`, `/mcp` (`StreamableHTTPServerTransport` por sesión MCP) y upgrade WebSocket en `/ext`.
   - `src/stdio-proxy.ts`: Puente ligero `Stdio <-> Streamable HTTP` para cualquier agente futuro que solo admita `command` + `args`.

3. **`scripts/sync-agents.mjs` y `bin/debchrome`:**
   - Sincroniza de forma idempotente (sin borrar otros MCPs existentes como `simbad` o `figma`) la entrada `debchrome` en:
     - Antigravity: `/home/alnar/.gemini/config/mcp_config.json`
     - Claude Code: `/home/alnar/.claude.json`
     - OpenCode: `/home/alnar/.config/opencode/opencode.json`
   - Controla el ciclo de vida del Hub (`start`, `stop`, `status`, `token`, `install-service`, `sync-agents`).

---

## 4. Aislamiento Multi-Agente y Gestión de Pestañas

Para evitar el fallo clásico donde dos agentes pisan la misma pestaña activa:
- Cada sesión MCP (`sessionId` en `StreamableHTTPServerTransport`) recuerda su `defaultTabId` propio.
- Si el agente A (`agy`) llama a `tab_open("https://www.linkedin.com/feed/")` obtiene `tabId: 101` (en segundo plano, dentro del grupo `DEBChrome`), y si al mismo tiempo el agente B (`opencode`) opera `web.whatsapp.com` en `tabId: 102`, cada sesión recuerda su pestaña por defecto y también puede pasar `tabId` explícito en cualquier herramienta.
- Las pestañas fuera del grupo `DEBChrome` pueden listarse y leerse si el usuario lo pide pasando su `tabId` explícito (por ejemplo, una pestaña ya abierta de WhatsApp Web), siempre que su dominio no esté en la lista bloqueada, pero `tab_close` solo permite cerrar pestañas creadas/agrupadas en `DEBChrome` salvo confirmación explícita (`force: true`).

---

## 5. Catálogo de Herramientas MCP (13 Tools)

| Herramienta | Parámetros principales | Comportamiento |
| :--- | :--- | :--- |
| `tabs_list` | `onlyAgentGroup?: boolean` | Lista pestañas abiertas (`tabId`, `title`, `url`, `inAgentGroup`, `active`). |
| `tab_open` | `url: string`, `active?: boolean` (`false`) | Crea pestaña en el grupo `DEBChrome` en segundo plano y espera carga inicial. |
| `tab_close` | `tabId: number`, `force?: boolean` (`false`) | Desacopla debugger y cierra la pestaña (protege pestañas personales si `force=false`). |
| `page_navigate` | `url: string`, `tabId?: number` | Navega la pestaña indicada (o la pestaña por defecto de esa sesión MCP) a `url`. |
| `page_snapshot` | `tabId?: number`, `interactiveOnly?: boolean` (`false`) | Extrae el Árbol de Accesibilidad (`Accessibility.getFullAXTree`), asigna `ref` (`e1`, `e2`...) ligados a `backendDOMNodeId` y devuelve texto compacto listo para LLM. |
| `page_click` | `ref: string`, `tabId?: number`, `doubleClick?: boolean` | Hace `DOM.scrollIntoViewIfNeeded` + `DOM.getBoxModel` sobre el `backendDOMNodeId` y envía `Input.dispatchMouseEvent` real (`mousePressed` + `mouseReleased`). |
| `page_type` | `ref: string`, `text: string`, `clear?: boolean` (`false`), `submit?: boolean` (`false`), `tabId?: number` | Enfoca el nodo (`DOM.focus` + clic real), borra si `clear=true` (`Ctrl+A` + `Backspace`), inserta texto vía `Input.insertText` (compatible con React/Lexical en LinkedIn y WhatsApp Web) y pulsa `Enter` si `submit=true`. |
| `page_press_key` | `key: string`, `tabId?: number` | Envía combinación o tecla (`Enter`, `Escape`, `Tab`, `PageDown`, `ArrowDown`) vía `Input.dispatchKeyEvent`. |
| `page_scroll` | `direction: "up" \| "down"`, `amount?: number` (`600`), `tabId?: number` | Desplaza la vista mediante rueda CDP (`Input.dispatchMouseEvent` tipo `mouseWheel`) sin robar foco. |
| `page_wait_for` | `text?: string`, `timeoutMs?: number` (`10000`), `tabId?: number` | Espera hasta que el texto aparezca en el árbol/documento o transcurra el tiempo indicado. |
| `page_screenshot` | `tabId?: number`, `fullPage?: boolean` (`false`) | Captura PNG en base64 vía `Page.captureScreenshot` y la retorna como contenido `image/png` MCP. |
| `console_logs` | `tabId?: number`, `clear?: boolean` (`false`) | Devuelve los últimos mensajes/errores capturados por `Runtime.consoleAPICalled` y `Log.entryAdded`. |
| `network_requests` | `tabId?: number`, `onlyErrors?: boolean` (`false`) | Devuelve peticiones recientes (`method`, `url`, `status`, `type`) capturadas por `Network.*`. |

---

## 6. Manejo de Errores y Seguridad

1. **Autenticación local (`Bearer` / query token WS):**
   - El Hub rechaza cualquier conexión WebSocket en `/ext` cuyo token no coincida en tiempo constante (`crypto.timingSafeEqual`) con `.debchrome-token`, y rechaza orígenes `Origin` que no empiecen por `chrome-extension://`. Ninguna página web maliciosa abierta en el navegador puede conectarse al puente de extensión.
2. **Interruptor físico en Chrome (`Pause`):**
   - Si el usuario activa *Pausar agentes* en el popup de la extensión, `background.js` desacopla inmediatamente todos los `chrome.debugger` activos y responde `ERR_EXTENSION_PAUSED` hasta que el usuario lo reactive.
3. **Dominios y esquemas bloqueados:**
   - Bloqueo en doble capa (Hub y Extensión) de `chrome://`, `chrome-extension://`, `edge://`, `about:`, `file://` y cualquier dominio en `DEBCHROME_BLOCKED_DOMAINS` (bancos, SUNAT, `accounts.google.com` por defecto).
4. **Referencias obsoletas (`Stale Ref`):**
   - Si la página re-renderiza y un `backendDOMNodeId` ya no existe al llamar `page_click` o `page_type`, el Hub devuelve un mensaje claro indicando al agente: `"Elemento ref=e14 ya no está en el DOM; ejecuta page_snapshot nuevamente"`.

---

## 7. Estrategia de Verificación

1. **Tests unitarios y de integración en `hub/` (`vitest`):**
   - Autenticación del puente WebSocket (rechazo de token inválido y de origen web no-extensión).
   - Multiplexación concurrente (dos clientes MCP simulados operando `tabId` distintos sin colisión de estado ni de mapa `ref`).
   - Bloqueo de URLs prohibidas y dominios bancarios.
   - Fusión idempotente de configuraciones JSON en `sync-agents.mjs`.
2. **Prueba E2E real en Chrome:**
   - Cargar `extension/` descomprimida en `chrome://extensions`, emparejar token con `./bin/debchrome token`, verificar `/health` con `"extensionConnected": true`, y probar desde `agy` / `claude` / `opencode`:
     1. `tab_open` en segundo plano sin perder foco de la terminal.
     2. `page_snapshot` + lectura/interacción en `web.whatsapp.com` y `linkedin.com`.

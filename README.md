# MCP_DEBChrome 🌐🔌

Extensión de Google Chrome (**Manifest V3**, estilo *Claude in Chrome*) equipada con **su propio servidor MCP universal local**, diseñada para que **cualquier agente de IA existente o futuro** pueda conectarse y operar tu navegador Chrome real en segundo plano, reutilizando tus sesiones iniciadas (WhatsApp Web, LinkedIn, Facebook, ClickUp, portales web) sin colisiones ni bloqueos.

---

## Conectividad 100 % Universal (Cualquier Agente vía MCP Propio)

El servidor MCP integrado en `DEBChrome` no está atado a ningún cliente en particular: expone **simultáneamente los 3 transportes del estándar Model Context Protocol**, por lo que cualquier agente del ecosistema puede conectarse sin adaptadores externos:

| Transporte Estándar MCP | Cómo conectar cualquier agente | Ejemplos compatibles |
| :--- | :--- | :--- |
| **1. Streamable HTTP** | `http://127.0.0.1:19222/mcp` | Antigravity (`agy`), Claude Code, OpenCode, VS Code, Windsurf, agentes modernos HTTP. |
| **2. HTTP + SSE** | `http://127.0.0.1:19222/sse` | Hermes Agent, OpenClaw, n8n, LangChain, CrewAI, Cline/Cursor SSE. |
| **3. Stdio Universal** | `/home/alnar/Projects/MCP_DEBChrome/bin/debchrome mcp` | Claude Desktop, Codex, Cursor, Zed, Goose, Continue y cualquier script/SDK propio en Python, TS, Go o Rust *(auto-levanta el Hub si está apagado)*. |

Además, directamente desde el **Popup de la extensión en Chrome** puedes:
- **Copiar en 1 clic** cualquiera de los 3 conectores universales para pegarlo en un agente nuevo.
- **Ver en vivo qué agentes están conectados ahora mismo** (identificados automáticamente por el handshake estándar `clientInfo` de MCP) y qué pestaña tiene asignada cada uno.
- **Pausar/Reanudar** el acceso de todos los agentes al instante.

---

## Ventajas Clave

- **En segundo plano sin robarte el foco:** Abre y controla pestañas con `active: false` agrupadas en `DEBChrome` (`purple`), disparando clics y escritura reales vía Chrome DevTools Protocol (`isTrusted: true`, compatibles con React en LinkedIn y Lexical en WhatsApp Web y Facebook) sin mover tu cursor físico.
- **Inmune a cambios de DOM:** `page_snapshot` extrae en vivo el **Árbol de Accesibilidad** (`[e1] button "Comentar"`) asociado al `backendDOMNodeId`, sin selectores CSS quemados que se rompan cuando cambian las webs.
- **Aislamiento multi-agente:** Varios agentes distintos pueden operar distintas pestañas al mismo tiempo sin sobrescribirse referencias ni pestañas activas.

---

## Estructura de Documentación y Configuración

| Ruta | Propósito |
| :--- | :--- |
| [`configs/universal-mcp.json`](./configs/universal-mcp.json) | **Las 3 plantillas MCP universales** (Streamable HTTP, SSE y Stdio) listas para cualquier agente. |
| [`docs/superpowers/specs/2026-12-01-mcp-debchrome-design.md`](./docs/superpowers/specs/2026-12-01-mcp-debchrome-design.md) | **Especificación de Diseño (v2)**: arquitectura triple-transporte, registro dinámico `clientInfo`, las 13 tools MCP y modelo de seguridad. |
| [`docs/superpowers/plans/2026-12-01-mcp-debchrome-implementation.md`](./docs/superpowers/plans/2026-12-01-mcp-debchrome-implementation.md) | **Guía y Plan de Implementación paso a paso**: código completo del servidor MCP, la extensión MV3, tests automatizados y CLI. |
| [`configs/debchrome-hub.service`](./configs/debchrome-hub.service) | Servicio `systemd --user` para dejar el servidor MCP corriendo automáticamente al iniciar sesión. |
| [`configs/examples/`](./configs/examples/) | Ejemplos concretos para `agy`, `claude` y `opencode`. |
| [`.env.example`](./.env.example) | Variables opcionales de puerto, grupo de pestañas y lista de dominios bloqueados. |

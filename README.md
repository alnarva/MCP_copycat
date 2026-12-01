# MCP_DEBChrome 🌐🔌

Equivalente abierto y local a **Claude in Chrome**, diseñado como **extensión de Chrome (Manifest V3) + Hub MCP multiplexado** para que **todos tus agentes** (`agy` / Antigravity, `claude` / Claude Code, `opencode`, `codex` y posteriores) puedan operar simultáneamente tu navegador Chrome real en segundo plano, reutilizando tus sesiones ya iniciadas (WhatsApp Web, LinkedIn, Facebook, ClickUp, etc.).

---

## ¿Por qué esta arquitectura?

- **Multi-agente real sin bloqueos:** Todos los agentes se conectan por **MCP Streamable HTTP** (`http://127.0.0.1:19222/mcp`) a un único Hub local, y cada sesión tiene su propio aislamiento de pestaña dentro del grupo `DEBChrome`.
- **En segundo plano sin robarte el foco:** Abre y opera pestañas con `active: false` disparando eventos nativos de Chrome DevTools Protocol (`isTrusted: true`, compatibles con React en LinkedIn y editores Lexical en WhatsApp Web y Facebook) sin mover tu ratón ni cambiar tu ventana activa.
- **No se rompe cuando cambia el DOM:** En lugar de selectores CSS fijos, extrae en vivo el **Árbol de Accesibilidad** (`page_snapshot` → `[e1] button "Comentar"`) ligado al `backendDOMNodeId` real.
- **Seguro y bajo tu control:** Emparejamiento por token local (`.debchrome-token`), bloqueo de esquemas internos (`chrome://`, `file://`) y dominios sensibles (bancos, SUNAT, `accounts.google.com`), más botón **Pausar Agentes** en el icono de Chrome.

---

## Estructura de Documentación y Configuración

| Ruta | Propósito |
| :--- | :--- |
| [`docs/superpowers/specs/2026-12-01-mcp-debchrome-design.md`](./docs/superpowers/specs/2026-12-01-mcp-debchrome-design.md) | **Especificación de Diseño**: arquitectura, flujo de datos, catálogo de las 13 tools MCP y modelo de seguridad. |
| [`docs/superpowers/plans/2026-12-01-mcp-debchrome-implementation.md`](./docs/superpowers/plans/2026-12-01-mcp-debchrome-implementation.md) | **Guía y Plan de Implementación paso a paso**: código completo listo para construir el Hub, la Extensión MV3, tests y CLI. |
| [`configs/agy.mcp_config.json`](./configs/agy.mcp_config.json) | Configuración MCP para **Antigravity (`agy`)** (`~/.gemini/config/mcp_config.json`). |
| [`configs/claude.mcp.json`](./configs/claude.mcp.json) | Configuración MCP HTTP para **Claude Code** (`~/.claude.json`). |
| [`configs/opencode.json`](./configs/opencode.json) | Configuración MCP remota para **OpenCode** (`~/.config/opencode/opencode.json`). |
| [`configs/stdio-fallback.mcp.json`](./configs/stdio-fallback.mcp.json) | Configuración alternativa `stdio` para clientes futuros que no soporten HTTP directo. |
| [`configs/debchrome-hub.service`](./configs/debchrome-hub.service) | Servicio `systemd --user` para iniciar el Hub automáticamente al entrar en sesión. |
| [`.env.example`](./.env.example) | Variables opcionales de puerto, nombre/color de grupo de pestañas y dominios bloqueados. |

---

## Flujo Rápido de Puesta en Marcha (una vez ejecutado el plan)

1. **Compilar e iniciar el Hub (manual o servicio automático):**
   ```bash
   ./bin/debchrome start
   # O para dejarlo permanente al iniciar sesión:
   ./bin/debchrome install-service
   ```
2. **Cargar la extensión en Chrome:**
   - Ir a `chrome://extensions` → activar **Modo de desarrollador** → **Cargar descomprimida** → elegir `/home/alnar/Projects/MCP_DEBChrome/extension`.
   - Copiar el token con `./bin/debchrome token` y pegarlo en el icono de **DEBChrome** en Chrome (badge pasará a `ON`).
3. **Conectar todos tus agentes con un comando:**
   ```bash
   ./bin/debchrome sync-agents
   ```
   Esto inyecta `debchrome` sin borrar tus otros MCPs en Antigravity, Claude Code y OpenCode.

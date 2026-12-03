<p align="center"><img src="extension/icons/logo.svg" width="128" alt="Copycat, el gatito verde"></p>

# Copycat 🐱 — Universal Chrome Extension + MCP Server

> Proyecto `DEBChrome`. El comando (`debchrome`) y el nombre del servidor MCP (`debchrome`) se mantienen para no romper la configuración de los agentes.

**El equivalente abierto y universal a "Claude in Chrome", listo para conectar a *cualquier* agente de IA.**

`DEBChrome` combina una **extensión ligera de Google Chrome (Manifest V3)** con **su propio servidor MCP universal local** (cero dependencias externas de `npm`). Permite que múltiples agentes de IA operen **simultáneamente** tu navegador Chrome real en segundo plano —reutilizando tus sesiones ya iniciadas como WhatsApp Web, LinkedIn, Facebook, ClickUp o portales internos— sin mover tu ratón, sin robarte el foco y sin romperse cuando cambian las clases CSS del DOM.


## Skills de escritura y publicación

La carpeta [`skills/`](skills/) contiene las reglas de estilo y el procedimiento para publicar. El MCP las sirve con `skills_list` y `skill_read`, así que cualquier agente las carga antes de escribir:

| Skill | Para qué |
|---|---|
| [`publicar-linkedin`](skills/publicar-linkedin/SKILL.md) | Cómo leer, comentar, publicar y enviar mensajes en LinkedIn con Copycat, comentando sobre la marcha y sin repetir posts |
| [`estilo-alfredonarvaez`](skills/estilo-alfredonarvaez/SKILL.md) | Voz de la cuenta personal de LinkedIn |
| [`estilo-sistad`](skills/estilo-sistad/SKILL.md) | Voz de la página de empresa sistad.pe |

---

## Características Principales

- **100 % Agnóstico de Agente (Triple Transporte MCP):** Expone a la vez **Streamable HTTP (`/mcp`)**, **HTTP + SSE (`/sse`)** y **Stdio (`debchrome mcp`)**. Cualquier agente presente o futuro se conecta directo sin adaptadores.
- **Multi-Agente Real en Paralelo:** Varios agentes distintos pueden navegar al mismo tiempo; cada sesión MCP recibe su propio aislamiento de pestaña dentro del grupo morado `DEBChrome` y aparece en vivo en el Popup de la extensión.
- **Segundo Plano Real (`active: false` + `isTrusted: true`):** Usa `chrome.debugger` (CDP `1.3`) para enviar eventos nativos de ratón y teclado (`Input.dispatchMouseEvent` / `Input.insertText`), compatibles con editores React y Lexical (WhatsApp Web, LinkedIn, Facebook) sin cambiar tu ventana activa.
- **Inmune a Cambios del DOM:** En lugar de selectores CSS frágiles, `page_snapshot` extrae en vivo el **Árbol de Accesibilidad** (`[e1] button "Comentar"`) enlazado al nodo nativo `backendDOMNodeId`.
- **Cero Dependencias Externas:** Escrito íntegramente sobre APIs nativas de Node.js `>= 22`. Sin descargas pesadas de `node_modules` ni riesgos de cadena de suministro.
- **Seguridad Integrada:** Token local (`chmod 600`), validación estricta de origen `chrome-extension://`, bloqueo de esquemas internos (`chrome://`, `file://`) y dominios bancarios configurables, más botón físico **Pausar Agentes** en Chrome.

---

## Arquitectura

```mermaid
flowchart LR
    subgraph AGENTS["Cualquier Agente IA (Presente o Futuro)"]
        H["Streamable HTTP\n(Antigravity, Claude Code,\nOpenCode, Cursor, VS Code...)"]
        S["HTTP + SSE\n(Hermes, OpenClaw,\nn8n, LangChain...)"]
        C["Stdio CLI / SDK\n(Claude Desktop, Codex,\nZed, Python/TS SDKs...)"]
    end

    H -- "http://127.0.0.1:19222/mcp" --> HUB
    S -- "http://127.0.0.1:19222/sse" --> HUB
    C -- "debchrome mcp" --> HUB

    HUB["DEBChrome MCP Hub\n(Node.js >= 22, 0 deps)\n127.0.0.1:19222"]
    HUB <-- "WebSocket RFC 6455\n/ext (Token + Origin Guard)" --> EXT["Extensión Chrome MV3\n• Popup Monitor de Agentes\n• Offscreen Keep-Alive\n• chrome.debugger CDP 1.3"]
    EXT <-- "A11y Tree + CDP Input\n(segundo plano)" --> CHROME["Tu Chrome Real\nGrupo: DEBChrome"]
```

---

## Instalación Rápida (3 Pasos)

> Para instrucciones detalladas por sistema operativo y recetas para cada agente IA, consulta **[INSTALL.md](./INSTALL.md)**.  
> Si eres un agente IA instalando este repositorio automáticamente, lee **[AGENTS.md](./AGENTS.md)**.

### 1. Instalar y arrancar el servidor MCP
Requiere **Node.js >= 22** y **Google Chrome / Chromium / Brave**.

```bash
git clone https://github.com/alnarva/MCP_copycat.git MCP_DEBChrome
cd MCP_DEBChrome
./install.sh
debchrome start
```
*(Asegúrate de que `~/.local/bin` esté en tu `PATH`, o usa `./bin/debchrome`).*

### 2. Cargar la extensión en Chrome
1. Abre **`chrome://extensions`** en tu navegador Chrome habitual.
2. Activa **Modo de desarrollador** (esquina superior derecha).
3. Haz clic en **Cargar descomprimida** (*Load unpacked*) y selecciona la carpeta **`extension/`** de este repositorio.
4. Haz clic en el icono de **DEBChrome** en la barra de extensiones, pega el token mostrado por `./install.sh` (o ejecuta `debchrome token`) y pulsa **Guardar y Conectar**. El indicador pasará a **`MCP`** en verde.

### 3. Conectar cualquier Agente IA

Puedes copiar el conector en **1 clic** desde el propio Popup de la extensión en Chrome, autodetectar tus agentes instalados:

```bash
debchrome sync-agents
```

o usar cualquiera de las **3 entradas universales** en la configuración MCP de cualquier agente:

| Tipo de Agente | Configuración Universal |
| :--- | :--- |
| **Streamable HTTP** *(modernos)* | URL: `http://127.0.0.1:19222/mcp` |
| **HTTP + SSE** *(workflows / legacy)* | URL: `http://127.0.0.1:19222/sse` |
| **Stdio** *(cualquier CLI / Desktop / SDK)* | Comando: `debchrome` con argumentos `["mcp"]` *(auto-levanta el Hub si está apagado)* |

---

## Herramientas MCP (27)

Incluye todas las capacidades de la extensión Claude in Chrome, reimplementadas y optimizadas. La columna de la derecha indica la herramienta equivalente.

| Herramienta | Qué hace | Equivale a |
| :--- | :--- | :--- |
| `tabs_list` · `tab_open` · `tab_close` | Pestañas en segundo plano dentro del grupo Copycat; protege tus pestañas personales | `tabs_context_mcp` · `tabs_create_mcp` · `tabs_close_mcp` |
| `browsers_list` · `browser_select` | Varios navegadores a la vez (Chrome, Brave…) | `list_connected_browsers` · `select_browser` |
| `page_navigate` | URL, `back`, `forward` o `reload` | `navigate` |
| `page_snapshot` | Árbol de accesibilidad ligero: sin cabecera ni barras laterales, `withinRef` (un post), `query`, `maxElements` | `read_page` |
| `page_find` | Búsqueda por palabras (español o inglés), con ranking, contexto del post y aviso de "fuera de pantalla"; no usa LLM | `find` |
| `page_text` | Texto limpio del contenido principal o de un post (`withinRef`), sin contadores ni líneas repetidas | `get_page_text` |
| `page_click` | Clic nativo por `ref` o coordenadas, botón derecho y central, doble o triple clic, modificadores; si una barra fija tapa el elemento, hace clic por el DOM | `computer` (click) |
| `page_hover` · `page_drag` | Pasar el ratón por encima y arrastrar | `computer` (hover, drag) |
| `page_type` · `page_press_key` | Texto nativo; atajos (`ctrl+a`, `shift+Tab`) y secuencias de teclas | `computer` (type, key) |
| `page_scroll` | Desplazamiento en cuatro direcciones, hasta un `ref` o dentro de un área; informa la posición y si llegó al final | `computer` (scroll) |
| `page_screenshot` | Captura de la página, de un elemento o de una región; JPEG con ancho máximo para ahorrar tokens; `saveTo` la guarda en un archivo | `computer` (screenshot, zoom) |
| `page_set_value` | Rellena select, checkbox, radio, switch, input y contenteditable | `form_input` |
| `page_evaluate` | Ejecuta JavaScript en la página (permite `await`; `el` cuando se pasa `ref`) | `javascript_tool` |
| `page_upload` | Adjunta archivos locales, incluidas capturas guardadas con `saveTo` | `file_upload` · `upload_image` |
| `page_viewport` | Simula el tamaño de pantalla solo en esa pestaña, sin redimensionar tu ventana | `resize_window` |
| `page_record` | Graba GIF animados de lo que hace el agente (codificador propio, sin dependencias) | `gif_creator` |
| `page_wait_for` | Espera a que aparezca un texto | `computer` (wait) |
| `console_logs` · `network_requests` | Consola, excepciones y red (método, estado, fallos), con filtros | `read_console_messages` · `read_network_requests` |
| `batch` | Ejecuta varias acciones en una sola llamada; `onlyLast` devuelve solo el último resultado | `browser_batch` |
| `skills_list` · `skill_read` | Skills de estilo y publicación servidas por el propio MCP | — |

--- | :--- |
| `tabs_list` | Lista las pestañas abiertas (`tabId`, título, URL y si pertenecen al grupo `DEBChrome`). |
| `tab_open` | Abre una pestaña en segundo plano (`active: false`) dentro del grupo `DEBChrome` y la asigna a la sesión del agente. |
| `tab_close` | Cierra una pestaña del grupo (protege tus pestañas personales salvo `force: true`). |
| `page_navigate` | Navega la pestaña del agente a una nueva URL y espera su carga. |
| `page_snapshot` | Extrae el Árbol de Accesibilidad en vivo con referencias `[e1]`, `[e2]`... inmunes a cambios de clases CSS. |
| `page_click` | Hace clic nativo CDP (`isTrusted: true`) sobre un `ref` de `page_snapshot` sin mover tu ratón físico. |
| `page_type` | Enfoca un `ref` e inserta texto vía `Input.insertText` (compatible con WhatsApp Web, LinkedIn, Facebook y apps React). |
| `page_press_key` | Envía teclas nativas (`Enter`, `Escape`, `Tab`, `ArrowDown`, `PageDown`, `Backspace`). |
| `page_scroll` | Desplaza la página arriba/abajo en segundo plano mediante eventos CDP `mouseWheel`. |
| `page_wait_for` | Espera a que aparezca un texto determinado en la página o transcurra un tiempo. |
| `page_screenshot` | Devuelve captura PNG de la pestaña como bloque de imagen MCP (`image/png`). |
| `console_logs` | Devuelve mensajes y errores de consola capturados en tiempo real (diagnóstico DevTools). |
| `network_requests` | Devuelve peticiones HTTP/XHR/Fetch recientes y sus códigos de estado. |

---

## Comandos del CLI (`debchrome`)

```bash
debchrome start                              # Inicia el Hub MCP en segundo plano (127.0.0.1:19222)
debchrome stop                               # Detiene el Hub MCP
debchrome status                             # Verifica salud y si la extensión de Chrome está conectada
debchrome agents                             # Muestra en JSON los agentes conectados en este instante
debchrome token                              # Muestra el token local de emparejamiento
debchrome mcp                                # Modo Stdio universal (auto-inicia el Hub si está apagado)
debchrome sync-agents                        # Registra debchrome en agentes locales detectados
debchrome sync-agents --target ruta/mcp.json # Inyecta debchrome en el JSON de cualquier otro agente
debchrome install-service                    # Activa auto-arranque con systemd --user (Linux)
```

---

## Estructura del Repositorio

```text
MCP_DEBChrome/
├── extension/              # Extensión Chrome Manifest V3 lista para "Cargar descomprimida"
├── hub/                    # Servidor MCP universal sin dependencias externas + suite de tests
├── bin/debchrome           # CLI multiplataforma (Linux, macOS, WSL)
├── scripts/sync-agents.mjs # Auto-registro no destructivo e inyector genérico --target
├── configs/                # Plantillas MCP universales y plantilla systemd
├── install.sh              # Instalador y verificador en un solo comando
├── INSTALL.md              # Guía detallada de instalación para cualquier sistema y agente IA
└── AGENTS.md               # Instrucciones de auto-instalación para agentes autónomos
```

---

## Licencia

Distribuido bajo la licencia [MIT](./LICENSE).

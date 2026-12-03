# Guía Completa de Instalación y Conexión de Agentes (`INSTALL.md`)

Esta guía explica paso a paso cómo instalar el servidor MCP y la extensión de Chrome de **DEBChrome** en cualquier equipo y cómo conectarlo a **cualquier agente de IA**.

---

## 1. Requisitos Previos

- **Node.js `>= 22.0.0`** (verifica con `node -v`). No se requiere instalar paquetes externos de `npm`.
- **Google Chrome `>= 144`** (también compatible con **Chromium** o **Brave** en escritorio).
- Sistema operativo: **Linux**, **macOS** o **Windows (vía WSL2)**.

---

## 2. Instalación del Servidor MCP Local

1. Clona este repositorio en la carpeta que prefieras y ejecuta el instalador:
   ```bash
   git clone https://github.com/alnarva/MCP_copycat.git MCP_DEBChrome
   cd MCP_DEBChrome
   ./install.sh
   ```
2. El instalador ejecuta automáticamente los **10 tests de verificación**, crea el enlace `~/.local/bin/debchrome` y genera tu token privado local en `.debchrome-token` (`chmod 600`).
3. Verifica que `~/.local/bin` esté en tu `PATH`:
   ```bash
   export PATH="$HOME/.local/bin:$PATH"
   debchrome start
   ```
4. *(Opcional en Linux)* Si quieres que el servidor MCP arranque solo cada vez que inicies sesión en tu equipo:
   ```bash
   debchrome install-service
   ```

---

## 3. Instalación de la Extensión en Google Chrome

1. Abre una pestaña en tu navegador Chrome y entra en:
   ```text
   chrome://extensions
   ```
2. Activa el interruptor **Modo de desarrollador** (*Developer mode*) arriba a la derecha.
3. Pulsa el botón **Cargar descomprimida** (*Load unpacked*) arriba a la izquierda.
4. Selecciona la subcarpeta **`extension`** dentro del repositorio `MCP_DEBChrome`.
5. Fija el icono de **DEBChrome — Universal Agent MCP** en la barra superior de Chrome (icono del rompecabezas 📌).
6. Obtén tu token local en la terminal:
   ```bash
   debchrome token
   ```
7. Haz clic en el icono de **DEBChrome** en Chrome, pega el token en el campo **Token**, y pulsa **Guardar y Conectar**:
   - El gato del icono se pondrá **verde** (naranja = pausado, gris = desconectado; el tooltip dice «conectado (MCP)»).
   - Si ejecutas `debchrome status` en tu terminal, verás `"extensionConnected": true`.

> **Nota sobre WSL2 en Windows:** En WSL2 con modo `mirrored` o `localhostForwarding=true` (por defecto en Windows 11), `ws://127.0.0.1:19222/ext` conecta directamente el Chrome de Windows con el Hub corriendo dentro de WSL2.

---

## 4. Cómo Conectar Cualquier Agente de IA

`DEBChrome` habla simultáneamente los **3 protocolos estándar de MCP**. Tienes tres formas de conectar tus agentes:

### Opción A: Automática para agentes ya instalados en tu máquina
```bash
debchrome sync-agents
```
Detecta sin sobrescribir tus otros servidores MCP: **Antigravity (`agy`)**, **Claude Code**, **OpenCode**, **Cursor** y **Windsurf**.

Para inyectarlo en el archivo JSON de **cualquier otro agente nuevo**:
```bash
debchrome sync-agents --target /ruta/al/archivo/mcp.json
```

---

### Opción B: Configuración manual por tipo de Agente IA

También puedes pulsar **Copiar URL `/mcp`**, **Copiar URL `/sse`** o **Copiar Stdio** directamente desde el Popup de la extensión en Chrome y usar la receta correspondiente a tu agente:

#### 1. Antigravity (`~/.gemini/config/mcp_config.json`)
```json
{
  "mcpServers": {
    "debchrome": {
      "url": "http://127.0.0.1:19222/mcp"
    }
  }
}
```

#### 2. Claude Code (`CLI` o `~/.claude.json`)
Por comando directo:
```bash
claude mcp add --transport http debchrome http://127.0.0.1:19222/mcp
```
O en `~/.claude.json`:
```json
{
  "mcpServers": {
    "debchrome": {
      "type": "http",
      "url": "http://127.0.0.1:19222/mcp"
    }
  }
}
```

#### 3. OpenCode (`~/.config/opencode/opencode.json`)
```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "debchrome": {
      "type": "remote",
      "url": "http://127.0.0.1:19222/mcp",
      "enabled": true
    }
  }
}
```

#### 4. Cursor / Windsurf / VS Code / Cline / Roo Code
- Si el cliente soporta URL HTTP directa:
  ```json
  {
    "mcpServers": {
      "debchrome": {
        "url": "http://127.0.0.1:19222/mcp"
      }
    }
  }
  ```
- Si el cliente solo soporta procesos `stdio` (p. ej. **Claude Desktop**, **Codex CLI**, **Zed**, **Goose**):
  ```json
  {
    "mcpServers": {
      "debchrome": {
        "command": "debchrome",
        "args": ["mcp"]
      }
    }
  }
  ```
  *(El modo `debchrome mcp` arranca automáticamente el Hub en segundo plano si aún no estaba activo).*

#### 5. Hermes Agent / OpenClaw / n8n / LangChain / CrewAI (vía SSE)
Apunta el nodo o cliente MCP SSE a:
```text
http://127.0.0.1:19222/sse
```

#### 6. Agentes propios en Python (`mcp` SDK oficial)
```python
import asyncio
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client

async def main():
    async with streamablehttp_client("http://127.0.0.1:19222/mcp") as (read, write, _):
        async with ClientSession(read, write) as session:
            await session.initialize()
            tools = await session.list_tools()
            print([t.name for t in tools.tools])

asyncio.run(main())
```

---

## 5. Personalización de Seguridad (`.env`)

Puedes copiar `.env.example` a `.env` en la raíz del repositorio para ajustar puerto, nombre del grupo de pestañas o dominios restringidos:

```bash
cp .env.example .env
```

- `DEBCHROME_PORT=19222`: Puerto local en `127.0.0.1`.
- `DEBCHROME_GROUP_TITLE=DEBChrome`: Título del grupo de pestañas donde trabajarán los agentes en segundo plano.
- `DEBCHROME_BLOCKED_DOMAINS=...`: Lista separada por comas de dominios prohibidos (bancos, pasarelas, cuentas maestras) que ni el Hub ni la extensión permitirán abrir ni inspeccionar.

---

## 6. Solución de Problemas Frecuentes

| Síntoma | Causa y Solución |
| :--- | :--- |
| El icono en Chrome dice **`OFF`** | Ejecuta `debchrome start`, copia `debchrome token` y pégalo en el Popup de la extensión pulsando **Guardar y Conectar**. |
| El icono en Chrome dice **`PAUS`** | El modo pausa está activo en el Popup. Haz clic en el icono de DEBChrome y pulsa **Reanudar Agentes**. |
| Barra `"DEBChrome is debugging this browser"` en Chrome | Es el aviso nativo obligatorio de seguridad de Google Chrome siempre que una extensión usa `chrome.debugger` (exactamente igual que *Claude in Chrome*). No la cierres mientras el agente esté trabajando en esa pestaña. |
| Error `Stale element reference` | La página web (p. ej. React en LinkedIn o WhatsApp Web) redibujó ese botón. Basta con que el agente llame de nuevo a `page_snapshot` para obtener los `ref` frescos. |

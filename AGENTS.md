# Instrucciones para Agentes de IA (`AGENTS.md`)

Si un usuario te pide **instalar, configurar o verificar este repositorio (`DEBChrome`)**, sigue exactamente este procedimiento determinista:

## 1. Instalación Automática del Servidor MCP

Si el usuario solo te dio el link del repositorio, clónalo primero y entra en la carpeta:

```bash
git clone https://github.com/alnarva/MCP_copycat.git ~/MCP_DEBChrome && cd ~/MCP_DEBChrome
```

Luego ejecuta desde la raíz de este repositorio:

```bash
./install.sh --sync
./bin/debchrome start
./bin/debchrome status
```

- `./install.sh --sync` verifica Node.js `>= 22`, corre los tests integrados (`npm --prefix hub test`), instala el binario en `~/.local/bin/debchrome`, genera `.debchrome-token` (`0600`) e inyecta de forma no destructiva la entrada `debchrome` en los clientes MCP detectados en el sistema (`~/.gemini/config/mcp_config.json`, `~/.claude.json`, `~/.config/opencode/opencode.json`, `~/.cursor/mcp.json`, `~/.codeium/windsurf/mcp_config.json`).
- Si necesitas registrarlo en el archivo de configuración de otro agente específico, ejecuta:
  ```bash
  ./bin/debchrome sync-agents --target /ruta/al/mcp.json
  ```

## 2. Único Paso Manual que Debes Indicar al Humano (en Chrome)

Por políticas de seguridad de Google Chrome, ningún proceso externo puede instalar silenciosamente una extensión descomprimida sin intervención del usuario. Si `./bin/debchrome status` devuelve `"extensionConnected": false`, obtén el token con `./bin/debchrome token` y pídele al usuario estos 3 pasos exactos:

1. Abrir `chrome://extensions` en Google Chrome y activar **Modo de desarrollador**.
2. Pulsar **Cargar descomprimida** y elegir la carpeta `<RUTA_DEL_REPO>/extension`.
3. *(Normalmente innecesario: `install.sh` ejecuta `debchrome pair`, que deja el token en `extension/pairing.json` y la extensión se conecta sola.)* Si el gato del icono no se pone verde, abrir el icono de **DEBChrome** en Chrome, pegar el token de `./bin/debchrome token` y pulsar **Guardar y Conectar** hasta ver el gato verde (naranja = pausado, gris = desconectado; tooltip «conectado (MCP)»).

**Alternativa sin clics (Brave / Chromium / Omarchy, no Google Chrome ≥ 137):** con permiso del usuario, ejecuta `./bin/debchrome autoload-extension`. Añade la extensión a `--load-extension` en `~/.config/*-flags.conf` (con respaldo `.debchrome.bak`). Después el usuario debe cerrar y volver a abrir el navegador.

Una vez hecho, vuelve a ejecutar `./bin/debchrome status` y confirma que `"extensionConnected": true`.

## 3. Reglas de Uso de las Herramientas `debchrome`

Cuando operes el navegador mediante las herramientas MCP de `debchrome`:
1. **Trabaja siempre en segundo plano:** Deja `active: false` al llamar a `tab_open` para no interrumpir la ventana activa del usuario.
2. **Usa referencias del Árbol de Accesibilidad (`ref`), nunca selectores CSS:** localiza con `page_find` (barato, con contexto) o `page_snapshot` (`query`, `withinRef`); lee con `page_text`. Pasa la referencia devuelta (`"e1"`, `"e2"`, etc.) a `page_click`, `page_type` o `page_set_value`. Agrupa pasos seguidos con `batch`.
3. **Si una página cambia tras un clic o envío:** Vuelve a ejecutar `page_snapshot` para refrescar el mapa de referencias `ref` antes del siguiente clic.
4. **Antes de escribir o publicar** (comentarios, posts, mensajes): llama a `skills_list` y carga con `skill_read` las skills que apliquen (por ejemplo `publicar-linkedin` más la de voz de la cuenta: `estilo-alfredonarvaez` o `estilo-sistad`). Escribe solo cuando el usuario lo pida; comenta cada post mientras está en pantalla y nunca dos veces el mismo.

## 4. Skills

Viven en `skills/<nombre>/SKILL.md` y el servidor las sirve a cualquier agente con las herramientas `skills_list` y `skill_read`. Para añadir una, crea su carpeta con un `SKILL.md` que empiece con `name` y `description` en el frontmatter; no hace falta reiniciar. Para skills privadas fuera del repo, define `DEBCHROME_SKILLS_DIR=/ruta1:/ruta2` en `.env`.

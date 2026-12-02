#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="${DEBCHROME_BIN_DIR:-$HOME/.local/bin}"

echo "==> Verificando entorno Node.js..."
if ! command -v node >/dev/null 2>&1; then
  echo "Error: Se requiere Node.js >= 22 en el PATH." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Error: Se detectó Node $(node -v). Se requiere Node.js >= 22." >&2
  exit 1
fi

chmod +x "$REPO_DIR/bin/debchrome" "$REPO_DIR/scripts/sync-agents.mjs"

echo "==> Ejecutando suite de verificación del servidor MCP..."
npm --prefix "$REPO_DIR/hub" test

echo "==> Instalando comando 'debchrome' en $BIN_DIR..."
mkdir -p "$BIN_DIR"
ln -sf "$REPO_DIR/bin/debchrome" "$BIN_DIR/debchrome"

TOKEN="$("$REPO_DIR/bin/debchrome" token)"
"$REPO_DIR/bin/debchrome" pair

if [[ "${1:-}" == "--sync" ]]; then
  echo "==> Auto-registrando MCP en agentes locales detectados..."
  "$REPO_DIR/bin/debchrome" sync-agents
fi

echo ""
echo "================================================================"
echo "  DEBChrome instalado correctamente (cero dependencias externas)"
echo "================================================================"
echo ""
echo "1. Inicia el servidor MCP (o instala el servicio automático):"
echo "     debchrome start"
echo ""
echo "2. Instala la extensión en Chrome / Chromium / Brave:"
echo "   - Abre: chrome://extensions"
echo "   - Activa 'Modo de desarrollador' (arriba a la derecha)"
echo "   - Pulsa 'Cargar descomprimida' y selecciona:"
echo "       $REPO_DIR/extension"
echo "   - Haz clic en el icono de DEBChrome y pega este Token:"
echo "       $TOKEN"
echo ""
echo "3. Conecta CUALQUIER agente IA:"
echo "   • Automático (agentes instalados): debchrome sync-agents"
echo "   • URL Streamable HTTP            : http://127.0.0.1:19222/mcp"
echo "   • URL Legacy SSE                 : http://127.0.0.1:19222/sse"
echo "   • Comando Stdio universal        : debchrome mcp"
echo ""

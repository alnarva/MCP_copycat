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
          command: "debchrome",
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

import { buildSnapshot } from "./snapshot-core.js";

const DEFAULT_HUB_WS = "ws://127.0.0.1:19222/ext";
const MAX_LOG_ENTRIES = 200;
let socket = null;
const attachedTabs = new Set();
const consoleBuffers = new Map();
const networkBuffers = new Map();

// Single-flight: onInstalled/onStartup and the top-level boot can run concurrently,
// and Chrome allows only one offscreen document per extension.
let offscreenPromise = null;
function ensureOffscreenKeepalive() {
  offscreenPromise ??= (async () => {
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
  })()
    .catch((err) => {
      if (!String(err?.message).includes("single offscreen")) {
        console.warn("[Copycat] offscreen keepalive:", err);
      }
    })
    .finally(() => {
      offscreenPromise = null;
    });
  return offscreenPromise;
}

// Zero-touch pairing: `debchrome pair` writes extension/pairing.json (git-ignored,
// not web-accessible). If the popup has never stored a token, adopt that one.
async function loadBundledPairing() {
  try {
    const res = await fetch(chrome.runtime.getURL("pairing.json"), { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.token === "string" && data.token ? data : null;
  } catch {
    return null;
  }
}

// Lets the hub tell Chrome and Brave apart when both run the extension.
function detectBrowser() {
  if (navigator.brave) return "brave";
  const brands = (navigator.userAgentData?.brands || []).map((b) => b.brand.toLowerCase());
  if (brands.some((b) => b.includes("brave"))) return "brave";
  if (brands.some((b) => b.includes("edge"))) return "edge";
  if (brands.some((b) => b.includes("google chrome"))) return "chrome";
  return "chromium";
}

async function getSettings() {
  const settings = await chrome.storage.local.get({
    hubWsUrl: DEFAULT_HUB_WS,
    token: "",
    paused: false,
  });
  if (!settings.token) {
    const pairing = await loadBundledPairing();
    if (pairing) {
      settings.token = pairing.token;
      if (pairing.hubWsUrl) settings.hubWsUrl = pairing.hubWsUrl;
      await chrome.storage.local.set({ token: settings.token, hubWsUrl: settings.hubWsUrl });
    }
  }
  return settings;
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

// Single-flight: concurrent callers (boot, alarm, popup) share one attempt so we
// never open two WebSockets to the hub.
let connectPromise = null;
function connectHub() {
  connectPromise ??= connectHubOnce()
    .catch((err) => console.warn("[Copycat] connect:", err))
    .finally(() => {
      connectPromise = null;
    });
  return connectPromise;
}

async function connectHubOnce() {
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
  if (
    socket &&
    (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }

  const sep = hubWsUrl.includes("?") ? "&" : "?";
  const ws = new WebSocket(
    `${hubWsUrl}${sep}token=${encodeURIComponent(token)}&browser=${detectBrowser()}`
  );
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

async function callOnNode(tabId, backendNodeId, fn) {
  const { object } = await chrome.debugger.sendCommand({ tabId }, "DOM.resolveNode", { backendNodeId });
  return chrome.debugger.sendCommand({ tabId }, "Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: fn,
    returnByValue: true,
  });
}

// True when the topmost element at (x, y) is the target or inside it.
async function hitsTarget(tabId, backendNodeId, x, y) {
  try {
    const hit = await chrome.debugger.sendCommand({ tabId }, "DOM.getNodeForLocation", {
      x,
      y,
      includeUserAgentShadowDOM: false,
    });
    if (hit.backendNodeId === backendNodeId) return true;
    const { object } = await chrome.debugger.sendCommand({ tabId }, "DOM.resolveNode", {
      backendNodeId: hit.backendNodeId,
    });
    const { object: target } = await chrome.debugger.sendCommand({ tabId }, "DOM.resolveNode", {
      backendNodeId,
    });
    const { result } = await chrome.debugger.sendCommand({ tabId }, "Runtime.callFunctionOn", {
      objectId: target.objectId,
      functionDeclaration: "function(other){return this===other||this.contains(other)}",
      arguments: [{ objectId: object.objectId }],
      returnByValue: true,
    });
    return Boolean(result?.value);
  } catch {
    return true; // cannot verify: keep the native click
  }
}

async function getElementCenter(tabId, backendNodeId) {
  try {
    // Center it: sticky headers and chat bars cover elements at the viewport edges.
    await callOnNode(tabId, backendNodeId, "function(){this.scrollIntoView({block:'center',inline:'center'})}").catch(
      () => chrome.debugger.sendCommand({ tabId }, "DOM.scrollIntoViewIfNeeded", { backendNodeId })
    );
    const { model } = await chrome.debugger.sendCommand({ tabId }, "DOM.getBoxModel", {
      backendNodeId,
    });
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

async function leanSnapshot(tabId, params) {
  const { nodes } = await chrome.debugger.sendCommand({ tabId }, "Accessibility.getFullAXTree");
  return buildSnapshot(nodes, {
    interactiveOnly: Boolean(params.interactiveOnly),
    includeLandmarks: Boolean(params.includeLandmarks),
    withinBackendId: params.withinBackendId,
    aroundFocus: Boolean(params.aroundFocus),
    scopeMinElements: params.scopeMinElements,
    query: params.query,
    maxElements: params.maxElements,
  });
}

// After a click or typing, return the small area around the focused element (or
// the acted-on element) so the agent can verify without a full page snapshot.
async function actionContext(params, fallbackBackendId) {
  if (params.returnContext === false) return undefined;
  const base = { scopeMinElements: params.contextMinElements ?? 15, maxElements: 40 };
  // Editors often take focus a moment after the click: poll briefly for it.
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const ctx = await leanSnapshot(params.tabId, { ...base, aroundFocus: true });
    if (ctx.scope !== "not-found") return ctx;
  }
  // Nothing specific focused: show the container (e.g. the post) of the acted-on element.
  return leanSnapshot(params.tabId, {
    ...base,
    withinBackendId: fallbackBackendId || params.backendDOMNodeId,
  });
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
      const allGroups = await chrome.tabGroups.query({ title: params.groupTitle || "Copycat" });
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
      const existingGroupId = await findAgentGroupId(
        tab.windowId,
        params.groupTitle || "Copycat"
      );
      if (existingGroupId !== null) {
        await chrome.tabs.group({ groupId: existingGroupId, tabIds: [tab.id] });
      } else {
        const gid = await chrome.tabs.group({ tabIds: [tab.id] });
        await chrome.tabGroups.update(gid, {
          title: params.groupTitle || "Copycat",
          color: params.groupColor || "purple",
          collapsed: false,
        });
      }
      const ready = await waitForTabComplete(tab.id);
      return { tabId: ready.id, url: ready.url || params.url, title: ready.title || "" };
    }

    case "tabs.close": {
      const tab = await chrome.tabs.get(params.tabId);
      const groupId = await findAgentGroupId(tab.windowId, params.groupTitle || "Copycat");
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
      const result = await leanSnapshot(params.tabId, params);
      return { url: tab.url || "", title: tab.title || "", ...result };
    }

    case "page.click": {
      await ensureDebugger(params.tabId);
      const { x, y } = await getElementCenter(params.tabId, params.backendDOMNodeId);
      let method = "mouse";
      if (await hitsTarget(params.tabId, params.backendDOMNodeId, x, y)) {
        await clickCenter(params.tabId, x, y, Boolean(params.doubleClick));
      } else {
        // Something covers the element (sticky bar, overlay): click it through the DOM.
        method = "dom";
        await callOnNode(params.tabId, params.backendDOMNodeId, "function(){this.click()}");
      }
      return { x, y, method, context: await actionContext(params) };
    }

    case "page.type": {
      await ensureDebugger(params.tabId);
      const { x, y } = await getElementCenter(params.tabId, params.backendDOMNodeId);
      await clickCenter(params.tabId, x, y, false);
      await chrome.debugger
        .sendCommand({ tabId: params.tabId }, "DOM.focus", {
          backendNodeId: params.backendDOMNodeId,
        })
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
      return { ok: true, context: await actionContext(params, params.backendDOMNodeId) };
    }

    case "page.pressKey": {
      await ensureDebugger(params.tabId);
      await sendNamedKey(params.tabId, params.key);
      return { ok: true };
    }

    case "page.scroll": {
      await ensureDebugger(params.tabId);
      const deltaY =
        params.direction === "up"
          ? -Math.abs(params.amount || 600)
          : Math.abs(params.amount || 600);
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
        const evalRes = await chrome.debugger.sendCommand(
          { tabId: params.tabId },
          "Runtime.evaluate",
          {
            expression: `document.body && document.body.innerText.includes(${JSON.stringify(params.text)})`,
            returnByValue: true,
          }
        );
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

async function boot() {
  // 0.5 min is Chrome's minimum alarm period; creating it again just replaces it.
  await chrome.alarms.create("debchrome-reconnect", { periodInMinutes: 0.5 });
  await ensureOffscreenKeepalive();
  await connectHub();
}

chrome.runtime.onInstalled.addListener(() => {
  boot();
});

chrome.runtime.onStartup.addListener(() => {
  boot();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "debchrome-reconnect") {
    connectHub();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "DEBCHROME_KEEPALIVE" || msg?.type === "DEBCHROME_RECONNECT") {
    connectHub().then(() =>
      sendResponse({ connected: Boolean(socket && socket.readyState === WebSocket.OPEN) })
    );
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

boot();

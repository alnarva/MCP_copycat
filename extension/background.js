import { buildSnapshot, findElements } from "./snapshot-core.js";
import { parseKeySequence } from "./input-core.js";

const DEFAULT_HUB_WS = "ws://127.0.0.1:19222/ext";
const MAX_LOG_ENTRIES = 200;
let socket = null;
const attachedTabs = new Set();
const consoleBuffers = new Map();
const networkBuffers = new Map();
const requestMethods = new Map(); // tabId -> Map(requestId -> HTTP method)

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

// Status is the cat's own colour instead of badge text (Chrome's badge box
// covers half of a 16px icon): green connected, orange paused, grey off.
// Only the green body/outline is recoloured; pink ears, eyes and highlights stay.
const BADGE_STATES = {
  connected: { hue: null, title: "Copycat — conectado (MCP)" },
  paused: { hue: 30, title: "Copycat — en pausa" },
  disconnected: { hue: "grey", title: "Copycat — desconectado" },
};
const ICON_SIZES = [16, 32, 48];
let iconBitmaps = null;

async function loadIconBitmaps() {
  iconBitmaps ??= Promise.all(
    ICON_SIZES.map(async (size) => {
      const blob = await (await fetch(chrome.runtime.getURL(`icons/icon${size}.png`))).blob();
      return createImageBitmap(blob);
    })
  );
  return iconBitmaps;
}

// Recolour green pixels (hue 80-180°) to `hue` (degrees) or to grey.
function recolorGreen(data, hue) {
  for (let p = 0; p < data.length; p += 4) {
    if (data[p + 3] === 0) continue;
    const r = data[p] / 255, g = data[p + 1] / 255, b = data[p + 2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d < 0.08 || max !== g) continue; // not a saturated green
    let h = 60 * ((b - r) / d + 2);
    if (h < 80 || h > 180) continue;
    const l = (max + min) / 2;
    const s = d / (1 - Math.abs(2 * l - 1));
    let out;
    if (hue === "grey") {
      const v = Math.round(l * 255);
      out = [v, v, v];
    } else {
      const c = (1 - Math.abs(2 * l - 1)) * s;
      const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
      const m = l - c / 2;
      const [r1, g1, b1] =
        hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x]
        : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
      out = [r1 + m, g1 + m, b1 + m].map((v) => Math.round(v * 255));
    }
    data[p] = out[0];
    data[p + 1] = out[1];
    data[p + 2] = out[2];
  }
}

async function tintedIcon(hue) {
  const bitmaps = await loadIconBitmaps();
  const imageData = {};
  ICON_SIZES.forEach((size, i) => {
    const ctx = new OffscreenCanvas(size, size).getContext("2d");
    ctx.drawImage(bitmaps[i], 0, 0, size, size);
    const img = ctx.getImageData(0, 0, size, size);
    if (hue !== null) recolorGreen(img.data, hue);
    imageData[size] = img;
  });
  return imageData;
}

async function setBadge(state) {
  const item = BADGE_STATES[state] || BADGE_STATES.disconnected;
  await chrome.action.setBadgeText({ text: "" });
  await chrome.action.setTitle({ title: item.title });
  try {
    await chrome.action.setIcon({ imageData: await tintedIcon(item.hue) });
  } catch (err) {
    console.warn("[Copycat] icon:", err);
  }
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
    await chrome.debugger
      .sendCommand({ tabId }, "Page.addScriptToEvaluateOnNewDocument", { source: HIDDEN_TAB_FRAMES_JS })
      .catch(() => {});
    await chrome.debugger
      .sendCommand({ tabId }, "Runtime.evaluate", { expression: HIDDEN_TAB_FRAMES_JS })
      .catch(() => {});
  }
}

// Background tabs are hidden: Chrome stops painting them and never runs
// requestAnimationFrame callbacks, so apps that build UI on the next frame
// (LinkedIn's comment editor) freeze. While the tab is hidden, run those
// callbacks on a timer instead; when the user looks at the tab, the real
// requestAnimationFrame takes over again.
const HIDDEN_TAB_FRAMES_JS = `(() => {
  if (window.__copycatFrames) return;
  window.__copycatFrames = true;
  const raf = window.requestAnimationFrame.bind(window);
  const caf = window.cancelAnimationFrame.bind(window);
  const live = new Map();
  let seq = 1e9;
  window.requestAnimationFrame = (cb) => {
    const id = ++seq;
    if (document.visibilityState === "hidden") {
      live.set(id, ["t", setTimeout(() => { live.delete(id); cb(performance.now()); }, 16)]);
    } else {
      live.set(id, ["r", raf((ts) => { live.delete(id); cb(ts); })]);
    }
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    const e = live.get(id);
    if (!e) return caf(id);
    live.delete(id);
    e[0] === "t" ? clearTimeout(e[1]) : caf(e[1]);
  };

  // IntersectionObserver never reports in a hidden tab, so lazy UI ("show the
  // comment box when it scrolls into view") never appears. Keep the native
  // observer and, while hidden, compute intersections from layout on a timer.
  const NativeIO = window.IntersectionObserver;
  if (!NativeIO) return;
  const observers = new Set();
  const px = (v, size) => (String(v).endsWith("%") ? (parseFloat(v) / 100) * size : parseFloat(v) || 0);
  const margins = (m, w, h) => {
    const p = String(m || "0px").trim().split(/\s+/);
    const [t, r = t, b = t, l = r] = p;
    return [px(t, h), px(r, w), px(b, h), px(l, w)];
  };
  function poll() {
    if (document.visibilityState !== "hidden") return;
    for (const o of observers) o._poll();
  }
  setInterval(poll, 250);
  class CopycatIO {
    constructor(cb, opts = {}) {
      this._cb = cb;
      this._opts = opts;
      this._targets = new Set();
      this._state = new Map();
      this._native = new NativeIO((entries) => {
        for (const en of entries) this._state.set(en.target, en.isIntersecting);
        cb(entries, this);
      }, opts);
      this.root = this._native.root;
      this.rootMargin = this._native.rootMargin;
      this.thresholds = this._native.thresholds;
    }
    observe(t) {
      this._targets.add(t);
      observers.add(this);
      this._native.observe(t);
      if (document.visibilityState === "hidden") setTimeout(() => this._poll(), 0);
    }
    unobserve(t) {
      this._targets.delete(t);
      this._state.delete(t);
      this._native.unobserve(t);
    }
    disconnect() {
      this._targets.clear();
      this._state.clear();
      observers.delete(this);
      this._native.disconnect();
    }
    takeRecords() {
      return this._native.takeRecords();
    }
    _poll() {
      if (!this._targets.size) return;
      const vw = innerWidth, vh = innerHeight;
      const root = this._opts.root && this._opts.root.getBoundingClientRect ? this._opts.root.getBoundingClientRect() : { top: 0, left: 0, right: vw, bottom: vh, width: vw, height: vh };
      const [mt, mr, mb, ml] = margins(this._opts.rootMargin, root.width, root.height);
      const R = { top: root.top - mt, left: root.left - ml, right: root.right + mr, bottom: root.bottom + mb };
      const thresholds = [].concat(this._opts.threshold ?? 0);
      const entries = [];
      for (const t of this._targets) {
        if (!t.isConnected) continue;
        const b = t.getBoundingClientRect();
        const w = Math.max(0, Math.min(b.right, R.right) - Math.max(b.left, R.left));
        const h = Math.max(0, Math.min(b.bottom, R.bottom) - Math.max(b.top, R.top));
        const area = b.width * b.height;
        const touching = b.right >= R.left && b.left <= R.right && b.bottom >= R.top && b.top <= R.bottom && (b.width || b.height || t.getClientRects().length);
        const ratio = area > 0 ? (w * h) / area : touching ? 1 : 0;
        const isIntersecting = Boolean(touching) && thresholds.some((th) => ratio >= th || (th === 0 && touching));
        if (this._state.get(t) === isIntersecting) continue;
        this._state.set(t, isIntersecting);
        entries.push({
          target: t,
          isIntersecting,
          intersectionRatio: isIntersecting ? ratio : 0,
          boundingClientRect: b,
          intersectionRect: new DOMRect(Math.max(b.left, R.left), Math.max(b.top, R.top), w, h),
          rootBounds: new DOMRect(R.left, R.top, R.right - R.left, R.bottom - R.top),
          time: performance.now(),
        });
      }
      if (entries.length) this._cb(entries, this);
    }
  }
  window.IntersectionObserver = CopycatIO;
})()`;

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
  } else if (method === "Runtime.exceptionThrown" && params.exceptionDetails) {
    const d = params.exceptionDetails;
    const list = consoleBuffers.get(tabId) || [];
    list.push({ level: "exception", text: d.exception?.description || d.text || "Uncaught exception", ts: Date.now() });
    if (list.length > MAX_LOG_ENTRIES) list.shift();
    consoleBuffers.set(tabId, list);
  } else if (method === "Network.requestWillBeSent" && params.request) {
    const m = requestMethods.get(tabId) || new Map();
    m.set(params.requestId, { method: params.request.method, url: params.request.url });
    if (m.size > MAX_LOG_ENTRIES * 2) m.delete(m.keys().next().value);
    requestMethods.set(tabId, m);
  } else if (method === "Network.loadingFailed") {
    const list = networkBuffers.get(tabId) || [];
    const req = requestMethods.get(tabId)?.get(params.requestId);
    list.push({ requestId: params.requestId, url: req?.url || "", status: 0, failed: params.errorText, type: params.type, ts: Date.now(),
      method: req?.method });
    if (list.length > MAX_LOG_ENTRIES) list.shift();
    networkBuffers.set(tabId, list);
  } else if (method === "Network.responseReceived" && params.response) {
    const list = networkBuffers.get(tabId) || [];
    list.push({
      method: requestMethods.get(tabId)?.get(params.requestId)?.method,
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
    centerOnAnchor: Boolean(params.centerOnAnchor),
    centerOnRole: params.centerOnRole,
    ignoreFocusBackendId: params.ignoreFocusBackendId,
    scopeMinElements: params.scopeMinElements,
    query: params.query,
    maxElements: params.maxElements,
  });
}

// After a click or typing, return the small area around the focused element (or
// the acted-on element) so the agent can verify without a full page snapshot.
async function focusedBackendId(tabId) {
  try {
    const { result } = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
      expression: "(() => { let e = document.activeElement; while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement; return e === document.body ? null : e; })()",
    });
    if (!result?.objectId) return undefined;
    const { node } = await chrome.debugger.sendCommand({ tabId }, "DOM.describeNode", { objectId: result.objectId });
    return node?.backendNodeId;
  } catch {
    return undefined;
  }
}

async function actionContext(params, fallbackBackendId, focusBefore, lookForEditor = false) {
  if (params.returnContext === false) return undefined;
  // focusBefore: what had focus before a click; an editor still focused from an
  // earlier post is not what this click opened.
  const base = {
    scopeMinElements: params.contextMinElements ?? 15,
    maxElements: 40,
    centerOnAnchor: true,
    ignoreFocusBackendId: focusBefore,
  };
  // Editors often take focus a moment after the click: poll briefly for it,
  // starting fast so the common case answers in ~150 ms instead of 500.
  const card = fallbackBackendId || params.backendDOMNodeId;
  for (const wait of [150, 250, 400, 600, 700, 700, 700]) {
    await new Promise((r) => setTimeout(r, wait));
    const ctx = await leanSnapshot(params.tabId, { ...base, aroundFocus: true });
    if (ctx.scope !== "not-found") return ctx;
    // A click that opened an editor without focusing it (LinkedIn sometimes does):
    // show the area around that editor inside the same card.
    if (lookForEditor && card) {
      const near = await leanSnapshot(params.tabId, {
        ...base,
        withinBackendId: card,
        scopeMinElements: 40,
        centerOnRole: "textbox",
      });
      if (near.scope !== "role-not-found" && near.nodes.length) return near;
    }
  }
  // Nothing specific focused: show the container (e.g. the post) of the acted-on element.
  return leanSnapshot(params.tabId, {
    ...base,
    withinBackendId: fallbackBackendId || params.backendDOMNodeId,
  });
}

const BUTTON_MASK = { left: 1, right: 2, middle: 4 };

async function mouse(tabId, type, x, y, extra = {}) {
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", { type, x, y, ...extra });
}

async function clickAt(tabId, x, y, { button = "left", clickCount = 1, modifiers = 0 } = {}) {
  await mouse(tabId, "mouseMoved", x, y, { modifiers });
  for (let i = 1; i <= clickCount; i++) {
    const ev = { button, buttons: BUTTON_MASK[button] || 1, clickCount: i, modifiers };
    await mouse(tabId, "mousePressed", x, y, ev);
    await mouse(tabId, "mouseReleased", x, y, ev);
  }
}

async function clickCenter(tabId, x, y, doubleClick = false) {
  await clickAt(tabId, x, y, { clickCount: doubleClick ? 2 : 1 });
}

async function pressKeys(tabId, sequence, repeat = 1) {
  const combos = parseKeySequence(sequence);
  for (let r = 0; r < Math.max(1, repeat); r++) {
    for (const k of combos) {
      const { modifiers, text, ...def } = k;
      await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
        type: text ? "keyDown" : "rawKeyDown",
        modifiers,
        ...(text ? { text, unmodifiedText: text } : {}),
        ...def,
      });
      await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", { type: "keyUp", modifiers, ...def });
    }
  }
}

async function sendNamedKey(tabId, keyName) {
  await pressKeys(tabId, keyName);
}

// Target point: an element ref (centered and hit-tested) or raw viewport coordinates.
async function pointOf(tabId, params, prefix = "") {
  const id = params[`${prefix}backendDOMNodeId`];
  if (id) return { ...(await getElementCenter(tabId, id)), backendNodeId: id };
  const x = params[`${prefix}x`];
  const y = params[`${prefix}y`];
  if (typeof x !== "number" || typeof y !== "number") throw new Error("Pass a ref or x and y coordinates.");
  return { x, y };
}

async function viewportMetrics(tabId) {
  const m = await chrome.debugger.sendCommand({ tabId }, "Page.getLayoutMetrics");
  const v = m.cssLayoutViewport || m.layoutViewport;
  return { pageX: v.pageX, pageY: v.pageY, width: v.clientWidth, height: v.clientHeight };
}

// In-page: the element that really scrolls the page (many apps, LinkedIn included,
// scroll an inner container instead of the document).
const MAIN_SCROLLER_JS = `function mainScroller(){
  const doc = document.scrollingElement || document.documentElement;
  if (doc.scrollHeight > doc.clientHeight + 2) return doc;
  let best = doc, area = 0;
  for (const el of document.querySelectorAll('body *')) {
    if (el.scrollHeight <= el.clientHeight + 2 || el.clientHeight < 200) continue;
    const oy = getComputedStyle(el).overflowY;
    if (oy !== 'auto' && oy !== 'scroll') continue;
    const a = el.clientWidth * el.clientHeight;
    if (a > area) { area = a; best = el; }
  }
  return best;
}`;

function cleanText(raw, maxChars) {
  const lines = String(raw || "")
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim());
  const out = [];
  for (const l of lines) {
    if (/^[\d.,\s]*$/.test(l) && l !== "") continue; // bare counters (likes, comments)
    if (l === "" && (out.length === 0 || out[out.length - 1] === "")) continue;
    if (l !== "" && out[out.length - 1] === l) continue; // repeated line
    out.push(l);
  }
  const text = out.join("\n").trim();
  return text.length > maxChars
    ? { text: text.slice(0, maxChars), truncated: true, totalChars: text.length }
    : { text, truncated: false, totalChars: text.length };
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
      if (params.url === "back" || params.url === "forward") {
        await ensureDebugger(params.tabId);
        const { currentIndex, entries } = await chrome.debugger.sendCommand(
          { tabId: params.tabId },
          "Page.getNavigationHistory"
        );
        const target = entries[currentIndex + (params.url === "back" ? -1 : 1)];
        if (!target) throw new Error(`No ${params.url === "back" ? "previous" : "next"} page in this tab's history.`);
        await chrome.debugger.sendCommand({ tabId: params.tabId }, "Page.navigateToHistoryEntry", { entryId: target.id });
        await new Promise((r) => setTimeout(r, 500));
      } else if (params.url === "reload") await chrome.tabs.reload(params.tabId);
      else await chrome.tabs.update(params.tabId, { url: params.url });
      await new Promise((r) => setTimeout(r, 300));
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
      const opts = {
        button: params.button || "left",
        clickCount: params.clickCount || (params.doubleClick ? 2 : 1),
        modifiers: params.modifiers || 0,
      };
      if (!params.backendDOMNodeId) {
        const { x, y } = await pointOf(params.tabId, params);
        await clickAt(params.tabId, x, y, opts);
        return { x, y, method: "mouse", context: await actionContext(params) };
      }
      const focusBefore = params.returnContext === false ? undefined : await focusedBackendId(params.tabId);
      const { x, y } = await getElementCenter(params.tabId, params.backendDOMNodeId);
      let method = "mouse";
      if (await hitsTarget(params.tabId, params.backendDOMNodeId, x, y)) {
        await clickAt(params.tabId, x, y, opts);
      } else if (opts.button !== "left" || opts.clickCount > 1) {
        throw new Error("The element is covered by another element (sticky bar or overlay); scroll or close it first.");
      } else {
        // Something covers the element (sticky bar, overlay): click it through the DOM.
        method = "dom";
        await callOnNode(params.tabId, params.backendDOMNodeId, "function(){this.click()}");
      }
      return { x, y, method, context: await actionContext(params, params.backendDOMNodeId, focusBefore, true) };
    }

    case "page.type": {
      await ensureDebugger(params.tabId);
      if (params.backendDOMNodeId) {
        const { x, y } = await getElementCenter(params.tabId, params.backendDOMNodeId);
        if (await hitsTarget(params.tabId, params.backendDOMNodeId, x, y)) {
          await clickCenter(params.tabId, x, y, false);
        }
        await chrome.debugger
          .sendCommand({ tabId: params.tabId }, "DOM.focus", {
            backendNodeId: params.backendDOMNodeId,
          })
          .catch(() => {});
      } else {
        // No ref: only type if something editable really has focus, never into the void.
        const { result } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Runtime.evaluate", {
          expression:
            "(() => { let e = document.activeElement; while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement; return !!e && (e.isContentEditable || /^(INPUT|TEXTAREA)$/.test(e.tagName)); })()",
          returnByValue: true,
        });
        if (result?.value !== true) {
          throw new Error("Nothing editable has focus. Pass the ref of the text box (find it with page_find).");
        }
      }

      if (params.clear) {
        await pressKeys(params.tabId, "ctrl+a Backspace");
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
      await pressKeys(params.tabId, params.key, params.repeat || 1);
      return { ok: true };
    }

    case "page.hover": {
      await ensureDebugger(params.tabId);
      const { x, y } = await pointOf(params.tabId, params);
      await mouse(params.tabId, "mouseMoved", x, y);
      await new Promise((r) => setTimeout(r, 400));
      return { x, y, context: await actionContext({ ...params, returnContext: params.returnContext }, params.backendDOMNodeId) };
    }

    case "page.drag": {
      await ensureDebugger(params.tabId);
      const from = await pointOf(params.tabId, params, "from_");
      // Resolve the target after the source: centering the source may scroll the page.
      const to = await pointOf(params.tabId, params, "to_");
      const tabId = params.tabId;
      // Native HTML5 drag & drop does not start from synthetic mouse moves:
      // intercept the drag Chrome would start and replay it as drag events.
      let dragData = null;
      const onDrag = (source, method, ev) => {
        if (source.tabId === tabId && method === "Input.dragIntercepted") dragData = ev.data;
      };
      chrome.debugger.onEvent.addListener(onDrag);
      await chrome.debugger.sendCommand({ tabId }, "Input.setInterceptDrags", { enabled: true }).catch(() => {});
      try {
        await mouse(tabId, "mouseMoved", from.x, from.y);
        await mouse(tabId, "mousePressed", from.x, from.y, { button: "left", buttons: 1, clickCount: 1 });
        const steps = 12;
        for (let i = 1; i <= steps && !dragData; i++) {
          const x = from.x + ((to.x - from.x) * i) / steps;
          const y = from.y + ((to.y - from.y) * i) / steps;
          await mouse(tabId, "mouseMoved", x, y, { button: "left", buttons: 1 });
          await new Promise((r) => setTimeout(r, 16));
        }
        if (dragData) {
          for (const type of ["dragEnter", "dragOver", "drop"]) {
            await chrome.debugger.sendCommand({ tabId }, "Input.dispatchDragEvent", { type, x: to.x, y: to.y, data: dragData });
          }
        }
        await mouse(tabId, "mouseReleased", to.x, to.y, { button: "left", buttons: 1, clickCount: 1 });
      } finally {
        chrome.debugger.onEvent.removeListener(onDrag);
        await chrome.debugger.sendCommand({ tabId }, "Input.setInterceptDrags", { enabled: false }).catch(() => {});
      }
      return { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, html5: Boolean(dragData) };
    }

    case "page.text": {
      await ensureDebugger(params.tabId, params.blockedDomains || []);
      const tab = await chrome.tabs.get(params.tabId);
      const maxChars = params.maxChars || 6000;
      let raw;
      let source;
      if (params.withinBackendId) {
        const { nodes } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Accessibility.getFullAXTree");
        const scoped = buildSnapshot(nodes, {
          includeLandmarks: true,
          withinBackendId: params.withinBackendId,
          scopeMinElements: params.scopeMinElements ?? 12,
          maxElements: 1,
        });
        const rootId = scoped.scopeRootBackendId || params.withinBackendId;
        const { result } = await callOnNode(params.tabId, rootId, "function(){return this.innerText||this.textContent||''}");
        raw = result?.value;
        source = "scope";
      } else {
        const { result } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Runtime.evaluate", {
          expression: params.includeLandmarks
            ? "document.body ? document.body.innerText : ''"
            : "(() => { const m = document.querySelector('main,[role=main]'); return { t: (m || document.body).innerText, s: m ? 'main' : 'body' }; })()",
          returnByValue: true,
        });
        raw = params.includeLandmarks ? result?.value : result?.value?.t;
        source = params.includeLandmarks ? "body" : result?.value?.s;
      }
      return { url: tab.url || "", title: tab.title || "", source, ...cleanText(raw, maxChars) };
    }

    case "page.find": {
      await ensureDebugger(params.tabId, params.blockedDomains || []);
      const tab = await chrome.tabs.get(params.tabId);
      const { nodes } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Accessibility.getFullAXTree");
      const found = findElements(nodes, params.query, { limit: params.limit, includeLandmarks: params.includeLandmarks });
      const vp = await viewportMetrics(params.tabId).catch(() => null);
      await Promise.all(
        found.nodes.map(async (n) => {
          try {
            const { model } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "DOM.getBoxModel", {
              backendNodeId: n.backendDOMNodeId,
            });
            const b = model.border;
            const cy = (b[1] + b[5]) / 2;
            const cx = (b[0] + b[4]) / 2;
            if (vp && (cy < 0 || cy > vp.height || cx < 0 || cx > vp.width)) n.offscreen = true;
          } catch {
            n.hidden = true;
          }
        })
      );
      return { url: tab.url || "", title: tab.title || "", ...found };
    }

    case "page.setValue": {
      await ensureDebugger(params.tabId);
      const fn = `function(v){
        const el = this;
        const fire = () => { el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); };
        const role = (el.getAttribute && el.getAttribute('role')) || '';
        const truthy = v === true || v === 'true' || v === 'on' || v === 1 || v === '1' || v === 'checked';
        if (el.tagName === 'SELECT') {
          const opts = [...el.options];
          const wanted = Array.isArray(v) ? v.map(String) : [String(v)];
          const match = (o, w) => o.value === w || o.textContent.trim().toLowerCase() === w.toLowerCase();
          const picked = opts.filter(o => wanted.some(w => match(o, w)));
          if (!picked.length) throw new Error('Option not found: ' + wanted.join(', ') + '. Options: ' + opts.map(o => o.textContent.trim()).join(' | '));
          opts.forEach(o => { o.selected = picked.includes(o); });
          fire();
          return { value: picked.map(o => o.textContent.trim()).join(', ') };
        }
        if (el.type === 'checkbox' || el.type === 'radio') {
          if (el.checked !== truthy) el.click();
          return { checked: el.checked };
        }
        if (['checkbox','switch','radio','menuitemcheckbox'].includes(role)) {
          if ((el.getAttribute('aria-checked') === 'true') !== truthy) el.click();
          return { checked: el.getAttribute('aria-checked') === 'true' };
        }
        if (el.isContentEditable) {
          el.focus(); el.textContent = String(v); fire();
          return { value: el.textContent };
        }
        if ('value' in el) {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          el.focus();
          setter ? setter.call(el, String(v)) : (el.value = String(v));
          fire();
          return { value: el.value };
        }
        throw new Error('Element does not hold a value (' + el.tagName + '). Use page_click or page_type.');
      }`;
      const { object } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "DOM.resolveNode", {
        backendNodeId: params.backendDOMNodeId,
      });
      const res = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Runtime.callFunctionOn", {
        objectId: object.objectId,
        functionDeclaration: fn,
        arguments: [{ value: params.value }],
        returnByValue: true,
        userGesture: true,
      });
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description?.split("\n")[0] || res.exceptionDetails.text);
      }
      return res.result?.value;
    }

    case "page.evaluate": {
      await ensureDebugger(params.tabId, params.blockedDomains || []);
      let res;
      if (params.backendDOMNodeId) {
        const { object } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "DOM.resolveNode", {
          backendNodeId: params.backendDOMNodeId,
        });
        res = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Runtime.callFunctionOn", {
          objectId: object.objectId,
          functionDeclaration: `async function(){ const el = this; return (${params.code}\n); }`,
          returnByValue: true,
          awaitPromise: true,
          userGesture: true,
        });
      } else {
        res = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Runtime.evaluate", {
          expression: params.code,
          returnByValue: true,
          awaitPromise: true,
          userGesture: true,
          replMode: true, // allows top-level await and redeclaring let/const across calls
        });
      }
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Script error");
      }
      const r = res.result || {};
      return { type: r.type, value: r.value, description: r.value === undefined ? r.description : undefined };
    }

    case "page.upload": {
      await ensureDebugger(params.tabId);
      await chrome.debugger.sendCommand({ tabId: params.tabId }, "DOM.setFileInputFiles", {
        files: params.files,
        backendNodeId: params.backendDOMNodeId,
      });
      return { ok: true, files: params.files.length };
    }

    case "page.viewport": {
      await ensureDebugger(params.tabId);
      if (params.reset) {
        await chrome.debugger.sendCommand({ tabId: params.tabId }, "Emulation.clearDeviceMetricsOverride");
      } else {
        await chrome.debugger.sendCommand({ tabId: params.tabId }, "Emulation.setDeviceMetricsOverride", {
          width: params.width,
          height: params.height,
          deviceScaleFactor: params.deviceScaleFactor || 0,
          mobile: Boolean(params.mobile),
        });
      }
      return viewportMetrics(params.tabId);
    }

    case "page.scroll": {
      await ensureDebugger(params.tabId);
      if (params.backendDOMNodeId && !params.direction) {
        await getElementCenter(params.tabId, params.backendDOMNodeId); // scrolls it to the center
      } else {
        const amount = Math.abs(params.amount || 600);
        const dir = params.direction || "down";
        const deltaY = dir === "up" ? -amount : dir === "down" ? amount : 0;
        const deltaX = dir === "left" ? -amount : dir === "right" ? amount : 0;
        // Background (hidden) tabs never paint, and Chrome holds wheel events until
        // the next frame: scroll with JavaScript there instead.
        const { result: vis } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Runtime.evaluate", {
          expression: "document.visibilityState",
          returnByValue: true,
        });
        if (vis?.value === "hidden") {
          const js = `function(dx, dy){
            ${MAIN_SCROLLER_JS}
            let el = this && this.nodeType === 1 ? this : null;
            while (el && !(el.scrollHeight > el.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
            (el || mainScroller()).scrollBy(dx, dy);
          }`;
          if (params.backendDOMNodeId) {
            const { object } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "DOM.resolveNode", { backendNodeId: params.backendDOMNodeId });
            await chrome.debugger.sendCommand({ tabId: params.tabId }, "Runtime.callFunctionOn", {
              objectId: object.objectId, functionDeclaration: js, arguments: [{ value: deltaX }, { value: deltaY }],
            });
          } else {
            await chrome.debugger.sendCommand({ tabId: params.tabId }, "Runtime.evaluate", {
              expression: `(${js}).call(null, ${deltaX}, ${deltaY})`,
            });
          }
        } else {
          let at;
          if (params.backendDOMNodeId || typeof params.x === "number") at = await pointOf(params.tabId, params);
          else {
            const vp = await viewportMetrics(params.tabId).catch(() => ({ width: 800, height: 800 }));
            at = { x: Math.round(vp.width / 2), y: Math.round(vp.height / 2) };
          }
          await mouse(params.tabId, "mouseWheel", at.x, at.y, { deltaX, deltaY });
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      const { result } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Runtime.evaluate", {
        expression: `(() => { ${MAIN_SCROLLER_JS}; const el = mainScroller(); return [Math.round(el.scrollLeft), Math.round(el.scrollTop), el.clientHeight, el.scrollHeight]; })()`,
        returnByValue: true,
      });
      const [sx, sy, h, total] = result?.value || [];
      return { scrollX: sx, scrollY: sy, viewportHeight: h, pageHeight: total, atBottom: sy + h >= total - 4 };
    }

    case "page.waitFor": {
      await ensureDebugger(params.tabId);
      const start = Date.now();
      const timeout = params.timeoutMs || 10000;
      if (!params.text) {
        await new Promise((r) => setTimeout(r, Math.min(timeout, 10000)));
        return { matched: true, elapsedMs: Date.now() - start };
      }
      // Resolved inside the page on each DOM change: no polling round trips, no
      // repeated innerText of the whole page.
      const res = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Runtime.evaluate", {
        expression: `new Promise((resolve) => {
          const needle = ${JSON.stringify(params.text)};
          const has = () => (document.body?.innerText || "").includes(needle);
          if (has()) return resolve(true);
          let pending = false;
          const obs = new MutationObserver(() => {
            if (pending) return;
            pending = true;
            // setTimeout, not requestAnimationFrame: background tabs never paint frames.
            setTimeout(() => { pending = false; if (has()) { obs.disconnect(); clearTimeout(t); resolve(true); } }, 100);
          });
          obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
          const t = setTimeout(() => { obs.disconnect(); resolve(has()); }, ${Number(timeout)});
        })`,
        awaitPromise: true,
        returnByValue: true,
      });
      return { matched: res?.result?.value === true, elapsedMs: Date.now() - start };
    }

    case "page.screenshot": {
      await ensureDebugger(params.tabId);
      const vp = await viewportMetrics(params.tabId);
      let clip = { x: vp.pageX, y: vp.pageY, width: vp.width, height: vp.height };
      if (params.backendDOMNodeId) {
        await getElementCenter(params.tabId, params.backendDOMNodeId);
        const after = await viewportMetrics(params.tabId);
        const { model } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "DOM.getBoxModel", {
          backendNodeId: params.backendDOMNodeId,
        });
        const b = model.border;
        const pad = 8;
        clip = {
          x: Math.max(0, after.pageX + Math.min(b[0], b[6]) - pad),
          y: Math.max(0, after.pageY + Math.min(b[1], b[3]) - pad),
          width: Math.max(b[2], b[4]) - Math.min(b[0], b[6]) + pad * 2,
          height: Math.max(b[5], b[7]) - Math.min(b[1], b[3]) + pad * 2,
        };
      } else if (params.region) {
        const [x0, y0, x1, y1] = params.region;
        clip = { x: vp.pageX + x0, y: vp.pageY + y0, width: x1 - x0, height: y1 - y0 };
      }
      const scale = Math.min(1, (params.maxWidth || 1280) / clip.width);
      const format = params.format === "png" ? "png" : "jpeg";
      const { data } = await chrome.debugger.sendCommand({ tabId: params.tabId }, "Page.captureScreenshot", {
        format,
        ...(format === "jpeg" ? { quality: params.quality || 70 } : {}),
        clip: { ...clip, scale },
        captureBeyondViewport: Boolean(params.backendDOMNodeId),
      });
      return {
        dataBase64: data,
        mimeType: `image/${format}`,
        width: Math.round(clip.width * scale),
        height: Math.round(clip.height * scale),
        scale,
      };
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
      const copy = [...reqs];
      if (params.clear) networkBuffers.set(params.tabId, []);
      return copy;
    }

    case "extension.reload": {
      // Picks up a new version of the extension files; it reconnects on its own.
      setTimeout(() => chrome.runtime.reload(), 200);
      return { reloading: true, version: chrome.runtime.getManifest().version };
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

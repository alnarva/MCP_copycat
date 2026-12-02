// Pure accessibility-snapshot builder shared by the extension (service worker)
// and the hub tests. Input: CDP Accessibility.getFullAXTree nodes.
// Goal: return only what an agent needs, in as few tokens as possible.

export const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "menuitem",
  "tab",
  "option",
  "switch",
  "spinbutton",
  "slider",
  "listbox",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem",
]);

// Page chrome that repeats on every snapshot (site header, sidebars, footer).
const LANDMARK_ROLES = new Set(["banner", "navigation", "complementary", "contentinfo"]);
const SKIP_ROLES = new Set(["", "none", "generic", "InlineTextBox", "RootWebArea"]); // the page title is already in the header
const ZERO_WIDTH = /[​-‍⁠﻿]/g;

function propsOf(n) {
  return Object.fromEntries((n.properties || []).map((p) => [p.name, p.value?.value]));
}

/**
 * @param {Array} nodes CDP AX nodes (with nodeId/parentId/childIds)
 * @param {object} opts
 *   interactiveOnly   only buttons, links, textboxes...
 *   includeLandmarks  keep header/sidebars/footer/non-modal overlays (default false)
 *   withinBackendId   restrict to the smallest ancestor of this DOM node that holds
 *                     at least scopeMinElements kept elements (e.g. one feed post)
 *   aroundFocus       same, starting from the focused element
 *   scopeMinElements  default 12
 *   query             case-insensitive substring over "role name"
 *   maxElements       default 450
 */
export function buildSnapshot(nodes, opts = {}) {
  const byId = new Map();
  for (const n of nodes || []) byId.set(n.nodeId, n);

  const keepCache = new Map();
  const keepable = (n) => {
    if (!keepCache.has(n.nodeId)) keepCache.set(n.nodeId, keepableRaw(n));
    return keepCache.get(n.nodeId);
  };
  // A text node that only repeats its link/button/heading label costs tokens for nothing.
  const repeatsAncestor = (n, kept) => {
    if (kept.role !== "StaticText") return false;
    let cur = n.parentId ? byId.get(n.parentId) : null;
    for (let depth = 0; cur && depth < 4; depth++) {
      const k = keepable(cur);
      if (k && k.name) {
        const squash = (t) => t.toLowerCase().replace(/\s+/g, " ");
        return squash(k.name).includes(squash(kept.name));
      }
      cur = cur.parentId ? byId.get(cur.parentId) : null;
    }
    return false;
  };
  const keepableRaw = (n) => {
    if (n.ignored || !n.backendDOMNodeId) return null;
    let role = n.role?.value || "";
    const props0 = propsOf(n);
    // Focusable elements without a role (custom sliders, div buttons) are still
    // things an agent must be able to click or drag.
    if (role === "generic" && opts.interactiveOnly && props0.focusable && !props0.editable) role = "focusable";
    if (SKIP_ROLES.has(role)) return null;
    const name = String(n.name?.value || "").replace(ZERO_WIDTH, "").trim();
    const value = n.value?.value !== undefined ? String(n.value.value) : undefined;
    const interactive = INTERACTIVE_ROLES.has(role) || role === "focusable";
    if (opts.interactiveOnly && !interactive) return null;
    if (!name && !value && !interactive) return null;
    if (role === "StaticText" && /^[\d.,\s]+$/.test(name)) return null;
    const props = propsOf(n);
    return {
      role,
      name: name.slice(0, 240),
      value: value ? value.slice(0, 240) : undefined,
      focused: Boolean(props.focused),
      disabled: Boolean(props.disabled),
      backendDOMNodeId: n.backendDOMNodeId,
    };
  };

  // Landmark exclusion: a node is hidden if any ancestor is page chrome.
  const hiddenCache = new Map();
  const isChrome = (n) => {
    const role = n.role?.value || "";
    if (LANDMARK_ROLES.has(role)) return true;
    if (role === "dialog" || role === "alertdialog") return !propsOf(n).modal;
    return false;
  };
  const isHidden = (n) => {
    if (opts.includeLandmarks) return false;
    const chain = [];
    let cur = n;
    let result = false;
    while (cur) {
      if (hiddenCache.has(cur.nodeId)) {
        result = hiddenCache.get(cur.nodeId);
        break;
      }
      chain.push(cur.nodeId);
      if (isChrome(cur)) {
        result = true;
        break;
      }
      cur = cur.parentId ? byId.get(cur.parentId) : null;
    }
    for (const id of chain) hiddenCache.set(id, result);
    return result;
  };

  // Optional scope: pick a subtree root by climbing from an anchor node.
  let scopeIds = null;
  let anchor = null;
  if (opts.withinBackendId) {
    anchor = (nodes || []).find((n) => n.backendDOMNodeId === opts.withinBackendId);
  } else if (opts.aroundFocus) {
    // Page-level focus (nothing specific focused yet) is not a useful anchor.
    anchor = (nodes || []).find(
      (n) =>
        !n.ignored &&
        propsOf(n).focused &&
        n.backendDOMNodeId !== opts.ignoreFocusBackendId &&
        !["RootWebArea", "WebArea", "Iframe"].includes(n.role?.value || "")
    );
  }
  let scopeRootBackendId;
  if ((opts.withinBackendId || opts.aroundFocus) && !anchor) {
    return { nodes: [], truncated: false, scope: "not-found" };
  }
  if (anchor) {
    const min = opts.scopeMinElements ?? 12;
    const subtree = (root) => {
      const ids = new Set();
      const stack = [root.nodeId];
      while (stack.length) {
        const id = stack.pop();
        if (ids.has(id)) continue;
        ids.add(id);
        for (const c of byId.get(id)?.childIds || []) stack.push(c);
      }
      return ids;
    };
    const keptCount = (ids) => {
      let k = 0;
      for (const id of ids) {
        const n = byId.get(id);
        if (n && keepable(n) && !isHidden(n)) k++;
      }
      return k;
    };
    let cur = anchor;
    let ids = subtree(cur);
    while (keptCount(ids) < min && cur.parentId && byId.get(cur.parentId)) {
      const parent = byId.get(cur.parentId);
      const role = parent.role?.value || "";
      if (role === "RootWebArea" || role === "main") break; // never widen to the whole page
      cur = parent;
      ids = subtree(cur);
    }
    scopeIds = ids;
    // Nearest DOM-backed node of the scope root (page_text reads its innerText).
    let r = cur;
    while (r && !r.backendDOMNodeId && r.parentId) r = byId.get(r.parentId);
    scopeRootBackendId = r?.backendDOMNodeId;
  }

  const q = opts.query ? String(opts.query).toLowerCase() : null;
  const max = opts.maxElements ?? 450;
  // Context after an action: keep a window around the anchor (the focused editor
  // usually comes after the whole post text, so a plain cap would cut it off).
  if (anchor && opts.centerOnAnchor) {
    const all = buildSnapshot(nodes, { ...opts, centerOnAnchor: false, maxElements: 100000 });
    // centerOnRole: center on the last element of that role in the scope (e.g. the
    // comment editor a click just opened without giving it focus).
    const byRole = opts.centerOnRole ? all.nodes.filter((n) => n.role === opts.centerOnRole) : [];
    if (opts.centerOnRole && !byRole.length) return { nodes: [], truncated: false, scope: "role-not-found" };
    const centerId = byRole.length ? byRole[byRole.length - 1].backendDOMNodeId : anchor.backendDOMNodeId;
    let i = all.nodes.findIndex((n) => n.backendDOMNodeId === centerId);
    if (i < 0) i = all.nodes.length;
    const before = Math.floor(max * 0.6);
    const start = Math.max(0, Math.min(i - before, all.nodes.length - max));
    const nodesOut = all.nodes.slice(start, start + max);
    return { ...all, nodes: nodesOut, truncated: all.nodes.length > nodesOut.length };
  }
  const out = [];
  let truncated = false;
  for (const n of nodes || []) {
    if (scopeIds && !scopeIds.has(n.nodeId)) continue;
    const kept = keepable(n);
    if (!kept || isHidden(n) || repeatsAncestor(n, kept)) continue;
    if (q && !`${kept.role} ${kept.name}`.toLowerCase().includes(q)) continue;
    if (out.length >= max) {
      truncated = true;
      break;
    }
    out.push(kept);
  }
  return scopeRootBackendId ? { nodes: out, truncated, scopeRootBackendId } : { nodes: out, truncated };
}

// ---------------------------------------------------------------------------
// page_find: ranked search over the accessibility tree, deterministic (no LLM),
// with a short "context" label (the post/card each match belongs to).

export function normalizeText(s) {
  return String(s || "")
    .replace(ZERO_WIDTH, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim();
}

const STOP_WORDS = new Set(
  "de del la el los las un una unos unas en y o a al para por con que su sus the a an of to for in on and or with button boton".split(" ")
);
// Words that name a role, in Spanish and English.
const ROLE_WORDS = {
  boton: ["button"], botones: ["button"], button: ["button"], buttons: ["button"],
  enlace: ["link"], enlaces: ["link"], vinculo: ["link"], link: ["link"], links: ["link"],
  campo: ["textbox", "searchbox", "combobox", "spinbutton"], input: ["textbox", "searchbox", "combobox", "spinbutton"],
  numero: ["spinbutton"], number: ["spinbutton"], spinbutton: ["spinbutton"],
  deslizador: ["slider"], slider: ["slider"], lista: ["listbox", "list"], listbox: ["listbox"],
  cuadro: ["textbox", "searchbox"], editor: ["textbox"], textbox: ["textbox"], caja: ["textbox"],
  buscador: ["searchbox", "textbox", "combobox"], busqueda: ["searchbox", "textbox", "combobox"], search: ["searchbox", "textbox", "combobox"],
  casilla: ["checkbox"], checkbox: ["checkbox"], interruptor: ["switch"], switch: ["switch"],
  pestana: ["tab"], tab: ["tab"], opcion: ["option", "menuitem", "radio"], option: ["option"],
  desplegable: ["combobox", "listbox"], selector: ["combobox", "listbox"], select: ["combobox"], combobox: ["combobox"],
  titulo: ["heading"], encabezado: ["heading"], heading: ["heading"],
  imagen: ["image", "img"], image: ["image", "img"], menu: ["menuitem", "menu", "button"],
};

function tokens(q) {
  return normalizeText(q).split(/[^\p{L}\p{N}@#+.-]+/u).filter(Boolean);
}

/**
 * @returns {{nodes: Array, total: number}} best matches first; each node has
 *   role, name, value, focused, disabled, backendDOMNodeId, score, context
 */
export function findElements(nodes, query, opts = {}) {
  const words = tokens(query);
  const roleSet = new Set();
  const textWords = [];
  for (const w of words) {
    if (ROLE_WORDS[w]) ROLE_WORDS[w].forEach((r) => roleSet.add(r));
    else if (!STOP_WORDS.has(w)) textWords.push(w);
  }
  // A query made only of short words ("A", "de") still means that text.
  if (!textWords.length && !roleSet.size) textWords.push(...words);
  // "button Comentar" or "botón Comentar": the role word is consumed above.
  const phrase = textWords.join(" ");
  const all = buildSnapshot(nodes, {
    includeLandmarks: opts.includeLandmarks !== false,
    maxElements: 100000,
  }).nodes;

  const scored = [];
  all.forEach((n, order) => {
    const name = normalizeText(`${n.name} ${n.value || ""}`);
    let score = 0;
    if (textWords.length) {
      let hit = 0;
      for (const w of textWords) {
        if (!name.includes(w)) continue;
        hit += new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "u").test(name) ? 1 : 0.6;
      }
      const frac = hit / textWords.length;
      if (frac < 0.5) return;
      score += frac * 3;
      if (name === phrase) score += 2;
      else if (phrase.length > 2 && name.includes(phrase)) score += 1;
    } else if (!roleSet.size) {
      return;
    }
    if (roleSet.size) {
      if (roleSet.has(n.role)) score += 1.5;
      else if (!textWords.length) return;
      else score -= 1;
    }
    if (INTERACTIVE_ROLES.has(n.role)) score += 0.3;
    if (n.role === "StaticText") score -= 0.4; // prefer the control over its label text
    scored.push({ ...n, score, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  const limit = opts.limit ?? 15;
  const picked = scored.slice(0, limit);
  if (opts.withContext !== false) {
    // A label shared by every card ("Publicación en el feed") tells nothing apart:
    // take each card's first label that no other match shares.
    // Look at a few more matches than returned, so even limit:1 knows which labels repeat.
    const probe = scored.slice(0, Math.max(limit, 6));
    const probeCands = probe.map((n) => contextCandidates(nodes, n.backendDOMNodeId));
    const cands = probeCands.slice(0, picked.length);
    const seen = new Map();
    for (const list of probeCands) for (const c of new Set(list)) seen.set(c, (seen.get(c) || 0) + 1);
    picked.forEach((n, i) => {
      const list = cands[i];
      const label = list.find((c) => seen.get(c) === 1 && !GENERIC_LABEL.test(c)) || list.find((c) => !GENERIC_LABEL.test(c)) || list[0];
      if (label) n.context = label.length > 60 ? `${label.slice(0, 59)}…` : label;
    });
  }
  return { nodes: picked.map(({ order, ...n }) => n), total: scored.length };
}

// Headings sites repeat on every card, useless as context.
const GENERIC_LABEL = /^(publicaci[oó]n en el feed|feed post|post|publicaci[oó]n|anuncio|promocionado|sponsored)$/i;

// Labels of the card that holds the element, best first: headings, then links, then text.
function contextCandidates(nodes, backendId) {
  const scoped = buildSnapshot(nodes, {
    includeLandmarks: true,
    withinBackendId: backendId,
    scopeMinElements: 12,
    maxElements: 200,
  }).nodes.filter((n) => n.backendDOMNodeId !== backendId && n.name.length >= 3);
  return [
    ...scoped.filter((n) => n.role === "heading"),
    ...scoped.filter((n) => n.role === "link" && !/^\d/.test(n.name)),
    ...scoped.filter((n) => n.role === "StaticText"),
  ]
    .slice(0, 8)
    .map((n) => n.name);
}

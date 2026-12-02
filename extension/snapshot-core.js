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
]);

// Page chrome that repeats on every snapshot (site header, sidebars, footer).
const LANDMARK_ROLES = new Set(["banner", "navigation", "complementary", "contentinfo"]);
const SKIP_ROLES = new Set(["", "none", "generic", "InlineTextBox"]);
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

  const keepable = (n) => {
    if (n.ignored || !n.backendDOMNodeId) return null;
    const role = n.role?.value || "";
    if (SKIP_ROLES.has(role)) return null;
    const name = String(n.name?.value || "").replace(ZERO_WIDTH, "").trim();
    const value = n.value?.value !== undefined ? String(n.value.value) : undefined;
    const interactive = INTERACTIVE_ROLES.has(role);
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
        !["RootWebArea", "WebArea", "Iframe"].includes(n.role?.value || "")
    );
  }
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
  }

  const q = opts.query ? String(opts.query).toLowerCase() : null;
  const max = opts.maxElements ?? 450;
  const out = [];
  let truncated = false;
  for (const n of nodes || []) {
    if (scopeIds && !scopeIds.has(n.nodeId)) continue;
    const kept = keepable(n);
    if (!kept || isHidden(n)) continue;
    if (q && !`${kept.role} ${kept.name}`.toLowerCase().includes(q)) continue;
    if (out.length >= max) {
      truncated = true;
      break;
    }
    out.push(kept);
  }
  return { nodes: out, truncated };
}

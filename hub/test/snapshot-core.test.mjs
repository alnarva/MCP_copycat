import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildSnapshot } from "../../extension/snapshot-core.js";

// Minimal CDP Accessibility.getFullAXTree fixture shaped like a LinkedIn feed.
let nextId = 1;
const nodes = [];
function node(role, name, parent, extra = {}) {
  const id = String(nextId++);
  const n = {
    nodeId: id,
    parentId: parent?.nodeId,
    childIds: [],
    role: { value: role },
    name: { value: name },
    backendDOMNodeId: 1000 + Number(id),
    properties: extra.properties || [],
    ignored: false,
  };
  if (parent) parent.childIds.push(id);
  nodes.push(n);
  return n;
}

const root = node("RootWebArea", "Feed | LinkedIn", null, {
  properties: [{ name: "focused", value: { value: true } }],
});
const banner = node("banner", "", root);
node("link", "Mensajes, 1 notificación nueva", banner);
const side = node("complementary", "Barra lateral", root);
node("link", "sistad.pe", side);
node("link", "Aillu.app", side);
const main = node("main", "Contenido principal", root);
const post = node("generic", "", main);
node("link", "Nay Belaunzarán perfil", post);
node("StaticText", "Gemini en teléfonos de 2 GB de RAM", post);
node("StaticText", "​", post);
node("StaticText", "42", post);
const bar = node("generic", "", post);
const comentar = node("button", "Comentar", bar);
node("button", "Compartir", bar);
const comments = node("generic", "", post);
node("textbox", "Editor de texto para crear comentarios", comments, {
  properties: [{ name: "focused", value: { value: true } }],
});
const other = node("generic", "", main);
node("link", "500 LatAm", other);
node("button", "Comentar", other);
const chat = node("dialog", "Mensajes", root); // non-modal messaging overlay
node("button", "Redactar mensaje", chat);
const composer = node("dialog", "Crear publicación", root, {
  properties: [{ name: "modal", value: { value: true } }],
});
node("textbox", "Texto de la publicación", composer);

const names = (r) => r.nodes.map((n) => n.name);

describe("snapshot-core: token-lean accessibility snapshots", () => {
  it("drops banner, sidebars and non-modal overlays by default, keeps modal dialogs", () => {
    const r = buildSnapshot(nodes, {});
    assert.ok(!names(r).includes("sistad.pe"));
    assert.ok(!names(r).includes("Mensajes, 1 notificación nueva"));
    assert.ok(!names(r).includes("Redactar mensaje"));
    assert.ok(names(r).includes("Texto de la publicación"));
    assert.ok(names(r).includes("Gemini en teléfonos de 2 GB de RAM"));
  });

  it("can include landmarks on request", () => {
    const r = buildSnapshot(nodes, { includeLandmarks: true });
    assert.ok(names(r).includes("sistad.pe"));
    assert.ok(names(r).includes("Redactar mensaje"));
  });

  it("removes zero-width and number-only static text", () => {
    const r = buildSnapshot(nodes, {});
    assert.ok(!names(r).includes(""));
    assert.ok(!names(r).includes("42"));
  });

  it("scopes to the post that contains a given element", () => {
    const r = buildSnapshot(nodes, { withinBackendId: comentar.backendDOMNodeId, scopeMinElements: 4 });
    assert.deepEqual(names(r), [
      "Nay Belaunzarán perfil",
      "Gemini en teléfonos de 2 GB de RAM",
      "Comentar",
      "Compartir",
      "Editor de texto para crear comentarios",
    ]);
  });

  it("scopes around the focused element", () => {
    const r = buildSnapshot(nodes, { aroundFocus: true, scopeMinElements: 4 });
    assert.ok(names(r).includes("Nay Belaunzarán perfil"));
    assert.ok(!names(r).includes("500 LatAm"));
    assert.equal(r.nodes.find((n) => n.role === "textbox").focused, true);
  });

  it("filters by query over role and name, and caps size", () => {
    const r = buildSnapshot(nodes, { query: "comentar" });
    assert.equal(r.nodes.filter((n) => n.name === "Comentar").length, 2);
    assert.ok(r.nodes.every((n) => /comentar/i.test(`${n.role} ${n.name}`)));
    assert.equal(buildSnapshot(nodes, { maxElements: 3 }).nodes.length, 3);
    assert.equal(buildSnapshot(nodes, { maxElements: 3 }).truncated, true);
  });

  it("ignores page-level focus (RootWebArea) when scoping around focus", () => {
    const onlyRootFocused = nodes.map((n) =>
      n.role.value === "textbox" ? { ...n, properties: [] } : n
    );
    const r = buildSnapshot(onlyRootFocused, { aroundFocus: true });
    assert.equal(r.scope, "not-found");
  });
});

import { findElements } from "../../extension/snapshot-core.js";
import { parseKeyCombo, parseKeySequence } from "../../extension/input-core.js";

describe("snapshot-core: page_find ranking with context", () => {
  it("ranks controls over text, understands role words and labels each match with its card", () => {
    const r = findElements(nodes, "botón comentar");
    assert.equal(r.nodes[0].role, "button");
    assert.equal(r.nodes[0].name, "Comentar");
    assert.equal(r.nodes[0].context, "Nay Belaunzarán perfil");
    assert.ok(r.nodes.every((n) => n.name !== "Compartir"));
  });

  it("is accent and case insensitive and finds by role alone", () => {
    assert.equal(findElements(nodes, "TELEFONOS").nodes[0].name, "Gemini en teléfonos de 2 GB de RAM");
    const boxes = findElements(nodes, "editor");
    assert.equal(boxes.nodes[0].role, "textbox");
  });

  it("returns the scope root so page_text can read only that card", () => {
    const r = buildSnapshot(nodes, { withinBackendId: comentar.backendDOMNodeId, scopeMinElements: 4 });
    assert.equal(r.scopeRootBackendId, post.backendDOMNodeId);
  });
});

describe("input-core: key combos", () => {
  it("parses shortcuts, named keys and sequences", () => {
    assert.deepEqual(parseKeyCombo("ctrl+a"), { modifiers: 2, key: "a", code: "KeyA", windowsVirtualKeyCode: 65 });
    assert.equal(parseKeyCombo("Shift+Tab").modifiers, 8);
    assert.equal(parseKeyCombo("Enter").text, "\r");
    assert.equal(parseKeyCombo("shift+a").key, "A");
    assert.equal(parseKeyCombo("ctrl++").key, "+");
    assert.deepEqual(parseKeySequence("ctrl+a Backspace").map((k) => k.key), ["a", "Backspace"]);
    assert.throws(() => parseKeyCombo("hyper+x"), /Unknown modifier/);
  });
});

describe("snapshot-core: no repeated labels", () => {
  it("drops text that only repeats its link or button label", () => {
    let id = 5000;
    const mk = (role, name, parent) => {
      const n = { nodeId: String(++id), parentId: parent?.nodeId, childIds: [], role: { value: role }, name: { value: name }, backendDOMNodeId: id };
      if (parent) parent.childIds.push(n.nodeId);
      return n;
    };
    const r = mk("RootWebArea", "x");
    const link = mk("link", "Luis Alfredo Narváez Pinedo Tú Founder", r);
    const g = mk("generic", "", link);
    const t = mk("StaticText", "Luis Alfredo Narváez Pinedo Tú", g);
    const other = mk("StaticText", "Texto propio del post", r);
    const out = buildSnapshot([r, link, g, t, other], {}).nodes.map((n) => n.name);
    assert.deepEqual(out, ["Luis Alfredo Narváez Pinedo Tú Founder", "Texto propio del post"]);
  });
});

describe("snapshot-core: action context centered on the focused editor", () => {
  it("keeps the focused textbox even when the post text exceeds the cap", () => {
    let id = 9000;
    const mk = (role, name, parent, props) => {
      const n = { nodeId: String(++id), parentId: parent?.nodeId, childIds: [], role: { value: role }, name: { value: name }, backendDOMNodeId: id, properties: props || [] };
      if (parent) parent.childIds.push(n.nodeId);
      return n;
    };
    const root = mk("RootWebArea", "x");
    const post = mk("article", "post", root);
    const list = [root, post];
    for (let i = 0; i < 60; i++) list.push(mk("StaticText", `línea ${i} del post`, post));
    const box = mk("textbox", "Editor de comentarios", post, [{ name: "focused", value: { value: true } }]);
    list.push(box);
    const r = buildSnapshot(list, { aroundFocus: true, scopeMinElements: 15, maxElements: 40, centerOnAnchor: true });
    assert.equal(r.nodes.length, 40);
    assert.ok(r.nodes.some((n) => n.role === "textbox" && n.focused));
  });
});

describe("snapshot-core: unnamed controls", () => {
  it("keeps number inputs and sliders even without a name, and finds them by role word", () => {
    let id = 12000;
    const mk = (role, name, parent) => {
      const n = { nodeId: String(++id), parentId: parent?.nodeId, childIds: [], role: { value: role }, name: { value: name }, backendDOMNodeId: id };
      if (parent) parent.childIds.push(n.nodeId);
      return n;
    };
    const r = mk("RootWebArea", "x");
    const list = [r, mk("spinbutton", "", r), mk("slider", "", r)];
    const roles = buildSnapshot(list, { interactiveOnly: true }).nodes.map((n) => n.role);
    assert.deepEqual(roles, ["spinbutton", "slider"]);
    assert.equal(findElements(list, "campo número").nodes[0].role, "spinbutton");
  });
});

describe("snapshot-core: center on an unfocused editor", () => {
  it("centers the card context on its textbox, or reports none", () => {
    let id = 15000;
    const mk = (role, name, parent) => {
      const n = { nodeId: String(++id), parentId: parent?.nodeId, childIds: [], role: { value: role }, name: { value: name }, backendDOMNodeId: id };
      if (parent) parent.childIds.push(n.nodeId);
      return n;
    };
    const root = mk("RootWebArea", "x");
    const card = mk("article", "post", root);
    const list = [root, card];
    const btn = mk("button", "Comentar", card);
    list.push(btn);
    for (let i = 0; i < 60; i++) list.push(mk("StaticText", `comentario ${i}`, card));
    const opts = { withinBackendId: btn.backendDOMNodeId, scopeMinElements: 40, maxElements: 40, centerOnAnchor: true, centerOnRole: "textbox" };
    assert.equal(buildSnapshot(list, opts).scope, "role-not-found");
    list.push(mk("textbox", "Editor de comentarios", card));
    const r = buildSnapshot(list, opts);
    assert.equal(r.nodes.length, 40);
    assert.equal(r.nodes.at(-1).role, "textbox");
  });
});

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

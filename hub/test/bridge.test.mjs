import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { ExtensionBridge } from "../src/bridge.mjs";
import { loadConfig } from "../src/protocol.mjs";

describe("ExtensionBridge RFC 6455 WebSocket RPC & A11y ref isolation", () => {
  let server = null;
  let bridge = null;

  afterEach(async () => {
    if (bridge) await bridge.close();
    if (server && server.listening) {
      await new Promise((r) => server.close(() => r()));
    }
    bridge = null;
    server = null;
  });

  it("rejects unauthorized tokens", async () => {
    server = http.createServer();
    bridge = new ExtensionBridge("secret-token-12345678901234567890", loadConfig({}));
    bridge.attachUpgrade(server);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();

    await assert.rejects(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ext?token=bad`);
        ws.addEventListener("open", () => resolve());
        ws.addEventListener("error", () => reject(new Error("WS upgrade rejected")));
      }),
      /WS upgrade rejected/
    );
  });

  it("multiplexes concurrent calls, handles >100KB screenshot frames, and isolates refs per tabId", async () => {
    server = http.createServer();
    bridge = new ExtensionBridge("secret-token-12345678901234567890", loadConfig({}));
    bridge.attachUpgrade(server);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();

    const extWs = new WebSocket(
      `ws://127.0.0.1:${port}/ext?token=secret-token-12345678901234567890`
    );
    await new Promise((r) => extWs.addEventListener("open", () => r(), { once: true }));

    const largeBase64 = "A".repeat(140_000);

    extWs.addEventListener("message", (ev) => {
      const req = JSON.parse(String(ev.data));
      if (req.method === "page.screenshot") {
        extWs.send(JSON.stringify({ id: req.id, ok: true, result: { dataBase64: largeBase64 } }));
        return;
      }
      setTimeout(() => {
        extWs.send(JSON.stringify({ id: req.id, ok: true, result: { echoed: req.params } }));
      }, req.params?.delayMs ?? 5);
    });

    const [resA, resB, shot] = await Promise.all([
      bridge.call("tabs.ping", { agent: "agent-alpha", delayMs: 25 }),
      bridge.call("tabs.ping", { agent: "agent-beta", delayMs: 5 }),
      bridge.call("page.screenshot", { tabId: 10 }),
    ]);

    assert.equal(resA.echoed.agent, "agent-alpha");
    assert.equal(resB.echoed.agent, "agent-beta");
    assert.equal(shot.dataBase64.length, 140_000);

    const snapTab10 = bridge.storeSnapshotRefs(10, [
      { role: "button", name: "Comentar", backendDOMNodeId: 501 },
    ]);
    const snapTab20 = bridge.storeSnapshotRefs(20, [
      { role: "textbox", name: "Escribe un mensaje", backendDOMNodeId: 999 },
    ]);

    assert.equal(snapTab10[0].ref, "e1");
    assert.equal(snapTab20[0].ref, "e1");
    assert.equal(bridge.resolveRef(10, "e1").backendDOMNodeId, 501);
    assert.equal(bridge.resolveRef(20, "e1").backendDOMNodeId, 999);

    extWs.close();
  });
});

describe("Multi-browser routing (Chrome + Brave connected at once)", () => {
  it("keeps both peers, prefers Chrome by default, and routes tab calls to the owning browser", async () => {
    const server = http.createServer();
    const bridge = new ExtensionBridge("secret-token-12345678901234567890", loadConfig({}));
    bridge.attachUpgrade(server);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();

    const connect = async (browser, tabIds) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/ext?token=secret-token-12345678901234567890&browser=${browser}`
      );
      await new Promise((r) => ws.addEventListener("open", () => r(), { once: true }));
      ws.addEventListener("message", (ev) => {
        const req = JSON.parse(String(ev.data));
        let result;
        if (req.method === "tabs.list") result = tabIds.map((tabId) => ({ tabId }));
        else if (req.method === "tabs.open") result = { tabId: tabIds[0], url: req.params.url };
        else result = { browser, tabId: req.params.tabId };
        ws.send(JSON.stringify({ id: req.id, ok: true, result }));
      });
      return ws;
    };

    try {
      const chrome = await connect("chrome", [100, 101]);
      const brave = await connect("brave", [900]); // connects last: must NOT kick Chrome
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(chrome.readyState, WebSocket.OPEN);
      assert.equal(brave.readyState, WebSocket.OPEN);
      assert.deepEqual(bridge.connectedBrowsers().sort(), ["brave", "chrome"]);

      // Calls without a tab go to the preferred browser (Chrome).
      const opened = await bridge.call("tabs.open", { url: "https://example.com" });
      assert.equal(opened.tabId, 100);
      assert.equal((await bridge.call("page.snapshot", { tabId: 100 })).browser, "chrome");

      // A Brave tab learned via an explicit browser listing is routed to Brave.
      await bridge.call("tabs.list", {}, { browser: "brave" });
      assert.equal((await bridge.call("page.snapshot", { tabId: 900 })).browser, "brave");

      // If Chrome leaves, Brave takes over the default route.
      chrome.close();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal((await bridge.call("page.snapshot", {})).browser, "brave");
      brave.close();
    } finally {
      await bridge.close();
      await new Promise((r) => server.close(() => r()));
    }
  });
});

describe("Ref maps for partial snapshots", () => {
  it("full snapshots reset refs; partial ones append and reuse refs for the same node", () => {
    const bridge = new ExtensionBridge("secret-token-12345678901234567890", loadConfig({}));
    const full = bridge.storeSnapshotRefs(7, [
      { role: "button", name: "Comentar", backendDOMNodeId: 10 },
      { role: "link", name: "Autor", backendDOMNodeId: 11 },
    ]);
    assert.deepEqual(full.map((n) => n.ref), ["e1", "e2"]);

    const partial = bridge.storeSnapshotRefs(
      7,
      [
        { role: "link", name: "Autor", backendDOMNodeId: 11 },
        { role: "textbox", name: "Editor", backendDOMNodeId: 12 },
      ],
      { append: true }
    );
    assert.deepEqual(partial.map((n) => n.ref), ["e2", "e3"]);
    assert.equal(bridge.resolveRef(7, "e1").backendDOMNodeId, 10); // old refs still valid
    assert.equal(bridge.resolveRef(7, "e3").backendDOMNodeId, 12);

    const again = bridge.storeSnapshotRefs(7, [{ role: "button", name: "X", backendDOMNodeId: 99 }]);
    assert.deepEqual(again.map((n) => n.ref), ["e1"]);
    assert.throws(() => bridge.resolveRef(7, "e3"), /Unknown ref/);
  });
});

describe("Ephemeral ref maps (no lingering page content)", () => {
  it("keeps only a short label, expires idle maps and can be cleared per tab", () => {
    const bridge = new ExtensionBridge("secret-token-12345678901234567890", loadConfig({}));
    const long = "x".repeat(300);
    bridge.storeSnapshotRefs(5, [{ role: "StaticText", name: long, backendDOMNodeId: 1 }]);
    assert.ok(bridge.resolveRef(5, "e1").name.length <= 60);

    bridge.clearRefs(5);
    assert.throws(() => bridge.resolveRef(5, "e1"), /No snapshot cached/);

    bridge.storeSnapshotRefs(6, [{ role: "button", name: "Ok", backendDOMNodeId: 2 }]);
    bridge.refTtlMs = 0; // force expiry
    assert.throws(() => bridge.resolveRef(6, "e1"), /No snapshot cached|expired/);
    assert.equal(bridge.tabRefs.size, 0);
  });
});

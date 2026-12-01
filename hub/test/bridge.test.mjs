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

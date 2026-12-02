import crypto from "node:crypto";
import { verifyTokenConstantTime } from "./token.mjs";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

class MinimalWsPeer {
  constructor(socket, onMessage, onClose) {
    this.socket = socket;
    this.open = true;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];

    socket.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.#drain(onMessage, onClose);
    });

    socket.on("close", () => {
      if (this.open) {
        this.open = false;
        onClose();
      }
    });

    socket.on("error", () => {
      this.close();
    });
  }

  #drain(onMessage, onClose) {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buffer.length < 10) return;
        len = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskBytes = masked ? 4 : 0;
      const total = offset + maskBytes + len;
      if (this.buffer.length < total) return;

      const payload = Buffer.from(this.buffer.subarray(offset + maskBytes, total));
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= mask[i & 3];
        }
      }

      this.buffer = this.buffer.subarray(total);

      if (opcode === 0x8) {
        // Close frame
        this.close();
        onClose();
        return;
      } else if (opcode === 0x9) {
        // Ping -> Pong
        if (this.open) this.socket.write(encodeWsFrame(0x0a, payload));
      } else if (opcode === 0x0a) {
        // Pong
      } else if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        this.fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragments);
          this.fragments = [];
          onMessage(full.toString("utf8"));
        }
      }
    }
  }

  sendText(str) {
    if (!this.open) throw new Error("WebSocket is not open");
    this.socket.write(encodeWsFrame(0x01, Buffer.from(str, "utf8")));
  }

  ping() {
    if (this.open) {
      this.socket.write(encodeWsFrame(0x09, Buffer.alloc(0)));
    }
  }

  close() {
    if (!this.open) return;
    this.open = false;
    try {
      this.socket.write(encodeWsFrame(0x08, Buffer.alloc(0)));
      this.socket.end();
    } catch {}
  }
}

export class ExtensionBridge {
  constructor(authToken, config) {
    this.authToken = authToken;
    this.config = config;
    // Several browsers (e.g. Chrome + Brave) may run the extension at once.
    // Each keeps its own connection; calls without a tab go to the preferred one.
    this.peers = new Map(); // peerId -> { peer, browser, connectedAt }
    this.tabOwner = new Map(); // tabId -> peerId
    this.pending = new Map();
    // tabId -> Map(ref -> {backendDOMNodeId, role, short label}). In memory only,
    // dropped on navigation/close and after refTtlMs idle: no page content lingers.
    this.tabRefs = new Map();
    this.refsTouched = new Map(); // tabId -> last use (ms)
    this.refTtlMs = Number(config?.refTtlMs ?? 5 * 60_000);
    this.pingTimer = null;
  }

  attachUpgrade(server) {
    server.on("upgrade", (req, socket) => {
      try {
        const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
        if (url.pathname !== "/ext") {
          socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
          socket.destroy();
          return;
        }

        const origin = req.headers.origin || "";
        if (origin && !origin.startsWith("chrome-extension://")) {
          socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
          socket.destroy();
          return;
        }

        const candidate =
          url.searchParams.get("token") ||
          (req.headers.authorization?.startsWith("Bearer ")
            ? req.headers.authorization.slice(7)
            : "");

        if (!candidate || !verifyTokenConstantTime(this.authToken, candidate)) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }

        const key = req.headers["sec-websocket-key"];
        if (!key) {
          socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
          socket.destroy();
          return;
        }

        const accept = crypto
          .createHash("sha1")
          .update(key + WS_GUID)
          .digest("base64");

        socket.write(
          [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Accept: ${accept}`,
            "\r\n",
          ].join("\r\n")
        );

        socket.setNoDelay(true);
        const browser = (url.searchParams.get("browser") || "chrome").toLowerCase().slice(0, 32);
        this.#onPeerConnected(socket, browser);
      } catch {
        socket.destroy();
      }
    });
  }

  #onPeerConnected(socket, browser) {
    const peerId = crypto.randomUUID();

    const peer = new MinimalWsPeer(
      socket,
      (raw) => {
        try {
          const msg = JSON.parse(raw);
          if (!msg?.id) return;
          const entry = this.pending.get(msg.id);
          if (!entry || entry.peerId !== peerId) return;
          clearTimeout(entry.timer);
          this.pending.delete(msg.id);

          if (msg.ok) {
            this.#learnTabOwners(peerId, msg.result);
            entry.resolve(msg.result);
          } else {
            entry.reject(
              new Error(`[${msg.error?.code || "EXT_ERR"}] ${msg.error?.message || "Extension error"}`)
            );
          }
        } catch {}
      },
      () => {
        this.peers.delete(peerId);
        for (const [tabId, owner] of this.tabOwner) {
          if (owner === peerId) this.tabOwner.delete(tabId);
        }
        for (const [id, entry] of this.pending.entries()) {
          if (entry.peerId !== peerId) continue;
          clearTimeout(entry.timer);
          entry.reject(new Error(`${browser} extension disconnected while executing command.`));
          this.pending.delete(id);
        }
      }
    );

    this.peers.set(peerId, { peer, browser, connectedAt: Date.now() });

    if (!this.pingTimer) {
      this.pingTimer = setInterval(() => {
        for (const { peer: p } of this.peers.values()) if (p.open) p.ping();
      }, 20_000);
      this.pingTimer.unref?.();
    }
  }

  #learnTabOwners(peerId, result) {
    const remember = (t) => {
      if (t && Number.isInteger(t.tabId)) this.tabOwner.set(t.tabId, peerId);
    };
    if (Array.isArray(result)) result.forEach(remember);
    else remember(result);
  }

  #openPeers() {
    return [...this.peers.entries()].filter(([, e]) => e.peer.open);
  }

  #pickPeer(params, opts) {
    const open = this.#openPeers();
    if (open.length === 0) return null;

    if (opts.browser) {
      const wanted = String(opts.browser).toLowerCase();
      const match = open.filter(([, e]) => e.browser === wanted);
      if (match.length === 0) {
        throw new Error(
          `Browser "${wanted}" is not connected. Connected: ${this.connectedBrowsers().join(", ")}.`
        );
      }
      return match[match.length - 1];
    }

    if (params && Number.isInteger(params.tabId)) {
      const owner = this.tabOwner.get(params.tabId);
      const entry = owner && this.peers.get(owner);
      if (entry?.peer.open) return [owner, entry];
    }

    const preferred = (this.config.preferredBrowser || "chrome").toLowerCase();
    const pref = open.filter(([, e]) => e.browser === preferred);
    if (pref.length) return pref[pref.length - 1];
    return open[open.length - 1];
  }

  isConnected() {
    return this.#openPeers().length > 0;
  }

  connectedBrowsers() {
    return this.#openPeers().map(([, e]) => e.browser);
  }

  call(method, params = {}, opts = {}) {
    let picked;
    try {
      picked = this.#pickPeer(params, opts);
    } catch (err) {
      return Promise.reject(err);
    }
    if (!picked) {
      return Promise.reject(
        new Error(
          "Copycat extension is not connected. Open Chrome, click the Copycat icon, and verify the pairing token."
        )
      );
    }
    const [peerId, { peer }] = picked;

    const id = crypto.randomUUID();
    const payload = JSON.stringify({ id, method, params });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout (${this.config.cmdTimeoutMs}ms) waiting for "${method}".`));
      }, this.config.cmdTimeoutMs);

      this.pending.set(id, { resolve, reject, timer, peerId });

      try {
        peer.sendText(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  // Full snapshots start a fresh ref map. Partial ones (scoped, query, action
  // context) append to it, reusing the ref of any node already mapped, so refs
  // from the last full snapshot stay valid.
  clearRefs(tabId) {
    this.tabRefs.delete(tabId);
    this.refsTouched.delete(tabId);
  }

  #sweepRefs() {
    const now = Date.now();
    for (const [tabId, at] of this.refsTouched) {
      if (now - at >= this.refTtlMs) this.clearRefs(tabId);
    }
  }

  storeSnapshotRefs(tabId, nodes, { append = false } = {}) {
    this.#sweepRefs();
    this.refsTouched.set(tabId, Date.now());
    let map = append ? this.tabRefs.get(tabId) : null;
    if (!map) map = new Map();
    const byBackend = new Map();
    let next = 1;
    for (const [ref, t] of map) {
      byBackend.set(t.backendDOMNodeId, ref);
      next = Math.max(next, Number(ref.slice(1)) + 1);
    }
    const enriched = nodes.map((node) => {
      let ref = byBackend.get(node.backendDOMNodeId);
      if (!ref) {
        ref = `e${next++}`;
        byBackend.set(node.backendDOMNodeId, ref);
        map.set(ref, {
          tabId,
          backendDOMNodeId: node.backendDOMNodeId,
          role: node.role,
          name: String(node.name || "").slice(0, 60),
        });
      }
      return { ...node, ref };
    });
    this.tabRefs.set(tabId, map);
    return enriched;
  }

  resolveRef(tabId, ref) {
    this.#sweepRefs();
    if (this.tabRefs.has(tabId)) this.refsTouched.set(tabId, Date.now());
    const map = this.tabRefs.get(tabId);
    if (!map) {
      throw new Error(`No snapshot cached for tabId=${tabId}. Run page_snapshot first.`);
    }
    const target = map.get(ref);
    if (!target) {
      throw new Error(
        `Unknown ref="${ref}" on tabId=${tabId}. Run page_snapshot again to refresh element refs.`
      );
    }
    return target;
  }

  async close() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    for (const { peer } of this.peers.values()) peer.close();
    this.peers.clear();
  }
}

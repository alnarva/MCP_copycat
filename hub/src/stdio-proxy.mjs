import readline from "node:readline";

const targetUrl = process.env.DEBCHROME_MCP_URL || "http://127.0.0.1:19222/mcp";
let sessionId = null;

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

// Serialize lines so initialize completes and captures sessionId before subsequent calls
let chain = Promise.resolve();

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  chain = chain.then(async () => {
    try {
      const headers = { "Content-Type": "application/json" };
      if (sessionId) headers["Mcp-Session-Id"] = sessionId;

      const res = await fetch(targetUrl, {
        method: "POST",
        headers,
        body: trimmed,
      });

      const returnedSession = res.headers.get("mcp-session-id");
      if (returnedSession) sessionId = returnedSession;

      if (res.status === 202) return;
      const text = (await res.text()).trim();
      if (text) {
        process.stdout.write(`${text}\n`);
      }
    } catch (err) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed?.id !== undefined) {
          process.stdout.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: parsed.id,
              error: {
                code: -32603,
                message: `DEBChrome stdio bridge error: ${err instanceof Error ? err.message : String(err)}`,
              },
            }) + "\n"
          );
        }
      } catch {}
    }
  });
});

rl.on("close", async () => {
  await chain;
  if (sessionId) {
    await fetch(targetUrl, {
      method: "DELETE",
      headers: { "Mcp-Session-Id": sessionId },
    }).catch(() => {});
  }
  process.exit(0);
});

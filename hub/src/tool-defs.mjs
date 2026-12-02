// Tool schemas, kept terse on purpose: every agent pays for this list on every
// session, so each word here must earn its tokens.
const N = { type: "number" };
const S = { type: "string" };
const B = { type: "boolean" };
const d = (base, description) => ({ ...base, description });
const tool = (name, description, properties = {}, required) => ({
  name,
  description,
  inputSchema: { type: "object", properties, ...(required ? { required } : {}) },
});
const tab = { tabId: N };
const target = { ref: S, x: d(N, "viewport x if no ref"), y: N };

export const TOOL_DEFINITIONS = [
  tool("skills_list", "List style/publishing skills. Call before writing or publishing anything."),
  tool("skill_read", "Read one skill (from skills_list) and follow it.", { name: S }, ["name"]),
  tool("tabs_list", "List tabs (tabId, title, url, agent group).", { onlyAgentGroup: B, browser: S }),
  tool("tab_open", "Open a background tab in the Copycat group; it becomes this session's tab.", { url: S, active: d(B, "default false: never steal focus"), browser: S }, ["url"]),
  tool("tab_close", "Close a tab (personal tabs need force).", { ...tab, force: B }),
  tool("browsers_list", "Connected browsers and the default one."),
  tool("browser_select", "Use this browser for tab_open/tabs_list in this session.", { browser: S }, ["browser"]),
  tool("extension_reload", "Reload the Copycat extension after its files changed.", { browser: S }),
  tool("page_navigate", 'Go to url, or "back", "forward", "reload".', { url: S, ...tab }, ["url"]),
  tool(
    "page_snapshot",
    "Accessibility tree with refs (e1…), without site header/sidebars. Prefer narrow calls: query (matching elements) or withinRef (one post/card). Full snapshots reset refs.",
    {
      ...tab,
      query: d(S, "substring of role+name"),
      withinRef: S,
      interactiveOnly: B,
      includeLandmarks: B,
      scopeMinElements: d(N, "default 12"),
      maxElements: d(N, "default 300"),
    }
  ),
  tool("page_find", 'Cheapest way to locate: words like "botón Comentar" or "search box". Ranked refs with the card each belongs to; flags off-screen.', { query: S, limit: d(N, "default 10"), ...tab }, ["query"]),
  tool("page_text", "Clean text of the main content, or of one post/card with withinRef. For reading; refs come from page_find/page_snapshot.", { withinRef: S, maxChars: d(N, "default 4000"), includeLandmarks: B, ...tab }),
  tool(
    "page_click",
    "Native click on a ref or x/y without moving the user's cursor; clicks through covering bars. Returns the focused area.",
    {
      ...target,
      button: { type: "string", enum: ["left", "right", "middle"] },
      clickCount: d(N, "2 double, 3 triple"),
      modifiers: { type: "array", items: { type: "string", enum: ["ctrl", "shift", "alt", "meta"] } },
      returnContext: d(B, "default true"),
      ...tab,
    }
  ),
  tool("page_hover", "Hover a ref or x/y (menus, tooltips).", { ...target, returnContext: B, ...tab }),
  tool("page_drag", "Drag from fromRef/fromX,fromY to toRef/toX,toY.", { fromRef: S, fromX: N, fromY: N, toRef: S, toX: N, toY: N, ...tab }),
  tool(
    "page_type",
    "Insert text into a ref (or the focused element). Works with React/Lexical/LinkedIn editors. Returns the focused area.",
    { ref: S, text: S, clear: B, submit: d(B, "press Enter after"), returnContext: d(B, "default true"), ...tab },
    ["text"]
  ),
  tool("page_press_key", 'Keys: "Enter", "Escape", "ctrl+a", "shift+Tab", sequences "ctrl+a Backspace".', { key: S, repeat: N, ...tab }, ["key"]),
  tool(
    "page_scroll",
    "Scroll the page, or the area under ref/x,y; ref alone centers that element. Reports position and atBottom.",
    { direction: { type: "string", enum: ["up", "down", "left", "right"] }, amount: d(N, "px, default 600"), ...target, ...tab }
  ),
  tool("page_wait_for", "Wait until text appears (or just wait timeoutMs, max 10000).", { text: S, timeoutMs: d(N, "default 10000"), ...tab }),
  tool(
    "page_screenshot",
    "JPEG of the tab, one element (ref) or a region [x0,y0,x1,y1]. Costly: prefer page_find/page_text; use ref to capture only what matters.",
    {
      ref: S,
      region: { type: "array", items: N },
      maxWidth: d(N, "default 1024"),
      format: { type: "string", enum: ["jpeg", "png"] },
      quality: N,
      saveTo: d(S, "also write to this file"),
      ...tab,
    }
  ),
  tool("page_set_value", "Set select (text/value), checkbox/radio/switch (true/false), input, textarea or contenteditable.", { ref: S, value: { type: ["string", "number", "boolean", "array"] }, ...tab }, ["ref", "value"]),
  tool("page_evaluate", "Run JS in the page (await ok; `el` = ref element). Never read cookies, tokens or passwords.", { code: S, ref: S, maxChars: N, ...tab }, ["code"]),
  tool("page_upload", "Attach local files (absolute paths) to a file input ref.", { ref: S, files: { type: "array", items: S }, ...tab }, ["ref", "files"]),
  tool("page_viewport", "Emulate a viewport size in this tab only (reset:true restores).", { width: N, height: N, mobile: B, reset: B, ...tab }),
  tool(
    "page_record",
    'Record a GIF: "start", act normally (frames after each action), "stop" saves it. "frame" adds one.',
    { action: { type: "string", enum: ["start", "stop", "frame", "status"] }, file: S, frameDelayMs: N, maxWidth: N, ...tab },
    ["action"]
  ),
  tool("console_logs", "Console messages and exceptions.", { pattern: d(S, "regex"), onlyErrors: B, limit: d(N, "default 30"), clear: B, ...tab }),
  tool("network_requests", "Network requests (status, method, type, url; secrets redacted).", { urlPattern: S, onlyErrors: B, limit: d(N, "default 30"), clear: B, ...tab }),
  tool(
    "batch",
    'Run several tools in one call: actions [{"tool":"page_click","args":{...}}]. Stops on first error. onlyLast returns only the last result.',
    { actions: { type: "array", items: { type: "object" } }, stopOnError: B, onlyLast: B },
    ["actions"]
  ),
];

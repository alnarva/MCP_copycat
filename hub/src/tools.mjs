import { assertAllowedUrl } from "./protocol.mjs";
import { listSkills, readSkill } from "./skills.mjs";

export const TOOL_DEFINITIONS = [
  {
    name: "skills_list",
    description:
      "List Copycat skills (writing style and publishing rules, e.g. LinkedIn voice). Call before writing or publishing anything on a site, then load the relevant ones with skill_read.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "skill_read",
    description:
      "Read the full instructions of one Copycat skill by name (from skills_list). Follow them when drafting or publishing.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Skill name, e.g. publicar-linkedin" } },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "tabs_list",
    description:
      "List open Chrome tabs with their tabId, title, URL, and whether they belong to the Copycat agent group.",
    inputSchema: {
      type: "object",
      properties: {
        onlyAgentGroup: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
  },
  {
    name: "tab_open",
    description:
      "Open a new tab inside the Copycat tab group (in background by default so it never steals focus) and set it as this agent's default tab.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full http/https URL to open" },
        active: {
          type: "boolean",
          default: false,
          description: "Keep false to work silently in background",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "tab_close",
    description: "Close a tab. Protects personal non-agent tabs unless force=true.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number" },
        force: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
  },
  {
    name: "page_navigate",
    description: "Navigate a tab to a new URL and wait for initial load.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string" },
        tabId: { type: "number" },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "page_snapshot",
    description:
      "Capture the live Accessibility Tree with stable refs (e1, e2...). Token-lean by default: site header, sidebars, footer and non-modal overlays are omitted. Prefer narrow calls: withinRef (only the post/card containing that ref), query (only matching elements) and maxElements. Full snapshots reset refs; scoped/query ones keep earlier refs valid.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number" },
        interactiveOnly: { type: "boolean", default: false },
        includeLandmarks: {
          type: "boolean",
          default: false,
          description: "Also return header, sidebars, footer and chat overlays",
        },
        withinRef: {
          type: "string",
          description: "Only the smallest container (e.g. one feed post) around this ref",
        },
        scopeMinElements: { type: "number", default: 12 },
        query: { type: "string", description: "Case-insensitive filter over role + name" },
        maxElements: { type: "number", default: 450 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "page_click",
    description:
      "Perform a native CDP mouse click (isTrusted: true) on an element ref from page_snapshot without moving the user's physical cursor.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Element reference from page_snapshot, e.g. 'e12'" },
        tabId: { type: "number" },
        doubleClick: { type: "boolean", default: false },
        returnContext: {
          type: "boolean",
          default: true,
          description: "Return the small area around the focused element afterwards (saves a snapshot)",
        },
      },
      required: ["ref"],
      additionalProperties: false,
    },
  },
  {
    name: "page_type",
    description:
      "Focus an element ref and insert text via native CDP Input.insertText (works with React, Lexical on WhatsApp Web/Facebook, and LinkedIn editors).",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        text: { type: "string" },
        clear: { type: "boolean", default: false },
        submit: { type: "boolean", default: false, description: "Press Enter after typing" },
        tabId: { type: "number" },
        returnContext: {
          type: "boolean",
          default: true,
          description: "Return the small area around the focused element afterwards (saves a snapshot)",
        },
      },
      required: ["ref", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "page_press_key",
    description:
      "Send a native keyboard key press (Enter, Escape, Tab, ArrowDown, ArrowUp, PageDown, Backspace) to the tab.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string" },
        tabId: { type: "number" },
      },
      required: ["key"],
      additionalProperties: false,
    },
  },
  {
    name: "page_scroll",
    description: "Scroll the page up or down in the background using CDP mouseWheel events.",
    inputSchema: {
      type: "object",
      properties: {
        direction: { type: "string", enum: ["up", "down"] },
        amount: { type: "number", default: 600 },
        tabId: { type: "number" },
      },
      required: ["direction"],
      additionalProperties: false,
    },
  },
  {
    name: "page_wait_for",
    description: "Wait until specific text appears on the page or for a short delay.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        timeoutMs: { type: "number", default: 10000 },
        tabId: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "page_screenshot",
    description: "Capture a PNG screenshot of the tab via CDP Page.captureScreenshot.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "console_logs",
    description: "Read captured console messages and runtime exceptions for the tab.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number" },
        clear: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
  },
  {
    name: "network_requests",
    description: "Read captured HTTP/XHR/Fetch network requests and status codes for the tab.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number" },
        onlyErrors: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
  },
];

function formatNodes(nodes) {
  return nodes
    .map((n) => {
      const parts = [`[${n.ref}] ${n.role}`];
      // One element per line: escape line breaks so values never split a row.
      const flat = (v) => String(v).replace(/\r?\n/g, "\\n");
      if (n.name) parts.push(`"${flat(n.name)}"`);
      if (n.value && n.value.trim()) parts.push(`value="${flat(n.value)}"`);
      if (n.focused) parts.push("(focused)");
      if (n.disabled) parts.push("(disabled)");
      return parts.join(" ");
    })
    .join("\n");
}

export function createSessionToolExecutor(bridge, config, onTabAssigned) {
  let sessionTabId = null;

  const setSessionTab = (id) => {
    sessionTabId = id;
    onTabAssigned?.(id);
  };

  const resolveTabId = (explicit) => {
    const id = explicit ?? sessionTabId;
    if (!id) {
      throw new Error(
        "No active tab assigned to this agent session yet. Call tab_open first or pass an explicit tabId from tabs_list."
      );
    }
    return id;
  };

  return async function executeTool(name, args = {}) {
    switch (name) {
      case "skills_list":
        return { content: [{ type: "text", text: JSON.stringify(listSkills(), null, 2) }] };

      case "skill_read":
        return { content: [{ type: "text", text: readSkill(args.name) }] };

      case "tabs_list": {
        const tabs = await bridge.call("tabs.list", {
          onlyAgentGroup: Boolean(args.onlyAgentGroup),
          groupTitle: config.groupTitle,
        });
        return { content: [{ type: "text", text: JSON.stringify(tabs, null, 2) }] };
      }

      case "tab_open": {
        assertAllowedUrl(args.url, config.blockedDomains);
        const res = await bridge.call("tabs.open", {
          url: args.url,
          active: Boolean(args.active),
          groupTitle: config.groupTitle,
          groupColor: config.groupColor,
        });
        setSessionTab(res.tabId);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "tab_close": {
        const targetId = resolveTabId(args.tabId);
        bridge.clearRefs(targetId); // old refs are meaningless after this
        const res = await bridge.call("tabs.close", {
          tabId: targetId,
          force: Boolean(args.force),
          groupTitle: config.groupTitle,
        });
        if (sessionTabId === targetId) setSessionTab(null);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "page_navigate": {
        assertAllowedUrl(args.url, config.blockedDomains);
        const targetId = resolveTabId(args.tabId);
        bridge.clearRefs(targetId); // old refs are meaningless after this
        setSessionTab(targetId);
        const res = await bridge.call("page.navigate", { tabId: targetId, url: args.url });
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }

      case "page_snapshot": {
        const targetId = resolveTabId(args.tabId);
        setSessionTab(targetId);
        const partial = Boolean(args.withinRef || args.query);
        const raw = await bridge.call("page.snapshot", {
          tabId: targetId,
          interactiveOnly: Boolean(args.interactiveOnly),
          includeLandmarks: Boolean(args.includeLandmarks),
          withinBackendId: args.withinRef
            ? bridge.resolveRef(targetId, args.withinRef).backendDOMNodeId
            : undefined,
          scopeMinElements: args.scopeMinElements,
          query: args.query,
          maxElements: args.maxElements,
          blockedDomains: config.blockedDomains,
        });
        assertAllowedUrl(raw.url, config.blockedDomains);
        const withRefs = bridge.storeSnapshotRefs(targetId, raw.nodes || [], { append: partial });
        const kind = args.withinRef ? ` within ${args.withinRef}` : args.query ? ` matching "${args.query}"` : "";
        const header =
          `Tab ${targetId}: ${raw.title}\nURL: ${raw.url}\nElements${kind} (${withRefs.length}` +
          `${raw.truncated ? ", truncated" : ""}):\n`;
        return { content: [{ type: "text", text: header + formatNodes(withRefs) }] };
      }

      case "page_click": {
        const targetId = resolveTabId(args.tabId);
        const resolved = bridge.resolveRef(targetId, args.ref);
        const res = await bridge.call("page.click", {
          tabId: targetId,
          backendDOMNodeId: resolved.backendDOMNodeId,
          doubleClick: Boolean(args.doubleClick),
          returnContext: args.returnContext !== false,
        });
        const ctx = res?.context?.nodes?.length
          ? `\nFocused area (${res.context.nodes.length}):\n` +
            formatNodes(bridge.storeSnapshotRefs(targetId, res.context.nodes, { append: true }))
          : "";
        return {
          content: [
            {
              type: "text",
              text: `Clicked [${args.ref}] (${resolved.role} "${resolved.name}")${res?.method === "dom" ? " via DOM (element was covered)" : ""}` + ctx,
            },
          ],
        };
      }

      case "page_type": {
        const targetId = resolveTabId(args.tabId);
        const resolved = bridge.resolveRef(targetId, args.ref);
        const text = String(args.text ?? "");
        const res = await bridge.call("page.type", {
          tabId: targetId,
          backendDOMNodeId: resolved.backendDOMNodeId,
          text,
          clear: Boolean(args.clear),
          submit: Boolean(args.submit),
          returnContext: args.returnContext !== false,
        });
        const ctx = res?.context?.nodes?.length
          ? `\nFocused area (${res.context.nodes.length}):\n` +
            formatNodes(bridge.storeSnapshotRefs(targetId, res.context.nodes, { append: true }))
          : "";
        return {
          content: [
            {
              type: "text",
              text:
                `Typed ${text.length} chars into [${args.ref}] (${resolved.role} "${resolved.name}")` +
                `${args.submit ? " + Enter" : ""}` +
                ctx,
            },
          ],
        };
      }

      case "page_press_key": {
        const targetId = resolveTabId(args.tabId);
        await bridge.call("page.pressKey", { tabId: targetId, key: String(args.key) });
        return { content: [{ type: "text", text: `Pressed key "${args.key}" on tab ${targetId}` }] };
      }

      case "page_scroll": {
        const targetId = resolveTabId(args.tabId);
        const amount = args.amount ?? 600;
        await bridge.call("page.scroll", { tabId: targetId, direction: args.direction, amount });
        return {
          content: [
            { type: "text", text: `Scrolled ${args.direction} by ${amount}px on tab ${targetId}` },
          ],
        };
      }

      case "page_wait_for": {
        const targetId = resolveTabId(args.tabId);
        const res = await bridge.call("page.waitFor", {
          tabId: targetId,
          text: args.text,
          timeoutMs: args.timeoutMs ?? 10000,
        });
        return { content: [{ type: "text", text: JSON.stringify(res) }] };
      }

      case "page_screenshot": {
        const targetId = resolveTabId(args.tabId);
        const res = await bridge.call("page.screenshot", { tabId: targetId });
        return {
          content: [
            {
              type: "image",
              data: res.dataBase64,
              mimeType: "image/png",
            },
          ],
        };
      }

      case "console_logs": {
        const targetId = resolveTabId(args.tabId);
        const logs = await bridge.call("devtools.console", {
          tabId: targetId,
          clear: Boolean(args.clear),
        });
        return { content: [{ type: "text", text: JSON.stringify(logs, null, 2) }] };
      }

      case "network_requests": {
        const targetId = resolveTabId(args.tabId);
        const reqs = await bridge.call("devtools.network", {
          tabId: targetId,
          onlyErrors: Boolean(args.onlyErrors),
        });
        return { content: [{ type: "text", text: JSON.stringify(reqs, null, 2) }] };
      }

      default:
        throw Object.assign(new Error(`Unknown tool: ${name}`), { rpcCode: -32601 });
    }
  };
}

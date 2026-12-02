import fs from "node:fs";
import path from "node:path";
import { assertAllowedUrl } from "./protocol.mjs";
import os from "node:os";
import { listSkills, readSkill } from "./skills.mjs";
import { decodePng, encodeGif } from "./gif.mjs";

import { TOOL_DEFINITIONS } from "./tool-defs.mjs";
export { TOOL_DEFINITIONS };

const MODIFIER_BITS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const modifierMask = (list) => (list || []).reduce((m, k) => m | (MODIFIER_BITS[k] || 0), 0);
const clip = (text, max) =>
  text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more chars; raise maxChars to see them)` : text;

const ROLE_SHORT = { StaticText: "text", LabelText: "label", paragraph: "p", listitem: "li" };

// Hide secrets that often ride in URLs (tokens, keys, signatures, session ids).
const SECRET_PARAM = /([?&#;](?:[^=&#]*(?:token|key|auth|sig|signature|session|secret|password|passwd|code|csrf|jwt|bearer)[^=&#]*)=)[^&#]*/gi;
export const redactUrl = (u) => String(u).replace(SECRET_PARAM, "$1REDACTED");

function formatNodes(nodes) {
  return nodes
    .map((n) => {
      const parts = [`[${n.ref}] ${ROLE_SHORT[n.role] || n.role}`];
      // One element per line: escape line breaks so values never split a row.
      const flat = (v) => String(v).replace(/\r?\n/g, "\\n");
      if (n.name) parts.push(`"${flat(n.name)}"`);
      if (n.value && n.value.trim()) parts.push(`value="${flat(n.value)}"`);
      if (n.focused) parts.push("(focused)");
      if (n.disabled) parts.push("(disabled)");
      if (n.context) parts.push(`— in "${flat(n.context)}"`);
      if (n.offscreen) parts.push("(off-screen)");
      if (n.hidden) parts.push("(hidden)");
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

  const refId = (tabId, ref) => (ref ? bridge.resolveRef(tabId, ref).backendDOMNodeId : undefined);
  const withContext = (targetId, res) =>
    res?.context?.nodes?.length
      ? `\nFocused area (${res.context.nodes.length}):\n` +
        formatNodes(bridge.storeSnapshotRefs(targetId, res.context.nodes, { append: true }))
      : "";
  const text = (t) => ({ content: [{ type: "text", text: t }] });

  let sessionBrowser;
  let recording = null; // { tabId, frames: [Buffer png], frameDelayMs, maxWidth }
  const RECORDED = new Set(["page_click", "page_type", "page_press_key", "page_scroll", "page_hover", "page_drag", "page_navigate", "page_set_value"]);
  const captureFrame = async () => {
    if (!recording || recording.frames.length >= 150) return;
    const shot = await bridge.call("page.screenshot", { tabId: recording.tabId, format: "png", maxWidth: recording.maxWidth });
    recording.frames.push(Buffer.from(shot.dataBase64, "base64"));
  };

  const executeTool = async function executeTool(name, args = {}) {
    const result = await runTool(name, args);
    if (recording && RECORDED.has(name)) {
      await new Promise((r) => setTimeout(r, 300));
      await captureFrame().catch(() => {});
    }
    return result;
  };
  return executeTool;

  async function runTool(name, args) {
    switch (name) {
      case "browser_select": {
        const wanted = String(args.browser).toLowerCase();
        if (!bridge.connectedBrowsers().includes(wanted)) {
          throw new Error(`"${wanted}" is not connected. Connected: ${bridge.connectedBrowsers().join(", ") || "none"}.`);
        }
        sessionBrowser = wanted;
        return text(`This session now opens and lists tabs in ${wanted}.`);
      }

      case "extension_reload": {
        const targets = args.browser ? [String(args.browser).toLowerCase()] : [...new Set(bridge.connectedBrowsers())];
        const done = [];
        for (const b of targets) {
          await bridge.call("extension.reload", {}, { browser: b });
          done.push(b);
        }
        return text(`Reloading Copycat in: ${done.join(", ")}. It reconnects in a few seconds.`);
      }

      case "page_record": {
        if (args.action === "start") {
          const targetId = resolveTabId(args.tabId);
          recording = { tabId: targetId, frames: [], frameDelayMs: args.frameDelayMs ?? 800, maxWidth: args.maxWidth ?? 800 };
          await captureFrame();
          return text(`Recording tab ${targetId}. Act normally; call page_record stop to save the GIF.`);
        }
        if (!recording) throw new Error('Not recording. Call page_record with action "start" first.');
        if (args.action === "frame") {
          await captureFrame();
          return text(`Frame ${recording.frames.length} captured.`);
        }
        if (args.action === "status") return text(`Recording tab ${recording.tabId}: ${recording.frames.length} frames.`);
        await captureFrame().catch(() => {});
        const frames = recording.frames.map((b) => decodePng(b));
        const gif = encodeGif(frames, { delayMs: recording.frameDelayMs });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const dir = fs.existsSync(path.join(os.homedir(), "Videos")) ? path.join(os.homedir(), "Videos") : os.tmpdir();
        const file = path.resolve(args.file || path.join(dir, `copycat-${stamp}.gif`));
        fs.writeFileSync(file, gif);
        recording = null;
        return text(`Saved ${frames.length} frames (${Math.round(gif.length / 1024)} KB) to ${file}`);
      }

      case "browsers_list": {
        const list = bridge.connectedBrowsers();
        return text(
          list.length
            ? `Connected: ${[...new Set(list)].join(", ")}\nDefault: ${list.includes(config.preferredBrowser) ? config.preferredBrowser : list[list.length - 1]}`
            : "No browser connected."
        );
      }

      case "page_find": {
        const targetId = resolveTabId(args.tabId);
        setSessionTab(targetId);
        const raw = await bridge.call("page.find", {
          tabId: targetId,
          query: String(args.query || ""),
          limit: args.limit ?? 10,
          includeLandmarks: args.includeLandmarks !== false,
          blockedDomains: config.blockedDomains,
        });
        assertAllowedUrl(raw.url, config.blockedDomains);
        const withRefs = bridge.storeSnapshotRefs(targetId, raw.nodes || [], { append: true });
        const more = raw.total > withRefs.length ? ` of ${raw.total}; refine the words or raise limit` : "";
        return text(
          withRefs.length
            ? `Found ${withRefs.length}${more} for "${args.query}":\n${formatNodes(withRefs)}`
            : `Nothing matches "${args.query}". Try other words, or page_text to read the page.`
        );
      }

      case "page_text": {
        const targetId = resolveTabId(args.tabId);
        setSessionTab(targetId);
        const raw = await bridge.call("page.text", {
          tabId: targetId,
          withinBackendId: refId(targetId, args.withinRef),
          scopeMinElements: args.scopeMinElements,
          maxChars: args.maxChars ?? 4000,
          includeLandmarks: Boolean(args.includeLandmarks),
          blockedDomains: config.blockedDomains,
        });
        assertAllowedUrl(raw.url, config.blockedDomains);
        const note = raw.truncated ? `\n… (truncated at ${args.maxChars ?? 4000} of ${raw.totalChars} chars)` : "";
        const src = args.withinRef ? `within ${args.withinRef}` : raw.source;
        return text(`Tab ${targetId}: ${raw.title} (${src})\n---\n${raw.text}${note}`);
      }

      case "page_hover": {
        const targetId = resolveTabId(args.tabId);
        const res = await bridge.call("page.hover", {
          tabId: targetId,
          backendDOMNodeId: refId(targetId, args.ref),
          x: args.x,
          y: args.y,
          returnContext: Boolean(args.returnContext),
        });
        return text(`Hovered ${args.ref ? `[${args.ref}]` : `(${res.x}, ${res.y})`}` + withContext(targetId, res));
      }

      case "page_drag": {
        const targetId = resolveTabId(args.tabId);
        const res = await bridge.call("page.drag", {
          tabId: targetId,
          from_backendDOMNodeId: refId(targetId, args.fromRef),
          from_x: args.fromX,
          from_y: args.fromY,
          to_backendDOMNodeId: refId(targetId, args.toRef),
          to_x: args.toX,
          to_y: args.toY,
        });
        return text(`Dragged from (${res.from.x}, ${res.from.y}) to (${res.to.x}, ${res.to.y})${res.html5 ? " (HTML5 drag & drop)" : ""}`);
      }

      case "page_set_value": {
        const targetId = resolveTabId(args.tabId);
        const resolved = bridge.resolveRef(targetId, args.ref);
        const res = await bridge.call("page.setValue", {
          tabId: targetId,
          backendDOMNodeId: resolved.backendDOMNodeId,
          value: args.value,
        });
        return text(`Set [${args.ref}] (${resolved.role} "${resolved.name}") → ${JSON.stringify(res)}`);
      }

      case "page_evaluate": {
        const targetId = resolveTabId(args.tabId);
        const res = await bridge.call("page.evaluate", {
          tabId: targetId,
          code: String(args.code || ""),
          backendDOMNodeId: refId(targetId, args.ref),
          blockedDomains: config.blockedDomains,
        });
        const out =
          res.value === undefined ? res.description || res.type : typeof res.value === "string" ? res.value : JSON.stringify(res.value, null, 1);
        return text(clip(String(out ?? "undefined"), args.maxChars ?? 4000));
      }

      case "page_upload": {
        const targetId = resolveTabId(args.tabId);
        const files = (args.files || []).map((f) => path.resolve(String(f)));
        for (const f of files) {
          if (!fs.existsSync(f) || !fs.statSync(f).isFile()) throw new Error(`File not found: ${f}`);
        }
        await bridge.call("page.upload", { tabId: targetId, backendDOMNodeId: refId(targetId, args.ref), files });
        return text(`Attached ${files.length} file(s) to [${args.ref}]: ${files.map((f) => path.basename(f)).join(", ")}`);
      }

      case "page_viewport": {
        const targetId = resolveTabId(args.tabId);
        if (!args.reset && !(args.width > 0 && args.height > 0)) throw new Error("Pass width and height, or reset:true.");
        const vp = await bridge.call("page.viewport", {
          tabId: targetId,
          width: args.width,
          height: args.height,
          mobile: Boolean(args.mobile),
          reset: Boolean(args.reset),
        });
        return text(`Viewport of tab ${targetId}: ${vp.width}x${vp.height}${args.reset ? " (restored)" : ""}`);
      }

      case "batch": {
        const results = [];
        let failed = false;
        for (const [i, action] of (args.actions || []).entries()) {
          if (action.tool === "batch") throw new Error("batch cannot contain another batch.");
          try {
            const r = await executeTool(action.tool, action.args || {});
            results.push({ i, tool: action.tool, content: r.content });
          } catch (err) {
            failed = true;
            results.push({ i, tool: action.tool, content: [{ type: "text", text: `ERROR: ${err.message}` }] });
            if (args.stopOnError !== false) break;
          }
        }
        const shown = args.onlyLast ? results.slice(-1) : results;
        const content = [];
        for (const r of shown) {
          content.push({ type: "text", text: `## ${r.i + 1}. ${r.tool}` });
          content.push(...r.content);
        }
        if (failed && args.onlyLast && results.length) {
          content.unshift({ type: "text", text: `Stopped after ${results.length} of ${args.actions.length} actions.` });
        }
        return { content, ...(failed ? { isError: true } : {}) };
      }

      case "skills_list":
        return text(listSkills().map((k) => `${k.name} — ${k.description}`).join("\n") || "No skills.");

      case "skill_read":
        return { content: [{ type: "text", text: readSkill(args.name) }] };

      case "tabs_list": {
        const tabs = await bridge.call(
          "tabs.list",
          { onlyAgentGroup: Boolean(args.onlyAgentGroup), groupTitle: config.groupTitle },
          { browser: args.browser || sessionBrowser }
        );
        return text(
          tabs
            .map((t) => `${t.tabId}${t.active ? "*" : ""}${t.inAgentGroup ? " [agent]" : ""} ${t.title.slice(0, 60)} — ${t.url.slice(0, 100)}`)
            .join("\n") || "No tabs."
        );
      }

      case "tab_open": {
        assertAllowedUrl(args.url, config.blockedDomains);
        const res = await bridge.call(
          "tabs.open",
          {
            url: args.url,
            active: Boolean(args.active),
            groupTitle: config.groupTitle,
            groupColor: config.groupColor,
          },
          { browser: args.browser || sessionBrowser }
        );
        setSessionTab(res.tabId);
        return text(`Tab ${res.tabId}: ${res.title} — ${res.url}`);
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
        return text(`Closed tab ${res.tabId}`);
      }

      case "page_navigate": {
        if (!["back", "forward", "reload"].includes(args.url)) assertAllowedUrl(args.url, config.blockedDomains);
        const targetId = resolveTabId(args.tabId);
        bridge.clearRefs(targetId); // old refs are meaningless after this
        setSessionTab(targetId);
        const res = await bridge.call("page.navigate", { tabId: targetId, url: args.url });
        assertAllowedUrl(res.url, config.blockedDomains);
        return text(`Tab ${res.tabId}: ${res.title} — ${res.url}`);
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
          maxElements: args.maxElements ?? 300,
          blockedDomains: config.blockedDomains,
        });
        assertAllowedUrl(raw.url, config.blockedDomains);
        const withRefs = bridge.storeSnapshotRefs(targetId, raw.nodes || [], { append: partial });
        const kind = `${args.withinRef ? ` within ${args.withinRef}` : ""}${args.query ? ` matching "${args.query}"` : ""}`;
        const more = raw.truncated ? ", truncated: narrow with query or withinRef" : "";
        const header = partial
          ? `${withRefs.length} elements${kind}${more}:\n`
          : `Tab ${targetId}: ${raw.title}\nURL: ${raw.url}\n${withRefs.length} elements${more}:\n`;
        return { content: [{ type: "text", text: header + formatNodes(withRefs) }] };
      }

      case "page_click": {
        const targetId = resolveTabId(args.tabId);
        const resolved = args.ref ? bridge.resolveRef(targetId, args.ref) : null;
        if (!resolved && (typeof args.x !== "number" || typeof args.y !== "number")) {
          throw new Error("Pass ref, or x and y viewport coordinates.");
        }
        const res = await bridge.call("page.click", {
          tabId: targetId,
          backendDOMNodeId: resolved?.backendDOMNodeId,
          x: args.x,
          y: args.y,
          button: args.button || "left",
          clickCount: args.clickCount || (args.doubleClick ? 2 : 1),
          modifiers: modifierMask(args.modifiers),
          returnContext: args.returnContext !== false,
        });
        const what = resolved ? `[${args.ref}] (${resolved.role} "${resolved.name}")` : `(${res.x}, ${res.y})`;
        const how = [args.button && args.button !== "left" ? `${args.button} button` : "", (args.clickCount || 1) > 1 ? `x${args.clickCount}` : ""]
          .filter(Boolean)
          .join(", ");
        return text(
          `Clicked ${what}${how ? ` [${how}]` : ""}${res?.method === "dom" ? " via DOM (element was covered)" : ""}` +
            withContext(targetId, res)
        );
      }

      case "page_type": {
        const targetId = resolveTabId(args.tabId);
        const resolved = args.ref ? bridge.resolveRef(targetId, args.ref) : null;
        const typed = String(args.text ?? "");
        const res = await bridge.call("page.type", {
          tabId: targetId,
          backendDOMNodeId: resolved?.backendDOMNodeId,
          text: typed,
          clear: Boolean(args.clear),
          submit: Boolean(args.submit),
          returnContext: args.returnContext !== false,
        });
        return text(
          `Typed ${typed.length} chars into ${resolved ? `[${args.ref}] (${resolved.role} "${resolved.name}")` : "the focused element"}` +
            `${args.submit ? " + Enter" : ""}` +
            withContext(targetId, res)
        );
      }

      case "page_press_key": {
        const targetId = resolveTabId(args.tabId);
        await bridge.call("page.pressKey", { tabId: targetId, key: String(args.key), repeat: args.repeat || 1 });
        return text(`Pressed "${args.key}"${args.repeat > 1 ? ` x${args.repeat}` : ""} on tab ${targetId}`);
      }

      case "page_scroll": {
        const targetId = resolveTabId(args.tabId);
        const amount = args.amount ?? 600;
        const pos = await bridge.call("page.scroll", {
          tabId: targetId,
          direction: args.direction,
          amount,
          backendDOMNodeId: refId(targetId, args.ref),
          x: args.x,
          y: args.y,
        });
        const what = args.direction ? `${args.direction} by ${amount}px` : `to [${args.ref}]`;
        return text(
          `Scrolled ${what}. Position y=${pos.scrollY} of ${pos.pageHeight}px${pos.atBottom ? " (at bottom)" : ""}`
        );
      }

      case "page_wait_for": {
        const targetId = resolveTabId(args.tabId);
        const timeoutMs = Math.min(args.timeoutMs ?? 10000, args.text ? 60000 : 10000);
        const res = await bridge.call("page.waitFor", { tabId: targetId, text: args.text, timeoutMs });
        const secs = (res.elapsedMs / 1000).toFixed(1);
        return text(
          !args.text ? `Waited ${secs}s` : res.matched ? `"${args.text}" appeared after ${secs}s` : `"${args.text}" not found after ${secs}s`
        );
      }

      case "page_screenshot": {
        const targetId = resolveTabId(args.tabId);
        const res = await bridge.call("page.screenshot", {
          tabId: targetId,
          backendDOMNodeId: refId(targetId, args.ref),
          region: args.region,
          format: args.format,
          quality: args.quality,
          maxWidth: args.maxWidth ?? 1024,
        });
        if (args.saveTo) fs.writeFileSync(path.resolve(args.saveTo), Buffer.from(res.dataBase64, "base64"));
        return {
          content: [
            { type: "image", data: res.dataBase64, mimeType: res.mimeType || "image/png" },
            {
              type: "text",
              text: `${res.width}x${res.height}${args.saveTo ? ` saved to ${path.resolve(args.saveTo)}` : ""}${res.scale < 1 ? ` (scaled ${res.scale.toFixed(2)}: divide image coordinates by it for page_click x/y)` : ""}`,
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
        const re = args.pattern ? new RegExp(args.pattern, "i") : null;
        const picked = logs
          .filter((l) => !args.onlyErrors || ["error", "exception", "assert"].includes(l.level))
          .filter((l) => !re || re.test(l.text))
          .slice(-(args.limit ?? 30));
        return text(
          picked.length
            ? `${picked.length} of ${logs.length} messages:\n` +
                picked.map((l) => `[${l.level}] ${redactUrl(String(l.text).replace(/\s+/g, " ")).slice(0, 300)}`).join("\n")
            : `No matching messages (${logs.length} captured since Copycat attached).`
        );
      }

      case "network_requests": {
        const targetId = resolveTabId(args.tabId);
        const reqs = await bridge.call("devtools.network", {
          tabId: targetId,
          clear: Boolean(args.clear),
        });
        const pat = args.urlPattern ? String(args.urlPattern).toLowerCase() : null;
        const picked = reqs
          .filter((r) => !args.onlyErrors || r.failed || r.status >= 400)
          .filter((r) => !pat || String(r.url).toLowerCase().includes(pat))
          .slice(-(args.limit ?? 30));
        return text(
          picked.length
            ? `${picked.length} of ${reqs.length} requests:\n` +
                picked
                  .map((r) => `${r.failed ? `FAILED ${r.failed}` : r.status} ${r.method || ""} ${r.type || ""} ${redactUrl(r.url).slice(0, 200)}`.replace(/\s+/g, " "))
                  .join("\n")
            : `No matching requests (${reqs.length} captured since Copycat attached).`
        );
      }

      default:
        throw Object.assign(new Error(`Unknown tool: ${name}`), { rpcCode: -32601 });
    }
  }
}

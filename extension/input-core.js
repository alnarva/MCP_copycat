// Pure keyboard helpers shared by the extension and the hub tests.
// Accepts "Enter", "ctrl+a", "Shift+Tab", "cmd+Enter", "a", and space-separated
// sequences like "ctrl+a Backspace".

const NAMED = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  return: "enter",
  escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  esc: "escape",
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  del: "delete",
  space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  up: "arrowup",
  arrowdown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  down: "arrowdown",
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  left: "arrowleft",
  arrowright: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  right: "arrowright",
  pageup: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  pgup: "pageup",
  pagedown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  pgdn: "pagedown",
  home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  end: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  insert: { key: "Insert", code: "Insert", windowsVirtualKeyCode: 45 },
};
for (let i = 1; i <= 12; i++) NAMED[`f${i}`] = { key: `F${i}`, code: `F${i}`, windowsVirtualKeyCode: 111 + i };

const MODIFIERS = {
  alt: 1, option: 1,
  ctrl: 2, control: 2,
  meta: 4, cmd: 4, command: 4, super: 4, win: 4,
  shift: 8,
};

function keyDef(name) {
  let def = NAMED[name.toLowerCase()];
  if (typeof def === "string") def = NAMED[def];
  if (def) return { ...def };
  if ([...name].length === 1) {
    const ch = name;
    const up = ch.toUpperCase();
    if (/[a-z]/i.test(ch)) return { key: ch, code: `Key${up}`, windowsVirtualKeyCode: up.charCodeAt(0), text: ch };
    if (/[0-9]/.test(ch)) return { key: ch, code: `Digit${ch}`, windowsVirtualKeyCode: ch.charCodeAt(0), text: ch };
    return { key: ch, code: "", windowsVirtualKeyCode: 0, text: ch };
  }
  throw new Error(`Unknown key "${name}". Use names like Enter, Escape, Tab, ArrowDown, F5, or a single character.`);
}

export function parseKeyCombo(combo) {
  const parts = combo === "+" ? ["+"] : combo.replace(/\+\+$/, "+plus").split("+").map((p) => (p === "plus" ? "+" : p));
  const keyName = parts.pop();
  let modifiers = 0;
  for (const m of parts) {
    const bit = MODIFIERS[m.toLowerCase()];
    if (!bit) throw new Error(`Unknown modifier "${m}" in "${combo}". Use ctrl, alt, shift or meta.`);
    modifiers |= bit;
  }
  const def = keyDef(keyName);
  if (modifiers & 8 && def.text && def.text.length === 1 && /[a-z]/.test(def.text)) {
    def.key = def.text = def.text.toUpperCase();
  }
  // Ctrl/Alt/Meta shortcuts must not insert their character.
  if (modifiers & (1 | 2 | 4)) delete def.text;
  return { modifiers, ...def };
}

export function parseKeySequence(seq) {
  return String(seq).trim().split(/\s+/).filter(Boolean).map(parseKeyCombo);
}

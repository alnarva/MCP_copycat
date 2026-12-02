import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Skills live in <repo>/skills/<name>/SKILL.md. DEBCHROME_SKILLS_DIR may add more
// folders (separated by ":"), so a user can keep private skills outside the repo.
const REPO_SKILLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../skills");
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

function skillDirs(extra) {
  const fromEnv = (process.env.DEBCHROME_SKILLS_DIR || "").split(":").filter(Boolean);
  return [REPO_SKILLS_DIR, ...fromEnv, ...(extra || [])];
}

function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  const meta = {};
  if (m) {
    for (const line of m[1].split("\n")) {
      const kv = line.match(/^([A-Za-z_]+):\s*(.*)$/);
      if (kv) meta[kv[1]] = kv[2].trim();
    }
  }
  return meta;
}

function findSkillFile(name, extra) {
  if (!NAME_RE.test(name)) return null;
  for (const dir of skillDirs(extra)) {
    const file = path.join(dir, name, "SKILL.md");
    if (fs.existsSync(file)) return file;
  }
  return null;
}

export function listSkills(extra) {
  const seen = new Map();
  for (const dir of skillDirs(extra)) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || !NAME_RE.test(e.name) || seen.has(e.name)) continue;
      const file = path.join(dir, e.name, "SKILL.md");
      if (!fs.existsSync(file)) continue;
      const meta = parseFrontmatter(fs.readFileSync(file, "utf8"));
      seen.set(e.name, { name: e.name, description: meta.description || "" });
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function readSkill(name, extra) {
  const file = findSkillFile(String(name || ""), extra);
  if (!file) {
    const known = listSkills(extra).map((s) => s.name).join(", ");
    throw new Error(`Unknown skill "${name}". Available: ${known}`);
  }
  return fs.readFileSync(file, "utf8");
}

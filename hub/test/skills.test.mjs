import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listSkills, readSkill } from "../src/skills.mjs";
import { TOOL_DEFINITIONS, createSessionToolExecutor } from "../src/tools.mjs";
import { loadConfig } from "../src/protocol.mjs";

describe("Skills folder served over MCP", () => {
  it("lists the repo skills with name and description from frontmatter", () => {
    const names = listSkills().map((s) => s.name).sort();
    assert.deepEqual(names, ["estilo-alfredonarvaez", "estilo-sistad", "publicar-linkedin"]);
    for (const s of listSkills()) assert.ok(s.description.length > 20, s.name);
  });

  it("reads a skill and rejects path traversal or unknown names", () => {
    assert.match(readSkill("estilo-sistad"), /sistad\.pe/);
    assert.throws(() => readSkill("../hub"), /Unknown skill/);
    assert.throws(() => readSkill("no-existe"), /Unknown skill/);
  });

  it("supports an extra skills dir via DEBCHROME_SKILLS_DIR", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copycat-skills-"));
    fs.mkdirSync(path.join(dir, "mi-skill"));
    fs.writeFileSync(path.join(dir, "mi-skill", "SKILL.md"), "---\nname: mi-skill\ndescription: Una skill local de prueba para el test\n---\n# Hola\n");
    assert.ok(listSkills([dir]).some((s) => s.name === "mi-skill"));
    assert.match(readSkill("mi-skill", [dir]), /# Hola/);
  });

  it("exposes skills_list and skill_read as MCP tools without needing the browser", async () => {
    const names = TOOL_DEFINITIONS.map((t) => t.name);
    assert.ok(names.includes("skills_list") && names.includes("skill_read"));
    const exec = createSessionToolExecutor({ call: () => assert.fail("must not hit browser") }, loadConfig({}), () => {});
    const list = await exec("skills_list", {});
    assert.match(list.content[0].text, /publicar-linkedin/);
    const one = await exec("skill_read", { name: "publicar-linkedin" });
    assert.match(one.content[0].text, /comentar sobre la marcha/);
  });
});

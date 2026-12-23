import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installAgent, withSection } from "../src/agents.js";

describe("init --agent", () => {
  it("puts each agent's instructions where it reads them, and updates an old copy", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-agents-"));
    expect(await installAgent("claude", ".", dir)).toBe("Created .claude/skills/regressly/SKILL.md");
    const skill = join(dir, ".claude/skills/regressly/SKILL.md");
    expect(await readFile(skill, "utf8")).toBe(await readFile("skills/regressly/SKILL.md", "utf8"));
    expect(await installAgent("claude", ".", dir)).toBe(".claude/skills/regressly/SKILL.md is up to date");
    await writeFile(skill, "an older version");
    expect(await installAgent("claude", ".", dir)).toBe("Updated .claude/skills/regressly/SKILL.md");
    expect(await installAgent("cursor", ".", dir)).toBe("Created .cursor/rules/regressly.mdc");
  });

  it("adds a section to the project's AGENTS.md, and later replaces only that section", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-agents-"));
    await writeFile(join(dir, "AGENTS.md"), "# My app\n\nUse tabs.\n");
    expect(await installAgent("codex", ".", dir)).toBe("Updated AGENTS.md");
    const text = await readFile(join(dir, "AGENTS.md"), "utf8");
    expect(text).toMatch(/^# My app\n\nUse tabs\.\n\n<!-- regressly:start/);
    expect(text).toContain((await readFile("agents/AGENTS.md", "utf8")).trim());
    expect(await installAgent("codex", ".", dir)).toBe("AGENTS.md is up to date");

    const later = withSection(text + "\n## Deploys\n", "## regressly\nnew text")!;
    expect(later).toMatch(/^# My app\n\nUse tabs\.\n\n<!-- regressly:start[^\n]*\n## regressly\nnew text\n<!-- regressly:end -->\n\n## Deploys\n$/);
  });

  it("leaves a copy that was pasted by hand alone, instead of adding a second one", () => {
    expect(withSection("# App\n\n## regressly\nold text\n", "## regressly\nnew text")).toBeUndefined();
    expect(withSection("", "## regressly\ntext")).toMatch(/^<!-- regressly:start/);
  });
});

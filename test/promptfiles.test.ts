import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isPromptFile, readPromptFile } from "../src/promptfiles.js";
import { formatScan, scan } from "../src/scan.js";

describe("prompts in files of their own", () => {
  it("are known by their folder or name", () => {
    for (const path of ["prompts/triage.md", "app/prompts/runs/retry.md.jinja", "pipelines/prompts/query.prompt", "system_prompt.txt", "src/instructions.md", "bot/persona.txt", "docs/prompts/answer.md", "analyzer-system.md", "agent_prompts/a.j2", "prompt_templates/a.txt"])
      expect(isPromptFile(path), path).toBe(true);
    for (const path of ["README.md", "prompts/README.md", "prompts/CLAUDE.md", "docs/prompts.md", "requirements.txt", "notes.md", "prompts/list.json", "prompts/load.py", "filesystem.md", "src/systems/a.md"]) expect(isPromptFile(path), path).toBe(false);
  });

  it("show what a test can fill in", () => {
    expect(readPromptFile("Today is {{ today }}. Answer {{question}}, {{ question }}.")).toEqual({ vars: ["today", "question"] });
    expect(readPromptFile('Sort {topic} for {name}, as {"a": 1}, ${HOME} or \\{x}.')).toEqual({ vars: [], single: ["topic", "name"] });
    expect(readPromptFile("{% if polite %}Be kind.{% endif %}").unreadable).toBe("a template with {% if polite %}, which only the app fills in");
    expect(readPromptFile("{{#each notes}}- {{this}}{{/each}}").unreadable).toBe("a template with {{#each notes}}, which only the app fills in");
  });

  it("are listed by scan with the line for a test", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-files-"));
    const cwd = process.cwd();
    try {
      await mkdir(join(dir, "prompts"));
      const text = "You are a support agent. Answer the question about {{product}} in JSON, step by step.";
      await writeFile(join(dir, "prompts", "answer.md"), text);
      await writeFile(join(dir, "prompts", "sort.txt"), text.replace("{{product}}", "{product}"));
      await writeFile(join(dir, "prompts", "long.md.jinja"), text + "{% if x %}Be kind.{% endif %}");
      await writeFile(join(dir, "prompts", "names.txt"), "Ada\nGrace\n");
      process.chdir(dir);
      expect(formatScan(await scan(["."])).split("\n")).toEqual([
        "Found 2 prompts in files of their own:",
        "",
        "  prompts/answer.md  (vars: product)",
        '    "You are a support agent. Answer the question about {product} in JSON, step by step."',
        "    prompt: { file: ../prompts/answer.md }",
        "",
        "  prompts/sort.txt  ({product} stays as written)",
        '    "You are a support agent. Answer the question about {product} in JSON, step by step."',
        "    prompt: { file: ../prompts/sort.txt }",
        "",
        "1 more prompt file needs the app's template language, so a test needs the finished text:",
        "",
        "  prompts/long.md.jinja: a template with {% if x %}, which only the app fills in",
      ]);
    } finally {
      process.chdir(cwd);
      await rm(dir, { recursive: true, force: true });
    }
  });
});

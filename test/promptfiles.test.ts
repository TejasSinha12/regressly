import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fromFormat } from "../src/format.js";
import { isPromptFile, readPromptFile } from "../src/promptfiles.js";
import { formatScan, scan } from "../src/scan.js";
import { parseSuite } from "../src/suite.js";

describe("prompts in files of their own", () => {
  it("are known by their folder or name", () => {
    for (const path of ["prompts/triage.md", "app/prompts/runs/retry.md.jinja", "pipelines/prompts/query.prompt", "system_prompt.txt", "src/instructions.md", "bot/persona.txt", "docs/prompts/answer.md", "analyzer-system.md", "agent_prompts/a.j2", "prompt_templates/a.txt"])
      expect(isPromptFile(path), path).toBe(true);
    for (const path of ["README.md", "prompts/README.md", "prompts/CLAUDE.md", "docs/prompts.md", "requirements.txt", "notes.md", "prompts/list.json", "prompts/load.py", "filesystem.md", "src/systems/a.md"]) expect(isPromptFile(path), path).toBe(false);
  });

  it("show what a test can fill in", () => {
    expect(readPromptFile("Today is {{ today }}. Answer {{question}}, {{ question }}.")).toEqual({ vars: ["today", "question"] });
    expect(readPromptFile('Sort {topic} for {name}, as {"a": 1}, ${HOME} or \\{x}.')).toEqual({ vars: [], single: ["topic", "name"] });
    expect(readPromptFile("{% if polite %}Be kind, {{ name }}.{% endif %}")).toEqual({ vars: ["polite", "name"], jinja: true });
    expect(readPromptFile("{% include 'a.md' %}Be kind.").unreadable).toBe("a template with {% include 'a.md' %}, which only the app fills in");
    expect(readPromptFile("{{#each notes}}- {{this}}{{/each}}").unreadable).toBe("a template with {{#each notes}}, which only the app fills in");
  });

  it("have {names} as vars with format: true, as Python's .format() or .replace() fills them", () => {
    expect(fromFormat("Sort {topic} for {name!r}, {total:.2f}. {topic}")).toBe("Sort {{topic}} for {{name}}, {{total}}. {{topic}}");
    expect(fromFormat('As {{"a": 1}}, about {topic}')).toBe('As {"a": 1}, about {{topic}}');
    // .format() would fail on this one, so the app replaces {topic} itself and the JSON stays
    expect(fromFormat('As {"a": {}}, about {topic}. {{x}}')).toBe('As {"a": {}}, about {{topic}}. {{x}}');
  });

  it("are read that way in a test file", () => {
    const suite = (ref: string) => parseSuite(`model: anthropic:claude-haiku-5-5\nprompt: ${ref}\ncases: [{ vars: { topic: tides }, expect: [{ contains: tide }] }]\n`, "regressly/a.yaml", { read: () => "Write about {topic}." } as never);
    expect(suite("{ file: ../p.txt, format: true }").prompt).toBe("Write about {{topic}}.");
    expect(suite("{ file: ../p.txt, format: false }").prompt).toBe("Write about {topic}.");
    expect(() => suite("{ file: ../p.txt, format: yes please }")).toThrow('"format" is true for a prompt whose {placeholders}');
    expect(() => suite("{ file: ../p.py, name: P, format: true }")).toThrow("A prompt in Python code is read that way already");
  });

  it("are listed by scan with the line for a test", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-files-"));
    const cwd = process.cwd();
    try {
      await mkdir(join(dir, "prompts"));
      const text = "You are a support agent. Answer the question about {{product}} in JSON, step by step.";
      await writeFile(join(dir, "prompts", "answer.md"), text);
      await writeFile(join(dir, "prompts", "sort.txt"), text.replace("{{product}}", "{product}"));
      await writeFile(join(dir, "prompts", "long.md.jinja"), text + "{% include x %}");
      await writeFile(join(dir, "prompts", "kind.md.jinja"), text + "{% if polite %} Be kind.{% endif %}");
      await writeFile(join(dir, "prompts", "names.txt"), "Ada\nGrace\n");
      process.chdir(dir);
      expect(formatScan(await scan(["."])).split("\n")).toEqual([
        "Found 3 prompts in files of their own:",
        "",
        "  prompts/answer.md  (vars: product)",
        '    "You are a support agent. Answer the question about {product} in JSON, step by step."',
        "    prompt: { file: ../prompts/answer.md }",
        "",
        "  prompts/kind.md.jinja  (vars: product, polite)",
        '    "You are a support agent. Answer the question about {product} in JSON, step by step.{% i..."',
        "    prompt: { file: ../prompts/kind.md.jinja, jinja: true }",
        "",
        "  prompts/sort.txt  (with format: true: product)",
        '    "You are a support agent. Answer the question about {product} in JSON, step by step."',
        "    prompt: { file: ../prompts/sort.txt, format: true }",
        "",
        "1 more prompt file needs the app's template language, so a test needs the finished text:",
        "",
        "  prompts/long.md.jinja: a template with {% include x %}, which only the app fills in",
      ]);
    } finally {
      process.chdir(cwd);
      await rm(dir, { recursive: true, force: true });
    }
  });
});

it("scan says format: true for a constant in JS that the app fills in, also in another file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "regressly-js-"));
  const cwd = process.cwd();
  try {
    const text = (name: string) => `You are a clerk. Sort this ticket about {${name}} into one group, for \${team}.`;
    await writeFile(join(dir, "prompts.ts"), `export const SORT_PROMPT = \`${text("topic")}\`;\nexport const CHAIN_PROMPT = \`${text("what")}\`;\nexport const PLAIN_PROMPT = \`${text("other")}\`;\n`);
    await writeFile(join(dir, "app.ts"), 'import { SORT_PROMPT, CHAIN_PROMPT } from "./prompts";\nsend(SORT_PROMPT.replace("{topic}", topic));\nconst chain = PromptTemplate.fromTemplate(CHAIN_PROMPT);\n');
    process.chdir(dir);
    const found = await scan(["."]);
    expect(found.map((p) => [p.name, p.vars, p.single])).toEqual([["SORT_PROMPT", ["team"], ["topic"]], ["CHAIN_PROMPT", ["team"], ["what"]], ["PLAIN_PROMPT", ["team"], undefined]]);
    expect(formatScan(found)).toContain("prompt: { file: ../prompts.ts, name: SORT_PROMPT, format: true }");
    const suite = parseSuite("model: anthropic:claude-haiku-5-5\nprompt: { file: ../prompts.ts, name: SORT_PROMPT, format: true }\ncases: [{ vars: { topic: tides, team: A }, expect: [{ contains: x }] }]\n", "regressly/a.yaml");
    expect(suite.prompt).toContain("about {{topic}} into one group, for {{team}}.");
  } finally {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  }
});

it("a constant that is only filled in is listed once, and a new text made of it is listed too", async () => {
  const dir = await mkdtemp(join(tmpdir(), "regressly-once-"));
  const cwd = process.cwd();
  try {
    await writeFile(join(dir, "prompts.py"), 'SORT_PROMPT = "You are a clerk. Sort this ticket about {topic} into one group."\n');
    await writeFile(join(dir, "app.py"), 'from prompts import SORT_PROMPT\n\ndef run(topic):\n    prompt = SORT_PROMPT.format(topic=topic)\n    strict_prompt = SORT_PROMPT.format(topic=topic) + " Answer in one word."\n');
    process.chdir(dir);
    expect((await scan(["."])).map((p) => [p.name, p.vars])).toEqual([["strict_prompt", ["topic"]], ["SORT_PROMPT", ["topic"]]]);
  } finally {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  }
});

describe("a prompt file with settings at the top", () => {
  const file = "---\nname: reviewer\nmodel: opus\n---\n\nYou review code. Be strict about {{language}}.\n\n---\n\nAnswer in the following format: one line.\n";
  const prompt = (ref: string, text = file) => parseSuite(`prompt: ${ref}\nexpect: [{ contains: x }]\ncases: [{ name: a, vars: { language: Go } }]\n`, "regressly/a.yaml", { read: () => text }).prompt;

  it("is sent without them when the app leaves them out", () => {
    expect(prompt("{ file: ../prompts/r.md, front-matter: false }")).toBe("You review code. Be strict about {{language}}.\n\n---\n\nAnswer in the following format: one line.\n");
    expect(prompt("{ file: ../prompts/r.md }")).toBe(file);
    // two lines of --- with text between them are part of the prompt
    expect(prompt("{ file: ../prompts/r.md, front-matter: false }", "---\nBe kind\n---\nYes.")).toBe("---\nBe kind\n---\nYes.");
    expect(() => prompt("{ file: ../prompts/r.py, name: P, front-matter: false }")).toThrow('"front-matter" is false for a prompt file');
  });

  it("is listed by scan with the line that leaves them out", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-front-"));
    try {
      await mkdir(join(dir, "prompts"));
      await writeFile(join(dir, "prompts", "review.md"), file);
      const found = await scan([dir]);
      expect(found[0]).toMatchObject({ front: true, vars: ["language"] });
      expect(formatScan(found)).toContain("prompts/review.md, front-matter: false }");
      expect(formatScan(found)).toContain('"You review code.');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

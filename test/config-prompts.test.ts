import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configTexts } from "../src/config-prompts.js";
import { formatScan, scan } from "../src/scan.js";
import { starterFile } from "../src/starter.js";
import { parseSuite } from "../src/suite.js";

// written the way CrewAI's config/tasks.yaml and SWE-agent's config/default.yaml are
const TASKS = `shared: &shared
  tone: Be friendly.
review_task:
  <<: *shared
  description: >
    Review the file at {filename}.
    Answer with a list of changes.
  expected_output: "A list, such as {\\"a\\": 1}"
agent:
  history: 5
  templates:
    system_template: |-
      You help with {{language}} code.
      {% if strict %}Change nothing else.{% endif %}
  steps:
    - prompt: Say hi to {{name}}
`;
const files: Record<string, string> = { "config/tasks.yaml": TASKS, "config/agent.json": '{"triage": {"instructions": "Sort {{ticket}}"}}', "config/bad.json": "{", "config/bad.yml": "a: [" };
const load = (ref: string, vars = "{}") =>
  parseSuite(`model: echo\nprompt: ${ref}\nexpect: [{ max-words: 90 }]\ncases: [{ name: a, vars: ${vars} }]`, "regressly/t.yaml", {
    read: (path) => {
      if (files[path] === undefined) throw new Error("missing");
      return files[path];
    },
  }).prompt;

describe("a prompt in a YAML or JSON file of the app", () => {
  it("is read by the keys that lead to it", () => {
    expect(load("{ file: ../config/tasks.yaml, name: agent.steps.0.prompt }", "{ name: Ana }")).toBe("Say hi to {{name}}");
    expect(load("{ file: ../config/agent.json, name: triage.instructions }", "{ ticket: x }")).toBe("Sort {{ticket}}");
    // from the shared map, as YAML's "<<" says
    expect(load("{ file: ../config/tasks.yaml, name: review_task.tone }")).toBe("Be friendly.");
  });

  it("has its {placeholders} as vars with format: true", () => {
    expect(load("{ file: ../config/tasks.yaml, name: review_task.description, format: true }", "{ filename: a.md }")).toBe("Review the file at {{filename}}. Answer with a list of changes.\n");
  });

  it("is filled in with Jinja with jinja: true", () => {
    const suite = parseSuite("model: echo\nprompt: { file: ../config/tasks.yaml, name: agent.templates.system_template, jinja: true }\nexpect: [{ max-words: 90 }]\ncases: [{ name: a, vars: { language: Go, strict: false } }]", "regressly/t.yaml", { read: () => TASKS });
    expect(suite.cases).toHaveLength(1);
    expect(() => load("{ file: ../config/tasks.yaml, name: agent.templates.system_template, jinja: true }", "{ language: Go }")).toThrow("strict");
  });

  it("is refused by name when it isn't there", () => {
    for (const [ref, message] of [
      ["{ file: ../config/tasks.yaml, name: review_task.descripton }", '"prompt": no text called "review_task.descripton" in ../config/tasks.yaml. Did you mean review_task.description?'],
      ["{ file: ../config/tasks.yaml, name: review_task }", '"review_task" in ../config/tasks.yaml holds several values, not one text. Name one of them, e.g. review_task.tone'],
      ["{ file: ../config/tasks.yaml, name: agent.history }", 'no text called "agent.history"'],
      ["{ file: ../config/bad.json, name: a }", "../config/bad.json is not valid JSON"],
      ["{ file: ../config/bad.yml, name: a }", "../config/bad.yml is not valid YAML"],
      ["{ file: ../config/tasks.yaml, name: review_task.tone, return: 2 }", '"return" picks a return of a function'],
      ["{ file: ../app/prompts.py, name: A, jinja: true }", '"jinja" is true for a prompt file, or a prompt in a YAML or JSON file'],
    ])
      expect(() => load(ref), ref).toThrow(message);
  });

  it("is found under every key, however deep", () => {
    expect([...configTexts(TASKS, "tasks.yaml").keys()]).toEqual(["shared.tone", "review_task.tone", "review_task.description", "review_task.expected_output", "agent.templates.system_template", "agent.steps.0.prompt"]);
    expect(configTexts("", "a.yaml").size).toBe(0);
  });
});

describe("scan in YAML and JSON files", () => {
  const home = process.cwd();
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "regressly-config-"));
    const long = "You are a careful reviewer. Answer in one paragraph and only use the notes below.";
    const all: Record<string, string> = {
      // CrewAI: the parts of an agent, and a task
      "config/agents.yaml": "reviewer:\n  role: >\n    Reviewer\n  goal: >\n    Review things about {topic}\n  backstory: >\n    You have reviewed {topic} for years.\n",
      "config/tasks.yaml": "# tasks\nreview_task:\n  description: >\n    Review the file at {filename}.\n  expected_output: A list\n",
      "config/agent.yml": `agent:\n  system_template: "${long}"\n  note: "${long}"\n  steps:\n    - prompt: "${long} {{question}}{% if x %} Be brief.{% endif %}"\n`,
      "config/settings.json": JSON.stringify({ triage: { instructions: long }, rows: [{ prompt: long }], description: long }, null, 2),
      // none of the app's prompts
      "openapi.yaml": `paths:\n  a:\n    description: ${long}\n    prompt: ${long}\n`,
      "regressly/t.yaml": `system: ${long}\ncases: [{ name: a }]\n`,
      "src/locales/en.json": JSON.stringify({ systemPrompt: long }),
      "results/run.json": JSON.stringify({ system: long }),
      "tests/agents.yaml": `system: ${long}\n`,
      "config/broken.yaml": "prompt: [",
      "mkdocs.yml": `system_prompt: ${long}\nplugins: !!python/name:material.x\n`,
    };
    for (const [file, text] of Object.entries(all)) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), text);
    }
    process.chdir(dir);
  });
  afterAll(async () => {
    process.chdir(home);
    await rm(dir, { recursive: true, force: true });
  });

  it("finds the prompts by their keys, with the line to paste", async () => {
    const found = await scan(["."]);
    expect(found.map((p) => `${p.file}:${p.line} ${p.name}`)).toEqual([
      "config/agent.yml:2 agent.system_template",
      "config/agent.yml:5 agent.steps.0.prompt",
      "config/agents.yaml:6 reviewer.backstory",
      "config/settings.json:3 triage.instructions",
      "config/tasks.yaml:3 review_task.description",
      "mkdocs.yml:1 system_prompt",
    ]);
    const text = formatScan(found);
    expect(text).toContain("Found 6 prompts in YAML or JSON files:");
    expect(text).toContain("  config/tasks.yaml:3  review_task.description  (with format: true: filename)\n");
    expect(text).toContain("    prompt: { file: ../config/tasks.yaml, name: review_task.description, format: true }\n");
    expect(text).toContain("    prompt: { file: ../config/agent.yml, name: agent.steps.0.prompt, jinja: true }");
    expect(text).not.toContain("No prompts found");
  });

  it("starts a test file for each that loads", async () => {
    const found = await scan(["."]);
    for (const p of found) expect(parseSuite(starterFile(p, found, { up: "..", first: "# x" }), "regressly/new.yaml").cases, p.name).toHaveLength(1);
  });
});

describe("a var that is a text of the app", () => {
  const files: Record<string, string> = { "config/agents.yaml": "writer:\n  goal: Help the customers of {shop}\n", "app/notes.py": 'NOTES = "Open 9 to 5."\ndef greet(name):\n    return f"Hello {name}"\n' };
  const suite = (vars: string, own = "{}") =>
    parseSuite(`prompt: "{{a}}"\nvars: ${vars}\nexpect: [{ max-words: 9 }]\ncases: [{ name: one, vars: ${own} }]`, "regressly/t.yaml", { read: (path) => files[path] ?? "" }).cases[0].vars;
  it("is read by its name, and its own placeholders are filled with the case's vars", () => {
    expect(suite("{ a: { file: ../config/agents.yaml, name: writer.goal, format: true } }", "{ shop: Acme }").a).toBe("Help the customers of Acme");
    expect(suite("{ a: { file: ../app/notes.py, name: NOTES } }").a).toBe("Open 9 to 5.");
    expect(suite("{ a: { file: ../app/notes.py, name: greet }, name: Ana }").a).toBe("Hello Ana");
  });
  it("says which var is missing in it", () => {
    expect(() => suite("{ a: { file: ../config/agents.yaml, name: writer.goal, format: true } }")).toThrow('case "one": var "a" uses {{shop}} but the case has no var called "shop"');
    expect(() => suite("{ a: { file: ../config/agents.yaml, name: writer.gaol } }")).toThrow('no text called "writer.gaol" in ../config/agents.yaml. Did you mean writer.goal?');
  });
  it("gives way to a case's own value, and other maps stay data", () => {
    expect(suite("{ a: { file: ../config/agents.yaml, name: writer.goal, format: true } }", "{ a: 'use {{this}}' }").a).toBe("use {{this}}");
    expect(suite("{ a: { file: photo.png, name: Ana } }").a).toBe('{"file":"photo.png","name":"Ana"}');
    expect(suite("{ a: { file: a.py, name: Ana, size: 3 } }").a).toBe('{"file":"a.py","name":"Ana","size":3}');
  });
});

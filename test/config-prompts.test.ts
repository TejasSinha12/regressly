import { describe, expect, it } from "vitest";
import { configTexts } from "../src/config-prompts.js";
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

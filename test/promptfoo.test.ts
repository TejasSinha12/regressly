import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { checksOf, expectedCell, fromPromptfoo } from "../src/promptfoo.js";
import { parseSuite } from "../src/suite.js";

const files = (map: Record<string, string>) => (path: string) => {
  const found = Object.entries(map).find(([name]) => path === resolve(name));
  if (!found) throw new Error("ENOENT");
  return found[1];
};
const made = (text: string, map: Record<string, string> = {}) => fromPromptfoo(text, "evals/promptfooconfig.yaml", "regressly", files(map)).map((m) => ({ ...m, suite: parse(m.text) }));

describe("a promptfoo assertion", () => {
  const checks = (a: Record<string, unknown>) => (checksOf(a) as { checks: unknown }).checks;
  it("becomes the check with the same meaning", () => {
    expect(checks({ type: "contains", value: "a" })).toEqual([{ contains: "a" }]);
    expect(checks({ type: "not-icontains-any", value: ["as an AI", "sorry"] })).toEqual([{ "not-icontains": ["as an AI", "sorry"] }]);
    expect(checks({ type: "icontains-any", value: ["30 days", "a/b (c)"] })).toEqual([{ "icontains-any": ["30 days", "a/b (c)"] }]);
    expect(checks({ type: "icontains-all", value: ["a", "b"] })).toEqual([{ "icontains-all": ["a", "b"] }]);
    expect(checks({ type: "contains-all", value: '"1,000", in stock' })).toEqual([{ "contains-all": ["1,000", "in stock"] }]);
    expect(checks({ type: "is-json" })).toEqual([{ json: true }]);
    expect(checks({ type: "is-json", value: { type: "object" } })).toEqual([{ "json-schema": { type: "object" } }]);
    expect(checks({ type: "latency", threshold: 2000 })).toEqual([{ "max-ms": 2000 }]);
    expect(checks({ type: "word-count", value: { min: 5, max: 9 } })).toEqual([{ "min-words": 5 }, { "max-words": 9 }]);
    expect(checks({ type: "llm-rubric", value: "Is polite" })).toEqual([{ judge: "Is polite" }]);
  });
  it("is named when regressly has nothing like it", () => {
    for (const a of [{ type: "python", value: "len(output) > 3" }, { type: "similar", value: "x" }, { type: "not-is-json" }, { type: "contains", value: "file://x.txt" }, { type: "contains", value: "x", transform: "output.a" }, { type: "bleu", value: "x" }]) {
      expect(checksOf(a), a.type).toHaveProperty("left");
    }
  });
  it("can be a CSV cell, where plain text is the whole answer", () => {
    expect(expectedCell("contains: Billing")).toEqual({ type: "contains", value: "Billing" });
    expect(expectedCell("similar(0.8): hello")).toEqual({ type: "similar", threshold: 0.8, value: "hello" });
    expect(expectedCell("grade: is kind")).toEqual({ type: "llm-rubric", value: "is kind" });
    expect(expectedCell("is-json")).toEqual({ type: "is-json" });
    expect(expectedCell("Note: closed")).toEqual({ type: "equals", value: "Note: closed" });
    expect(expectedCell("cost")).toEqual({ type: "equals", value: "cost" });
  });
});

describe("fromPromptfoo", () => {
  const config = `description: Support
prompts:
  - file://prompts/reply.txt
  - "Answer {{question}} for {{plan}} users"
providers:
  - id: anthropic:messages:claude-haiku-5-5
    config: { temperature: 0, max_tokens: 200 }
  - openai:chat:gpt-x
  - my-provider.js
assertionTemplates:
  polite: { type: llm-rubric, value: Is polite }
defaultTest:
  vars: { plan: free }
  assert:
    - { type: not-contains, value: As an AI }
    - { type: icontains, value: "{{plan}}" }
tests:
  - vars: { question: [Can I cancel?, Can I pay later?] }
    assert:
      - $ref: "#/assertionTemplates/polite"
      - type: assert-set
        assert: [{ type: contains, value: yes sir }]
  - description: long
    vars: { question: file://long.txt, plan: pro }
    assert: [{ type: python, value: file://check.py }]
`;
  const [reply, inline] = made(config, { "evals/prompts/reply.txt": "Reply to {{question}} ({{plan}})" });

  it("writes one test file per prompt, with the prompt read from where it is", () => {
    expect([reply.name, inline.name]).toEqual(["reply.yaml", "answer-question-for-plan-users.yaml"]);
    expect(reply.suite.prompt).toEqual({ file: "../evals/prompts/reply.txt" });
    expect(inline.suite.prompt).toBe("Answer {{question}} for {{plan}} users");
    expect(reply.suite).toMatchObject({ model: "anthropic:claude-haiku-5-5", temperature: 0, "max-tokens": 200, expect: [{ "not-contains": "As an AI" }] });
    expect(reply.text).toContain("regressly test --model anthropic:claude-haiku-5-5 --model openai:gpt-x");
  });

  it("makes a case for every value of a list, and fills vars into the checks", () => {
    expect(reply.suite.cases).toEqual([
      { name: "free", vars: { plan: "free", question: "Can I cancel?" }, expect: [{ icontains: "free" }, { judge: "Is polite" }, { contains: "yes sir" }] },
      { name: "free (2)", vars: { plan: "free", question: "Can I pay later?" }, expect: [{ icontains: "free" }, { judge: "Is polite" }, { contains: "yes sir" }] },
      { name: "long", vars: { plan: "pro", question: { file: "../evals/long.txt" } }, expect: [{ icontains: "pro" }] },
    ]);
  });

  it("says what it left out, in the file too", () => {
    expect(reply.left).toEqual(['python: it runs code, check.py; a run check can do that (case "long")', "provider my-provider.js: regressly has no such provider"]);
    expect(reply.text).toContain("# Not brought over:\n#   python: it runs code, check.py; a run check can do that (case \"long\")\n");
  });

  it("reads a chat, rows of a CSV file, and a function's own names for the vars", () => {
    const [chat, py] = made("prompts: [file://chat.json, 'p.py:ask']\nproviders: [echo]\ntests: rows.csv\n", {
      "evals/chat.json": '[{"role":"system","content":"Be kind."},{"role":"user","content":"Hi"},{"role":"assistant","content":"Hello"},{"role":"user","content":"{{text}}"}]',
      "evals/rows.csv": "text,__expected,__metric\nhow,contains: ok,m\nwhy,because,\n",
      "evals/p.py": 'def ask(context):\n    query = context["vars"]["text"]\n    prompt = f"Q: {query}"\n    return prompt\n',
    });
    expect(chat.suite).toMatchObject({ system: "Be kind.", history: [{ user: "Hi" }, { assistant: "Hello" }], prompt: "{{text}}" });
    expect(chat.suite.cases).toEqual([{ name: "how", vars: { text: "how" }, expect: [{ contains: "ok" }] }, { name: "why", vars: { text: "why" }, expect: [{ equals: "because" }] }]);
    expect(chat.left).toEqual(["__metric: a column of rows.csv with settings regressly doesn't have"]);
    expect(py.suite.prompt).toEqual({ file: "../evals/p.py", name: "ask" });
    expect(py.suite.cases[0].vars).toEqual({ query: "how" });
    expect(parseSuite(chat.text, "regressly/chat.yaml").cases).toHaveLength(2);
  });

  it("never lets a case without a check pass", () => {
    const [one] = made('prompts: ["Say {{a}}"]\ntests: [{ vars: { a: hi }, assert: [{ type: javascript, value: "true" }] }]\n');
    expect(one.suite.cases[0].expect).toEqual([{ icontains: "TODO words a good answer must have" }]);
  });

  it("refuses a file that isn't a promptfoo config", () => {
    expect(() => made("a: 1\n")).toThrow(/not a promptfoo config/);
    expect(() => made("prompts: [\n")).toThrow(/not valid YAML/);
  });
});

describe("regressly import (built)", () => {
  let dir: string;
  const cli = async (...args: string[]) => {
    try {
      return { code: 0, ...(await promisify(execFile)("node", [resolve("dist/cli.js"), ...args], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, NO_COLOR: "1" } })) };
    } catch (error) {
      return error as { code: number; stdout: string; stderr: string };
    }
  };
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "regressly-pf-"));
    await mkdir(dirname(join(dir, "evals/x")), { recursive: true });
    await writeFile(join(dir, "evals/promptfooconfig.yaml"), 'prompts: ["Say {{a}}", "Shout {{b}}"]\nproviders: [echo]\ntests: [{ vars: { a: hi }, assert: [{ type: contains, value: hi }] }]\n');
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("writes files that run, names what is left to do, and never overwrites", async () => {
    const out = await cli("import", "evals/promptfooconfig.yaml");
    expect(out.stdout).toContain("Wrote 2 test files to regressly: say-a.yaml, shout-b.yaml. 1 case ready.");
    expect(out.stdout).toContain('To finish by hand:\n  regressly/shout-b.yaml, case "hi": the prompt uses {{b}}');
    expect((await cli("test", "regressly/say-a.yaml")).code).toBe(0);
    const before = await readFile(join(dir, "regressly/say-a.yaml"), "utf8");
    expect((await cli("import", "evals/promptfooconfig.yaml")).stderr).toContain("already exists");
    expect(await readFile(join(dir, "regressly/say-a.yaml"), "utf8")).toBe(before);
    expect(await readdir(join(dir, "regressly"))).toHaveLength(2);
  });
});

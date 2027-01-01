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
    expect(checks({ type: "not-starts-with", value: "Sure" })).toEqual([{ "not-starts-with": "Sure" }]);
    expect(checks({ type: "g-eval", value: ["Is polite", "Names the order"] })).toEqual([{ judge: "Is polite" }, { judge: "Names the order" }]);
  });
  it("is named when regressly has nothing like it", () => {
    for (const a of [{ type: "python", value: "len(output.split()) > 3" }, { type: "similar", value: "x" }, { type: "not-is-json" }, { type: "contains", value: "file://x.txt" }, { type: "contains", value: "x", transform: "output.a" }, { type: "bleu", value: "x" }]) {
      expect(checksOf(a), a.type).toHaveProperty("left");
    }
  });
  it("of one line of code becomes checks when it only looks for texts or at the length", () => {
    const js = (value: string) => checksOf({ type: "javascript", value });
    expect(js("output.length >= 50")).toEqual({ checks: [{ "min-chars": 50 }] });
    expect(js("return typeof output === 'string' && output.trim().length > 0 && output.length < 500;\n")).toEqual({ checks: [{ "min-chars": 1 }, { "max-chars": 499 }] });
    expect(js("output.toLowerCase().includes('next') || output.toLowerCase().includes(\"it's\")")).toEqual({ checks: [{ "icontains-any": ["next", "it's"] }] });
    expect(js("(output.includes('a && b') || output.includes('c)')) && !output.includes('d')")).toEqual({ checks: [{ "contains-any": ["a && b", "c)"] }, { "not-contains": "d" }] });
    expect(js("output.startsWith('Ahoy')")).toEqual({ checks: [{ "starts-with": "Ahoy" }] });
    expect(checksOf({ type: "python", value: "'refund' in output.lower() and len(output) <= 80 and 'x' not in output" })).toEqual({ checks: [{ icontains: "refund" }, { "max-chars": 80 }, { "not-contains": "x" }] });
    for (const code of [
      "output.length > 10 ? 1 : 0",
      "output.length >= context.vars.min",
      "output.includes('a') && JSON.parse(output).b",
      "output.includes('a') || output.length > 3",
      "output.includes('a') || !output.includes('b')",
      "output.includes('a') || output.toLowerCase().includes('b')",
      "output.toLowerCase().includes('Paris')",
      "output.includes(context.vars.city)",
      "output.includes('a\\n')",
      "const n = output.length;\nreturn n > 3",
      "typeof output === 'string'",
      "output.length < 1",
      "(output.includes('a')) || (output.includes('b'))",
    ]) expect(js(code), code).toHaveProperty("left");
    expect(checksOf({ type: "javascript", value: "output.length > 3", threshold: 0.5 })).toHaveProperty("left");
  });
  it("about tool calls becomes a tool check when it means the same", () => {
    const t = (kind: string, value: unknown) => checksOf({ type: kind, value });
    expect(t("trajectory:tool-used", ["find", "reply"])).toEqual({ checks: [{ "tool-call": "find" }, { "tool-call": "reply" }] });
    expect(t("trajectory:tool-used", { pattern: "find", min: 2, max: 2 })).toEqual({ checks: [{ "tool-call": { name: "find", times: 2 } }] });
    expect(t("not-trajectory:tool-used", "refund")).toEqual({ checks: [{ "no-tool-call": "refund" }] });
    expect(t("trajectory:tool-args-match", { name: "find", args: { id: "1" } })).toEqual({ checks: [{ "tool-call": { name: "find", args: { id: "1" } } }] });
    expect(t("trajectory:step-count", { type: "tool", max: 3 })).toEqual({ checks: [{ "max-tool-calls": 3 }] });
    for (const [kind, value] of [
      ["trajectory:tool-used", "find*"],
      ["trajectory:tool-used", { pattern: "find", min: 2, max: 3 }],
      ["trajectory:tool-args-match", { name: "find", args: { a: { b: 1 } } }],
      ["trajectory:tool-args-match", { name: "find", mode: "exact", args: { a: 1 } }],
      ["trajectory:step-count", { type: "command", max: 3 }],
      ["tool-call-f1", ["find"]],
    ] as const) expect(t(kind, value), JSON.stringify(value)).toHaveProperty("left");
    expect(t("trajectory:tool-sequence", { steps: ["a", "b"] })).toEqual({ left: expect.stringContaining("tool-order is close to it") });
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
  it("runs an exec: provider in the config's folder, with the prompt as its argument", () => {
    const [m] = made("prompts: ['Q: {{q}}']\nproviders: ['exec: python chain.py --fast', 'python:provider.py', openai:gpt-x]\ntests: [{ vars: { q: hi }, assert: [{ type: contains, value: a }] }]");
    expect(m.suite.model).toBe('exec:cd evals && python chain.py --fast "$(cat)"');
    expect(m.text).toContain(`--model 'exec:cd evals && python chain.py --fast "$(cat)"' --model openai:gpt-x`);
    expect(m.left).toEqual([
      "provider exec: python chain.py --fast: the command gets the prompt as its argument, as in promptfoo, but not the options and context after it",
      expect.stringMatching(/^provider python:provider\.py: to test your own code, write a script .* exec:<command>$/),
    ]);
  });

  it("makes one case of a conversation, with each later test as the next message", () => {
    // the prompt of promptfoo's own documentation
    const prompt = `[
  { "role": "system", "content": "Be brief." },
  {% for completion in _conversation %}
    { "role": "user", "content": "{{ completion.input }}" },
    { "role": "assistant", "content": "{{ completion.output }}" },
  {% endfor %}
  { "role": "user", "content": "{{ question }}" }
]`;
    const test = (question: string, id?: string) => `  - { vars: { question: ${question} }, assert: [{ type: contains, value: a }]${id ? `, metadata: { conversationId: ${id} }` : ""} }`;
    const config = (...tests: string[]) => `prompts: [file://prompt.json]\nproviders: [openai:gpt-x]\ntests:\n${tests.join("\n")}`;
    const [m] = made(config(test("Who founded Facebook?", "one"), test("Where is Yosemite?", "two"), test("Where does he live?", "one"), test("Which state?", "one")), { "evals/prompt.json": prompt });
    expect(m.left).toEqual([]);
    expect(m.suite).toMatchObject({ system: "Be brief.", prompt: "{{ question }}" });
    expect(m.suite).not.toHaveProperty("history");
    expect(m.suite.cases).toEqual([
      { name: "Who founded Facebook?", vars: { question: "Who founded Facebook?" }, expect: [{ contains: "a" }], then: [{ user: "Where does he live?", expect: [{ contains: "a" }] }, { user: "Which state?", expect: [{ contains: "a" }] }] },
      { name: "Where is Yosemite?", vars: { question: "Where is Yosemite?" }, expect: [{ contains: "a" }] },
    ]);
    expect(parseSuite(m.text, "regressly/prompt.yaml").cases[0].then).toHaveLength(2);
    // the other way to write the user's message, as promptfoo's example has it
    const last = prompt.replace("completion.input", "completion.prompt[completion.prompt.length - 1].content");
    expect(made(config(test("a"), test("b")), { "evals/prompt.json": last })[0].suite.cases).toHaveLength(1);
    // without an id, all tests are one conversation
    expect(made(config(test("a"), test("b"), test("c")), { "evals/prompt.json": prompt })[0].suite.cases).toHaveLength(1);
    // a loop that does something else with the answers is left to the reader
    const [odd] = made(config(test("a"), test("b")), { "evals/prompt.json": prompt.replace("{{ completion.input }}", "Earlier") });
    expect(odd.suite.cases).toHaveLength(2);
    expect(odd.left).toEqual([expect.stringContaining("(_conversation): write them as the messages of one case")]);
  });

  it("knows the clouds' models, and says what is asked in another way", () => {
    const of = (id: string) => {
      const [m] = made(`prompts: ['{{q}}']\nproviders: ['${id}']\ntests: [{ vars: { q: hi }, assert: [{ type: contains, value: a }] }]`);
      return [/^model: (.*)$/m.exec(m.text)?.[1].replace(/^"|"$/g, ""), m.left.length];
    };
    expect(of("bedrock:us.anthropic.claude-haiku-4-5-20251001-v1:0")).toEqual(["bedrock:us.anthropic.claude-haiku-4-5-20251001-v1:0", 0]);
    expect(of("bedrock:converse:us.anthropic.claude-sonnet-5")).toEqual(["bedrock:us.anthropic.claude-sonnet-5", 0]);
    expect(of("bedrock:runtime:chat:openai.gpt-oss-120b-1:0")).toEqual(["bedrock:openai.gpt-oss-120b-1:0", 1]);
    expect(of("vertex:claude-sonnet-5-5")).toEqual(["vertex:claude-sonnet-5-5", 0]);
    expect(of("vertex:chat:gemini-3.8-flash")).toEqual(["gemini:gemini-3.8-flash", 1]);
    for (const id of ["bedrock:kb:us.anthropic.claude-sonnet-5", "bedrock:video:luma.ray-v2:0", "bedrock:converse:arn:aws:bedrock:us-east-1:1:application-inference-profile/claude", "vertex:live:gemini-3.8-live"]) expect(of(id), id).toEqual([undefined, 1]);
  });

  it("brings over the provider's tools and answer schema", () => {
    const with_ = (config: string) => made(`prompts: ['{{q}}']\nproviders: [{ id: openai:gpt-x, config: ${config} }]\ntests: [{ vars: { q: hi }, assert: [{ type: trajectory:tool-used, value: find }] }]`)[0];
    const format = { type: "json_schema", json_schema: { name: "t", strict: true, schema: { type: "object", properties: {} } } };
    const m = with_(`{ tool_choice: auto, tools: [{ type: function, function: { name: find, parameters: { type: object, properties: {} } } }], response_format: ${JSON.stringify(format)} }`);
    expect(m.left).toEqual([]);
    const suite = parseSuite(m.text, "regressly/q.yaml");
    expect(suite).toMatchObject({ tools: [{ name: "find" }], outputSchema: { name: "t", strict: true } });
    expect(suite.cases[0].expect).toEqual([{ type: "tool-call", name: "find" }]);
    expect(with_("{ tools: file://tools.yaml, response_format: file://./format.json }").suite).toMatchObject({ tools: { file: "../evals/tools.yaml" }, "output-schema": { file: "../evals/format.json" } });
    expect(with_("{ response_format: { type: json_schema, name: t, schema: file://schema.json } }").suite["output-schema"]).toEqual({ file: "../evals/schema.json" });
    // what the provider runs itself, JSON without a schema, and a forced tool are named
    const rest = with_("{ tools: [{ type: web_search_20250305, name: web_search }], response_format: { type: json_object }, tool_choice: required }");
    expect(rest.left).toEqual([expect.stringMatching(/config.tools/), expect.stringMatching(/config.response_format/), expect.stringMatching(/config.tool_choice/)]);
    expect(rest.suite).not.toHaveProperty("tools");
  });

  it("brings over the images and PDFs of a chat prompt", () => {
    const chat = JSON.stringify([
      { role: "system", content: "Read receipts." },
      { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,{{before}}" } }, { type: "text", text: "First?" }] },
      { role: "assistant", content: "$5" },
      { role: "user", content: [{ type: "text", text: "{{q}}" }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "{{photo}}" } }, { type: "document", source: { type: "base64", media_type: "application/pdf", data: "file://rules.pdf" } }] },
    ]);
    const tests = "tests: [{ vars: { q: Total?, before: file://a.png, photo: file://pics/b.jpg, notes: file://n.txt }, assert: [{ type: contains, value: '5' }] }]";
    const [m] = made(`prompts: [file://chat.json]\nproviders: [openai:gpt-x]\n${tests}`, { "evals/chat.json": chat });
    expect(m.left).toEqual([]);
    expect(m.suite).toMatchObject({
      system: "Read receipts.",
      history: [{ user: "First?", attach: "{{before}}" }, { assistant: "$5" }],
      prompt: "{{q}}",
      attach: ["{{photo}}", "../evals/rules.pdf"],
      cases: [{ vars: { q: "Total?", before: "../evals/a.png", photo: "../evals/pics/b.jpg", notes: { file: "../evals/n.txt" } } }],
    });
    const png = Buffer.from("\x89PNG\r\n\x1a\n", "latin1").toString("base64");
    const [c] = parseSuite(m.text, "regressly/chat.yaml", { read: (_, encoding) => (encoding === "base64" ? png : "text") }).cases;
    expect([c.history![0].attachments!.map((a) => a.name), c.attachments!.map((a) => a.name)]).toEqual([["a.png"], ["b.jpg", "rules.pdf"]]);
    // audio, or an image at an address, is said and not dropped
    const [odd] = made(`prompts: [file://chat.json]\nproviders: [openai:gpt-x]\n${tests}`, { "evals/chat.json": '[{"role":"user","content":[{"type":"input_audio","input_audio":{"data":"x"}}]}]' });
    expect(odd.left[0]).toMatch(/^the chat has a message with a part regressly can't read/);
  });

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
      { name: "Can I cancel?", vars: { plan: "free", question: "Can I cancel?" }, expect: [{ icontains: "free" }, { judge: "Is polite" }, { contains: "yes sir" }] },
      { name: "Can I pay later?", vars: { plan: "free", question: "Can I pay later?" }, expect: [{ icontains: "free" }, { judge: "Is polite" }, { contains: "yes sir" }] },
      { name: "long", vars: { plan: "pro", question: { file: "../evals/long.txt" } }, expect: [{ icontains: "pro" }] },
    ]);
  });

  it("says what it left out, in the file too", () => {
    expect(reply.left).toEqual(['python: it runs code, check.py; a run check can do that (case "long")', expect.stringMatching(/^provider my-provider\.js: to test your own code, write a script/)]);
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

  it("runs a promptfoo exec: script as promptfoo does", async () => {
    await mkdir(join(dir, "my evals"));
    await writeFile(join(dir, "my evals/chain.mjs"), 'import { basename } from "node:path";\nconsole.log(`${basename(process.cwd())}: ${process.argv[2]}`);\n');
    await writeFile(join(dir, "my evals/pf.yaml"), "prompts: ['Run \"{{a}}\" $HOME']\nproviders: ['exec: node chain.mjs']\ntests: [{ vars: { a: it's }, assert: [{ type: equals, value: 'my evals: Run \"it''s\" $HOME' }] }]\n");
    await cli("import", "my evals/pf.yaml");
    const out = await cli("test", "regressly/run-a-home.yaml", "--verbose");
    expect([out.code, out.stdout]).toEqual([0, expect.stringContaining("Cases 1/1 passed")]);
  });
});

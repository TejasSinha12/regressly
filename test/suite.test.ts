import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCheck } from "../src/checks.js";
import { filterSuites, findSuiteFiles, loadSuites, parseSuite, render, resolveFileRef, SuiteError } from "../src/suite.js";

const good = `
model: echo
system: You answer for {{company}}.
prompt: "Q: {{question}}"
expect:
  - max-words: 100
cases:
  - name: refund
    vars: { company: Acme, question: Refund? }
    expect:
      - contains: refund
  - vars: { company: Acme, question: Hours?, extra: 3 }
`;

describe("suite files", () => {
  it("parses a suite with shared checks, defaults and unnamed cases", () => {
    const s = parseSuite(good, "tests/support.yaml");
    expect(s.name).toBe("support");
    expect(s.temperature).toBe(0);
    expect(s.maxTokens).toBe(16000);
    expect(s.effort).toBeUndefined();
    expect(s.cases.map((c) => c.name)).toEqual(["refund", "case 2"]);
    expect(s.cases[1].vars.extra).toBe("3");
    expect(s.expect).toHaveLength(1);
  });

  it("gives every case the file's shared vars, and lets a case override them", () => {
    const s = parseSuite(
      "prompt: '{{company}}: {{question}}'\nvars: { company: Acme, question: default }\ncases:\n  - { name: a, vars: { question: Refund? }, expect: [{ contains: x }] }\n  - { name: b, vars: { company: Globex }, expect: [{ contains: x }] }",
      "a.yaml",
    );
    expect(s.cases[0].vars).toEqual({ company: "Acme", question: "Refund?" });
    expect(s.cases[1].vars).toEqual({ company: "Globex", question: "default" });
    expect(() => parseSuite("prompt: hi\nvars: [a]\ncases:\n  - expect: [{ contains: x }]", "a.yaml")).toThrow(/"vars" must be a map/);
  });

  it("refuses settings it doesn't know, so a misspelled one is never skipped silently", () => {
    const file = (top: string, inCase = "") => `prompt: hi\n${top}\nexpect: [{ max-words: 5 }]\ncases:\n  - name: a\n${inCase}`;
    expect(() => parseSuite(file("", "    expects: [{ contains: x }]"), "a.yaml")).toThrow('a.yaml, case "a": unknown setting "expects". Did you mean "expect"?');
    expect(() => parseSuite(file("max_tokens: 5"), "a.yaml")).toThrow('Did you mean "max-tokens"?');
    expect(() => parseSuite(file("judgeModel: echo"), "a.yaml")).toThrow('Did you mean "judge-model"?');
    expect(() => parseSuite(file("threshold: 5"), "a.yaml")).toThrow(/unknown setting "threshold"\. Settings here: name, model/);
    expect(() => parseSuite("prompt: hi\ncases:\n  - expect: [{ contain: x }]", "a.yaml")).toThrow(/unknown check "contain"\. Did you mean "contains"\?/);
    // x- names are free, e.g. for YAML anchors; an older commit's typo is skipped
    expect(parseSuite(file("x-shared: &s { q: 1 }", "    vars: *s"), "a.yaml").cases[0].vars).toEqual({ q: "1" });
    expect(parseSuite(file("max_tokens: 5"), "a.yaml", { ignoreUnknown: true }).cases).toHaveLength(1);
  });

  it("fills a case's vars into its checks and the shared ones", () => {
    const s = parseSuite(
      `prompt: "{{q}}"
expect: [{ max-words: 9 }, { icontains: "{{expected}}" }, { regex: "/^{{expected}}/" }]
cases:
  - name: a
    vars: { q: hi, expected: "$5 (approx.)" }
    expect: [{ contains: "{{q}} and {{other}}" }]
  - name: b
    vars: { q: yo, expected: free }`,
      "a.yaml",
    );
    expect(s.expect).toEqual([{ type: "max-words", value: 9 }]);
    expect(s.cases[0].expect).toEqual([
      { type: "contains", value: "$5 (approx.)", ignoreCase: true },
      { type: "regex", value: "^\\$5 \\(approx\\.\\)", flags: "" },
      // no var called "other": the answer itself may hold {{other}}
      { type: "contains", value: "hi and {{other}}", ignoreCase: false },
    ]);
    expect(s.cases[1].expect[0]).toMatchObject({ value: "free" });
    expect(() => parseSuite('prompt: hi\nexpect: [{ contains: "{{x}}" }]\ncases:\n  - { name: a, vars: { x: 1 } }\n  - { name: b }', "a.yaml")).toThrow(
      'a.yaml, case "b": a check uses {{x}} but the case has no var called "x"',
    );
  });

  it("matches a filled-in value that reads as JSON as a value too, in json-field and tool-call", () => {
    const suite = parseSuite(
      `prompt: "{{q}}"
tools: [{ name: get_order }]
expect:
  - json-field: { path: n, equals: "{{n}}" }
  - json-field: { path: n, one-of: ["{{n}}", none] }
  - tool-call: { name: get_order, args: { id: "{{n}}", note: "no. {{n}}", limit: { max: 5 }, who: { equals: "{{who}}" } } }
cases:
  - name: number
    vars: { q: hi, n: 2, who: "007" }
  - name: list
    vars: { q: hi, n: [a, b], who: Ann }
    expect: [{ equals: "{{who}}" }]`,
      "a.yaml",
    );
    const [number, list] = suite.cases.map((c) => c.expect);
    expect(number[0]).toMatchObject({ oneOf: ["2", 2] });
    expect(number[1]).toMatchObject({ oneOf: ["2", 2, "none"] });
    // 007 is not a JSON number: an id like that stays text
    expect(number[2]).toMatchObject({ args: { id: { "one-of": ["2", 2] }, note: "no. 2", limit: { max: 5 }, who: { equals: "007" } } });
    expect(runCheck(number[0], '{"n": 2}').pass).toBe(true);
    expect(runCheck(number[0], '{"n": "2"}').pass).toBe(true);
    expect(runCheck(number[0], '{"n": 3}').reason).toBe('$.n is 3, not one of "2", 2');
    expect(runCheck(list[0], '{"n": ["a", "b"]}').pass).toBe(true);
    expect(list[3]).toEqual({ type: "equals", value: "Ann" });
    const range = parseSuite('prompt: hi\ncases:\n  - vars: { low: 0.5 }\n    expect: [{ json-field: { path: n, min: "{{low}}" } }]', "a.yaml").cases[0].expect[0];
    expect(range).toMatchObject({ match: { min: 0.5 } });
    expect(() => parseSuite('prompt: hi\ncases:\n  - vars: { low: few }\n    expect: [{ json-field: { path: n, min: "{{low}}" } }]', "a.yaml")).toThrow(/min needs a number/);
  });

  it("takes a check's whole list from a case's var", () => {
    const s = parseSuite(
      `prompt: "{{q}}"
tools: [{ name: move }]
expect: [{ contains-all: "{{must}}" }, { not-icontains: "{{never}}" }, { json-field: { path: a, one-of: "{{must}}" } }, { tool-call: { name: move, args: { to: { one-of: "{{must}}" } } } }]
cases:
  - { name: a, vars: { q: hi, must: [30 days, 5], never: sorry } }
  - { name: b, vars: { q: hi, must: '["x"]', never: [sorry, "as an AI"] } }`,
      "a.yaml",
    );
    expect(s.cases[0].expect).toMatchObject([{ values: ["30 days", "5"] }, { values: ["sorry"] }, { oneOf: ["30 days", 5] }, { args: { to: { "one-of": ["30 days", 5] } } }]);
    expect(s.cases[1].expect).toMatchObject([{ values: ["x"] }, { values: ["sorry", "as an AI"] }, { oneOf: ["x"] }, { args: { to: { "one-of": ["x"] } } }]);
    // text where a list is needed is still an error that names the case
    expect(() => parseSuite('prompt: hi\nexpect: [{ contains-all: "{{must}}" }]\ncases: [{ name: a, vars: { must: 30 days } }]', "a.yaml")).toThrow(/case "a", check 1: "contains-all" needs a list/);
  });

  it("reads the schema the app asks for, bare, in either API's wrapping, or from a file", () => {
    const schema = { type: "object", properties: { category: { type: "string" } } };
    const read = (value: unknown, file = "") => parseSuite(JSON.stringify({ prompt: "hi", "output-schema": value, cases: [{ expect: [{ json: true }] }] }), "a.yaml", { read: () => file }).outputSchema;
    expect(read(schema)).toEqual({ name: "answer", schema, strict: true });
    expect(read({ type: "json_schema", schema })).toEqual({ name: "answer", schema, strict: true });
    expect(read({ type: "json_schema", json_schema: { name: "ticket", schema } })).toEqual({ name: "ticket", schema, strict: false });
    const openai = { type: "json_schema", json_schema: { name: "ticket", schema, strict: true } };
    expect(read({ file: "s.json" }, JSON.stringify(openai))).toEqual({ name: "ticket", schema, strict: true });
    expect(read(undefined)).toBeUndefined();
    expect(() => read({ category: "string" })).toThrow(/"output-schema" must be the JSON Schema the app sends/);
    expect(() => read({ file: "s.json" }, "[1]")).toThrow(/\(from s.json\) must be the JSON Schema/);
    expect(() => read({ file: "../../s.json" })).toThrow(/outside the project folder/);
  });

  it("reads the results of tools the model already called, with the case's vars filled in", () => {
    const file = (results: string, tools = "tools: [{ name: get_order }]") => `prompt: hi\n${tools}\ncases:\n  - name: a\n    vars: { id: "12", note: 'say "hi"' }\n    tool-results: ${results}\n    expect: [{ contains: x }]`;
    const read = (results: string) => parseSuite(file(results), "t/a.yaml", { read: (path) => `text of ${path}` }).cases[0].toolResults;
    expect(read(`[{ call: get_order, args: { id: "{{id}}", n: 2 }, result: { note: "{{note}}", items: [1] } }, { call: get_order, result: "none for {{id}}" }, { call: get_order, result: { file: order.json } }]`)).toEqual([
      { name: "get_order", input: { id: "12", n: 2 }, result: '{"note":"say \\"hi\\"","items":[1]}' },
      { name: "get_order", input: {}, result: "none for 12" },
      { name: "get_order", input: {}, result: "text of t/order.json" },
    ]);
    // a list in the list: tools the model asked for in one message
    expect(read("[[{ call: get_order, result: a }, { call: get_order, result: b }], { call: get_order, result: c }]")!.map((t) => [t.result, t.together])).toEqual([["a", undefined], ["b", true], ["c", undefined]]);
    expect(() => read("[[]]")).toThrow(/must be a list like/);
    expect(() => read("[{ call: get_ordr, result: x }]")).toThrow('"tool-results" names "get_ordr", but the file\'s tools are get_order');
    expect(() => parseSuite(file("[{ call: get_order, result: x }]", ""), "a.yaml")).toThrow('the file has no "tools:" list');
    expect(() => read("[{ call: get_order }]")).toThrow(/tool result 1: "tool-results" must be a list like/);
    expect(() => read("[{ call: get_order, arg: {}, result: x }]")).toThrow(/unknown setting "arg". Did you mean "args"/);
    expect(() => read('[{ call: get_order, result: "{{nope}}" }]')).toThrow(/no var called "nope"/);
  });

  it("reads chat history for the file and per case, with placeholders", () => {
    const yaml = `prompt: "{{reply}}"
history:
  - user: I ordered a {{item}}.
  - assistant: What's the order number?
cases:
  - name: shared
    vars: { reply: "123", item: lamp }
    expect: [{ contains: x }]
  - name: own
    vars: { reply: "yes" }
    history:
      - user: Can I cancel?
      - assistant: Sure, shall I?
    expect: [{ contains: x }]`;
    const s = parseSuite(yaml, "chat.yaml");
    expect(s.history).toEqual([
      { role: "user", content: "I ordered a {{item}}." },
      { role: "assistant", content: "What's the order number?" },
    ]);
    expect(s.cases[0].history).toBeUndefined();
    expect(s.cases[1].history?.[0]).toEqual({ role: "user", content: "Can I cancel?" });
    // the shared history needs {{item}}; the case with its own history doesn't
    expect(() => parseSuite(yaml.replace("reply: \"123\", item: lamp", "reply: \"123\""), "chat.yaml")).toThrow(/case "shared": the prompt uses \{\{item\}\}/);
  });

  it("explains chat history that can't be sent", () => {
    const withHistory = (h: string) => `prompt: hi\nhistory: ${h}\ncases:\n  - expect: [{ contains: x }]`;
    expect(() => parseSuite(withHistory("[{ assistant: hi }, { user: yo }]"), "a.yaml")).toThrow(/message 1 should be from the user/);
    expect(() => parseSuite(withHistory("[{ user: hi }]"), "a.yaml")).toThrow(/must end with an assistant message/);
    expect(() => parseSuite(withHistory("[{ user: hi, assistant: yo }]"), "a.yaml")).toThrow(/history message 1: "history" must be a list/);
    expect(() => parseSuite(withHistory("[{ system: hi }]"), "a.yaml")).toThrow(/"history" must be a list/);
    expect(() => parseSuite(withHistory("hello"), "a.yaml")).toThrow(/"history" must be a list/);
  });

  it("fills placeholders and refuses unknown ones", () => {
    expect(render("Hi {{ name }}", { name: "Tejas" }, "t")).toBe("Hi Tejas");
    expect(() => parseSuite("prompt: Hi {{nme}}\ncases:\n  - vars: { name: x }\n    expect: [{ contains: x }]", "a.yaml")).toThrow(
      /uses \{\{nme\}\} but the case has no var called "nme"/,
    );
    expect(() => parseSuite("prompt: '{{a}} {{b}} {{a}}'\ncases:\n  - expect: [{ contains: x }]", "a.yaml")).toThrow(
      /uses 2 vars the case doesn't set:\n  a\n  b\nAdd them to the case's vars/,
    );
  });

  it("explains what is wrong", () => {
    expect(() => parseSuite("cases: []", "a.yaml")).toThrow(/"prompt" is missing/);
    expect(() => parseSuite("prompt: hi\ncases: []", "a.yaml")).toThrow(/at least one case/);
    expect(() => parseSuite("prompt: hi\ncases:\n  - name: x", "a.yaml")).toThrow(/nothing to check/);
    expect(() => parseSuite("prompt: hi\ncases:\n  - { name: x, expect: [{equals: a}] }\n  - { name: x, expect: [{equals: a}] }", "a.yaml")).toThrow(
      /two cases are called "x"/,
    );
    expect(() => parseSuite("prompt: [", "a.yaml")).toThrow(SuiteError);
    expect(() => parseSuite('prompt: x\nexpect: [{ json-field: { path: items[0].sku } }]', "a.yaml")).toThrow(/put quotes around that text, e.g. path: "items\[0\].sku"/);
    expect(() => parseSuite("prompt: x\nvars: { greeting: Hello {name} }", "a.yaml")).toThrow(/starts a new list or map/);
    expect(() => parseSuite("prompt: [", "a.yaml")).not.toThrow(/starts a new list or map/);
    expect(() => parseSuite("prompt: hi\neffort: huge\ncases:\n  - expect: [{equals: a}]", "a.yaml")).toThrow(/"effort" must be one of/);
  });

  it("finds suites in folders, sorted, and rejects duplicate names", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-"));
    await mkdir(join(dir, "nested"));
    await writeFile(join(dir, "b.yaml"), good);
    await writeFile(join(dir, "nested", "a.yml"), good.replace("system", "name: other\nsystem"));
    await writeFile(join(dir, "notes.txt"), "ignored");
    const suites = await loadSuites([dir]);
    expect(suites.map((s) => s.name)).toEqual(["b", "other"]);
    await writeFile(join(dir, "nested", "b.yaml"), good);
    await expect(loadSuites([dir])).rejects.toThrow(/both called "b"/);
  });

  it("explains file references that can't be used", () => {
    const read = () => {
      throw new Error("ENOENT");
    };
    const suite = (prompt: string) => `prompt: ${prompt}\ncases:\n  - expect: [{ contains: x }]`;
    expect(() => parseSuite(suite("{ file: missing.md }"), "t/a.yaml", { read })).toThrow(/points to missing.md, which could not be read \(looked for t\/missing.md\)/);
    expect(() => parseSuite(suite("{ file: /etc/passwd }"), "t/a.yaml", { read })).toThrow(/not an absolute path/);
    expect(() => parseSuite(suite("{ file: ../../secret.txt }"), "t/a.yaml", { read })).toThrow(/outside the project folder/);
    expect(() => parseSuite(suite("{ path: x.md }"), "t/a.yaml", { read })).toThrow(/must be text, \{ file: path\/to\/prompt.md \}, \{ file: app\/prompts.py, name:/);
    expect(parseSuite(suite("{ file: ../p.md }"), "t/a.yaml", { read: (p) => `read ${p}` }).prompt).toBe("read p.md");
    expect(resolveFileRef("prompts/x.md", "regressly/a.yaml")).toBe(join("regressly", "prompts", "x.md"));
  });

  it("reads var values from files, and keeps other maps as JSON", () => {
    const files: Record<string, string> = { [join("t", "fixtures", "article.txt")]: "A long article." };
    const read = (p: string) => {
      if (!(p in files)) throw new Error("ENOENT");
      return files[p];
    };
    const text = "prompt: '{{article}} {{meta}}'\ncases:\n  - vars: { article: { file: fixtures/article.txt }, meta: { file: a, lang: en } }\n    expect: [{ contains: x }]";
    const s = parseSuite(text, "t/a.yaml", { read });
    expect(s.cases[0].vars.article).toBe("A long article.");
    expect(s.cases[0].vars.meta).toBe('{"file":"a","lang":"en"}');
    expect(() => parseSuite(text.replace("article.txt", "gone.txt"), "t/a.yaml", { read })).toThrow(/var "article" points to fixtures\/gone.txt, which could not be read/);
  });
});

describe("filterSuites", () => {
  const suites = [
    parseSuite("model: echo\nprompt: hi\nexpect: [{ contains: hi }]\ncases:\n  - name: Refund policy\n  - name: opening hours\n", "regressly/support.yaml"),
    parseSuite("model: echo\nprompt: hi\nexpect: [{ contains: hi }]\ncases:\n  - name: invoice\n", "regressly/extract.yaml"),
  ];
  it("keeps cases whose name contains the text, ignoring case, and drops emptied files", () => {
    const kept = filterSuites(suites, "refund");
    expect(kept.map((s) => [s.name, s.cases.map((c) => c.name)])).toEqual([["support", ["Refund policy"]]]);
  });
  it("keeps every case of a test file whose name matches", () => {
    expect(filterSuites(suites, "extract")[0].cases.map((c) => c.name)).toEqual(["invoice"]);
    expect(filterSuites(suites, "nothing")).toEqual([]);
  });
});

describe("tools", () => {
  const withTools = (tools: string) => `
model: echo
prompt: "Where is order {{id}}?"
tools:
${tools}
cases:
  - vars: { id: "1" }
    expect: [{ contains: x }]
`;

  it("reads Claude's shape, OpenAI's shape and OpenAI's full function entries", () => {
    const s = parseSuite(
      withTools(`  - name: get_order
    description: Look up an order
    input_schema: { type: object, properties: { order_id: { type: string } }, required: [order_id] }
  - name: cancel_order
    parameters: { type: object, properties: { order_id: { type: string } } }
  - type: function
    function: { name: escalate, description: Hand over to a person }`),
      "t.yaml",
    );
    expect(s.tools.map((t) => t.name)).toEqual(["get_order", "cancel_order", "escalate"]);
    expect(s.tools[0]).toEqual({ name: "get_order", description: "Look up an order", schema: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"] } });
    expect(s.tools[1].schema.properties).toEqual({ order_id: { type: "string" } });
    // a tool with no arguments gets an empty object schema, which both APIs need
    expect(s.tools[2].schema).toEqual({ type: "object", properties: {} });
    expect(parseSuite(good, "t.yaml").tools).toEqual([]);
  });

  it("explains broken tool lists", () => {
    expect(() => parseSuite(withTools("  - description: no name"), "t.yaml")).toThrow(/tool 1: each tool needs a name/);
    expect(() => parseSuite(withTools("  - name: get order"), "t.yaml")).toThrow(/letters, digits/);
    expect(() => parseSuite(withTools("  - name: a\n  - name: a"), "t.yaml")).toThrow(/two tools are called "a"/);
    expect(() => parseSuite(withTools("  - { name: a, input_schema: { type: string } }"), "t.yaml")).toThrow(/type: object/);
    expect(() => parseSuite(withTools("  - { name: a, args: {} }"), "t.yaml")).toThrow(/unknown field "args"/);
  });

  it("reads the app's own tool definitions from a JSON or YAML file", () => {
    const files: Record<string, string> = {
      [join("app", "tools.json")]: JSON.stringify([{ type: "function", function: { name: "get_order", parameters: { type: "object", properties: {} } } }]),
      [join("app", "request.json")]: JSON.stringify({ model: "x", tools: [{ name: "escalate", input_schema: { type: "object" } }] }),
      [join("app", "bad.json")]: JSON.stringify({ name: "x" }),
    };
    const read = (p: string) => {
      if (!(p in files)) throw new Error("missing");
      return files[p];
    };
    const at = (ref: string) => parseSuite(withTools("").replace("tools:\n", `tools: { file: ${ref} }\n`), join("tests", "t.yaml"), { read });
    expect(at("../app/tools.json").tools.map((t) => t.name)).toEqual(["get_order"]);
    expect(at("../app/request.json").tools.map((t) => t.name)).toEqual(["escalate"]);
    expect(() => at("../app/bad.json")).toThrow(/must hold a list of tools/);
    expect(() => at("../app/nope.json")).toThrow(/could not be read/);
    expect(() => at("../../outside.json")).toThrow(/outside the project/);
  });

  it("mixes tools from several files and tools written out in one list", () => {
    const files: Record<string, string> = {
      [join("app", "tools.py")]: 'TOOLS = [{"name": "get_order", "input_schema": {"type": "object", "properties": {}}}]\n',
      [join("app", "agents.ts")]: 'import { tool } from "@openai/agents";\nexport const refund = tool({ name: "refund", parameters: { type: "object", properties: {} }, execute: async () => "" });\n',
      [join("app", "tools.json")]: JSON.stringify([{ name: "escalate" }]),
    };
    const read = (p: string) => {
      if (!(p in files)) throw new Error("missing");
      return files[p];
    };
    const at = (list: string) => parseSuite(withTools(list), join("tests", "t.yaml"), { read });
    const list = "  - { file: ../app/tools.py, name: TOOLS }\n  - { file: ../app/agents.ts, name: refund }\n  - { file: ../app/tools.json }\n  - { name: wait, description: Wait a bit }";
    expect(at(list).tools.map((t) => t.name)).toEqual(["get_order", "refund", "escalate", "wait"]);
    expect(() => at("  - { file: ../app/tools.json }\n  - { name: escalate }")).toThrow(/two tools are called "escalate"/);
  });

  it("reads tools kept in the app's code with { file, name }, one constant or several", () => {
    const files: Record<string, string> = {
      [join("app", "tools.py")]: 'TOOLS = [{"name": "get_order", "input_schema": {"type": "object", "properties": {}}}]\nESCALATE = {"type": "function", "function": {"name": "escalate"}}\nREQUEST = {"model": "m", "tools": [{"name": "cancel"}]}\nBUILT = [tool("x")]\nN = 3\n',
      [join("app", "tools.json")]: "[]",
    };
    const read = (p: string) => {
      if (!(p in files)) throw new Error("missing");
      return files[p];
    };
    const at = (ref: string) => parseSuite(withTools("").replace("tools:\n", `tools: ${ref}\n`), join("tests", "t.yaml"), { read });
    expect(at("{ file: ../app/tools.py, name: TOOLS }").tools.map((t) => t.name)).toEqual(["get_order"]);
    expect(at("{ file: ../app/tools.py, name: [TOOLS, ESCALATE, REQUEST] }").tools.map((t) => t.name)).toEqual(["get_order", "escalate", "cancel"]);
    expect(() => at("{ file: ../app/tools.py, name: BUILT }")).toThrow(/"tools": BUILT in ..\/app\/tools.py is built with code at line 4/);
    expect(() => at("{ file: ../app/tools.py, name: N }")).toThrow(/N in ..\/app\/tools.py holds 3, not a tool/);
    expect(() => at("{ file: ../app/tools.json, name: TOOLS }")).toThrow(/is not code. Leave name out/);
  });

  it("reads tools with strict: true the way pydantic_function_tool() sends them", () => {
    const files: Record<string, string> = {
      [join("app", "agent.py")]: 'class Lookup(BaseModel):\n    """Look up an order."""\n    order_id: str\n    note: Optional[str] = None\n',
      [join("app", "tools.json")]: '[{"name": "get_order", "parameters": {"type": "object", "properties": {"id": {"type": "string"}}}}]',
    };
    const read = (p: string) => files[p];
    const at = (ref: string) => parseSuite(withTools("").replace("tools:\n", `tools: ${ref}\n`), join("tests", "t.yaml"), { read });
    expect(at("{ file: ../app/agent.py, name: Lookup, strict: true }").tools[0].schema).toEqual({
      type: "object",
      description: "Look up an order.",
      properties: { order_id: { type: "string" }, note: { anyOf: [{ type: "string" }, { type: "null" }] } },
      required: ["order_id", "note"],
      additionalProperties: false,
    });
    expect(at("{ file: ../app/agent.py, name: Lookup, strict: false }").tools[0].schema.required).toEqual(["order_id"]);
    expect(at("{ file: ../app/tools.json, strict: true }").tools[0].schema).toEqual({
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    });
    expect(() => at("{ file: ../app/agent.py, name: Lookup, strict: yes please }")).toThrow(/strict must be true or false/);
  });

  it("refuses tool checks that name a tool the file doesn't offer", () => {
    const file = (check: string, tools = "tools: [{ name: get_order }]") => `
model: echo
prompt: hi
${tools}
cases:
  - name: a
    expect: [${check}]
`;
    expect(parseSuite(file("{ tool-call: get_order }"), "t.yaml").cases[0].expect[0].type).toBe("tool-call");
    expect(() => parseSuite(file("{ tool-call: getOrder }"), "t.yaml")).toThrow('t.yaml, case "a": "tool-call" names "getOrder", but the file\'s tools are get_order');
    expect(() => parseSuite(file("{ no-tool-call: [refund] }"), "t.yaml")).toThrow(/"refund"/);
    expect(() => parseSuite("prompt: a\ntools: [{ name: x, input_schema: { type: object, unevaluatedProperties: false } }]\ncases: [{ expect: [{ valid-tool-calls: true }] }]", "t.yaml")).toThrow(/"valid-tool-calls" can't check x: .*unevaluatedProperties/);
    expect(() => parseSuite(file("{ tool-order: [refund, cancel] }"), "t.yaml")).toThrow(/"tool-order" names "refund"/);
    expect(() => parseSuite(file("{ max-tool-calls: 2 }", ""), "t.yaml")).toThrow(/add a "tools:" list/);
    expect(() => parseSuite(file("{ no-tool-call: true }", ""), "t.yaml")).toThrow(/add a "tools:" list/);
  });
});

describe("names every JavaScript object has", () => {
  it("a missing var called constructor is an error, not the text of a function", () => {
    expect(() => render("Hi {{constructor}}", {}, "t")).toThrow(/no var called "constructor"/);
    expect(() => parseSuite('prompt: "Hi {{toString}}"\ncases:\n  - expect: [{ contains: Hi }]\n', "a.yaml")).toThrow(/no var called "toString"/);
  });

  it("a JSON answer without the key does not have it", () => {
    expect(runCheck({ type: "json", keys: ["toString"] }, "{}").reason).toBe('JSON is missing "toString"');
  });
});

describe("names YAML reads as something else", () => {
  it("keeps a case or file named 404", () => {
    const s = parseSuite("name: 2026\nprompt: Hi\ncases:\n  - { name: 404, expect: [{ contains: Hi }] }\n", "a.yaml");
    expect([s.name, s.cases[0].name]).toEqual(["2026", "404"]);
    expect(() => parseSuite("prompt: Hi\ncases:\n  - { name: 1, expect: [{ contains: Hi }] }\n  - { name: 1, expect: [{ contains: Hi }] }\n", "a.yaml")).toThrow(/two cases are called "1"/);
  });
});

describe("empty vars", () => {
  it("puts nothing in the prompt for a var without a value, not the word null", () => {
    const s = parseSuite('prompt: "Name: {{name}}."\ncases:\n  - vars:\n      name:\n    expect: [{ contains: Name }]\n', "a.yaml");
    expect(render(s.prompt, s.cases[0].vars, "t")).toBe("Name: .");
  });
});

describe("numbers in vars", () => {
  it("reach the prompt as they are written", () => {
    const s = parseSuite('prompt: "{{a}} {{b}} {{c}} {{d}} {{e}}"\nvars: { a: 1.10 }\ncases:\n  - vars: { b: 007, c: 12345678901234567890, d: 3, e: "2.50" }\n    expect: [{ contains: x }]\n', "a.yaml");
    expect(render(s.prompt, s.cases[0].vars, "t")).toBe("1.10 007 12345678901234567890 3 2.50");
  });

  it("keep their type inside a list or map, which is sent as JSON", () => {
    const s = parseSuite('prompt: "{{order}}"\ncases:\n  - vars: { order: { items: 2, price: 9.50 } }\n    expect: [{ contains: x }]\n', "a.yaml");
    expect(s.cases[0].vars.order).toBe('{"items":2,"price":9.5}');
  });
});

describe("numbers in checks for text", () => {
  it("are looked for as they are written", () => {
    const s = parseSuite("prompt: x\nexpect: [{ contains: 1.10 }]\ncases:\n  - expect: [{ equals: 12.50 }, { contains-any: [007, 5] }, { max-words: 5 }]\n", "a.yaml");
    expect(s.expect).toEqual([{ type: "contains", value: "1.10", ignoreCase: false }]);
    expect(s.cases[0].expect).toEqual([{ type: "equals", value: "12.50" }, { type: "contains-any", values: ["007", "5"] }, { type: "max-words", value: 5 }]);
  });
});

describe("YAML merge keys", () => {
  it("put shared vars into a case, whose own win", () => {
    const s = parseSuite('x-shared: &shared { shop: Acme, tone: calm }\nprompt: "{{shop}} {{tone}} {{q}}"\ncases:\n  - vars: { <<: *shared, tone: warm, q: Hi }\n    expect: [{ contains: Hi }]\n', "a.yaml");
    expect(s.cases[0].vars).toEqual({ shop: "Acme", tone: "warm", q: "Hi" });
  });
});

describe("chat messages YAML reads as something else", () => {
  it("can be a number, kept as it was typed", () => {
    const s = parseSuite('prompt: Hi\ncases:\n  - expect: [{ contains: Hi }]\n    history:\n      - user: 00417\n      - assistant: true\n', "a.yaml");
    expect(s.cases[0].history).toEqual([{ role: "user", content: "00417" }, { role: "assistant", content: "true" }]);
  });
});

describe("placeholders in other languages", () => {
  it("are filled, and an unknown one is an error instead of reaching the model as {{...}}", () => {
    expect(render("{{質問}} {{pregunta_añadida}} {{प्रश्न}}", { 質問: "a", pregunta_añadida: "b", प्रश्न: "c" }, "t")).toBe("a b c");
    expect(() => render("{{質問}}", {}, "t")).toThrow('no var called "質問"');
    const s = parseSuite('prompt: "{{質問}}"\ncases:\n  - vars: { 質問: Hi, 答え: Yes }\n    expect: [{ contains: "{{答え}}" }]\n', "a.yaml");
    expect(s.cases[0].expect).toEqual([{ type: "contains", value: "Yes", ignoreCase: false }]);
  });
});

describe("placeholders with spaces", () => {
  it("are filled when a var has that name, as CSV columns often do", () => {
    const read = () => "Customer question,Must say\nRefund?,30 days\n";
    const s = parseSuite('prompt: "Q: {{Customer question}} {{ user | upper }}"\ncases: { file: q.csv }\nexpect: [{ icontains: "{{Must say}}" }]\n', "a.yaml", { read });
    expect(render(s.prompt, s.cases[0].vars, "t")).toBe("Q: Refund? {{ user | upper }}");
    expect(s.cases[0].expect).toEqual([{ type: "contains", value: "30 days", ignoreCase: true }]);
  });
});

describe("a model that isn't a name", () => {
  it("is an error, instead of quietly running the tests with another model", () => {
    const file = (line: string) => `${line}\nprompt: Hi\ncases:\n  - expect: [{ contains: Hi }]\n`;
    expect(() => parseSuite(file("model: { anthropic: claude-haiku-5-5 }"), "a.yaml")).toThrow('"model" must be a model, written as provider:model');
    expect(() => parseSuite(file("judge-model: [a, b]"), "a.yaml")).toThrow('"judge-model" must be a model');
    expect(parseSuite(file("model:"), "a.yaml").model).toBeUndefined();
  });
});

describe("a prompt given as a list of parts", () => {
  const files: Record<string, string> = { "prompts/base.md": "You help {{shop}} customers.\n", "app/rules.py": 'RULES = f"""\nToday is {date.today()}.\n"""\n' };
  const suite = (system: string, vars = "{ shop: Acme, date_today: May 1 }") =>
    parseSuite(`system: ${system}\nprompt: Hi\ncases: [{ vars: ${vars}, expect: [{ contains: Hi }] }]\n`, "regressly/a.yaml", { read: (path) => files[path] ?? files["app/rules.py"] });
  it("is joined with an empty line, whatever the files end with", () => {
    const s = suite("[{ file: ../prompts/base.md }, { file: ../app/rules.py, name: RULES }, 'Be kind.']");
    expect(render(s.system!, s.cases[0].vars, "t")).toBe("You help Acme customers.\n\nToday is May 1.\n\nBe kind.");
  });
  it("needs the vars of every part, with the code that fills them", () => {
    expect(() => suite("[{ file: ../prompts/base.md }, { file: ../app/rules.py, name: RULES }]", "{}")).toThrow("shop\n  date_today  (the app's code fills it with {date.today()}");
  });
  it("is refused with the part that is wrong", () => {
    expect(() => suite("[]")).toThrow('"system" is an empty list');
    expect(() => suite("[Hi, { path: x.md }]")).toThrow('"system, part 2" must be text');
    expect(() => suite("[Hi, null]")).toThrow('"system", part 2 must be text or { file: ... }');
    expect(() => suite("[[Hi]]")).toThrow('"system", part 1 must be text or { file: ... }');
    expect(() => suite("[{ file: ../prompts/base.md, jinja: true }]")).toThrow('"system", part 1: "jinja" works for a prompt that is one file');
  });
});

describe("a case that sends nothing", () => {
  const suite = (q: string) => parseSuite(`prompt: "{{q}}"\ncases: [{ name: one, vars: { q: ${q} }, expect: [{ max-words: 5 }] }]`, "a.yaml");
  it("is refused before a model is called", () => {
    expect(() => suite("''")).toThrow('case "one": the prompt is empty, and a model needs something to answer. Give "q" a text');
    expect(() => suite("")).toThrow("the prompt is empty");
    expect(suite("Hi").cases).toHaveLength(1);
  });
});

describe("tools as OpenAI's Responses API and Claude write them", () => {
  it("may say their type beside the name", () => {
    const tools = parseSuite(`prompt: Hi
tools:
  - { type: function, name: search, description: Find sources, parameters: { type: object, properties: { q: { type: string } } }, strict: true }
  - { type: custom, name: book, input_schema: { type: object, properties: {} } }
cases: [{ expect: [{ no-tool-call: true }] }]`, "t.yaml").tools;
    expect(tools).toEqual([{ name: "search", description: "Find sources", schema: { type: "object", properties: { q: { type: "string" } } } }, { name: "book", schema: { type: "object", properties: {} } }]);
    // a tool the provider runs itself has no schema a test could send to another model
    expect(() => parseSuite("prompt: Hi\ntools: [{ type: web_search_20260209, name: web_search }]\ncases: [{ expect: [{ contains: a }] }]", "t.yaml")).toThrow(/unknown field "type"/);
  });
});

describe("app-files", () => {
  const files = (value: string) => parseSuite(`prompt: Hi\napp-files: ${value}\ncases: [{ expect: [{ contains: a }] }]`, "regressly/a.yaml").appFiles;
  it("are paths from the test file, inside the project", () => {
    expect(files("../app/")).toEqual(["app"]);
    expect(files("[../app/x.py, .., check.mjs]")).toEqual(["app/x.py", ".", "regressly/check.mjs"]);
    expect(files("")).toBeUndefined();
    expect(() => files("../../other")).toThrow(/outside the project folder/);
    expect(() => files("{ file: a }")).toThrow(/"app-files" must be a file or folder/);
  });
});

it("takes a Claude tool with its prompt caching setting", () => {
  const tools = (more: string) => parseSuite(`model: f:a\nprompt: hi\ntools: [{ name: g, ${more} input_schema: { type: object, properties: {} } }]\ncases: [{ name: a, expect: [{ contains: a }] }]`, "t.yaml").tools;
  expect(tools("cache_control: { type: ephemeral },")).toEqual(tools(""));
  // examples are part of what the model reads, so leaving them out silently would test another tool
  expect(() => tools("input_examples: [{}],")).toThrow(/unknown field "input_examples"/);
});

it("reads a file once, however often and however it is named", async () => {
  const files = await findSuiteFiles(["examples", "./examples", "test/../examples"]);
  expect(files.length).toBeGreaterThan(0);
  expect(await findSuiteFiles([...files, ...files.map((f) => `./${f}`)])).toEqual(files);
});

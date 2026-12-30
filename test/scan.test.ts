import { describe, expect, it } from "vitest";
import { extractPrompt } from "../src/code.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { answerUses, formatScan, jinjaSettings, looksLikePrompt, promptRef, scan, scanSource, toolUses } from "../src/scan.js";

const python = `
import logging

LOG_FORMAT = "%(asctime)s %(levelname)s %(message)s"
API_URL = "https://api.example.com/v1/search?q={query}"
ERROR = "Could not reach the search service, try again later"

SYSTEM_PROMPT = "You are a helpful assistant for a bakery. Answer in two sentences or less."


def summarize_prompt(text, words):
    """Build the summary prompt."""
    return f"""Summarize the following article in {words} words.
Keep every number and quote exactly as written.

Article:
{text}
"""


def dated_prompt(question):
    return f"Today is {date.today()}. Answer the user's question step by step: {question}"


def greeting(name):
    return f"Hello {name}"
`;

describe("scan", () => {
  it("finds prompts in code and skips other strings", () => {
    const found = scanSource(python, "app/prompts.py");
    const names = found.map((p) => p.name);
    expect(names).toEqual(["SYSTEM_PROMPT", "summarize_prompt", "dated_prompt"]);
    expect(found[1]).toMatchObject({ line: 13, vars: ["words", "text"] });
    expect(found[1].preview).toMatch(/^Summarize the following article in \{words\} words\./);
    expect(found[2]).toMatchObject({ vars: ["date_today", "question"], filled: { date_today: "{date.today()}" } });
    expect(found[2].unreadable).toBeUndefined();
  });

  it("finds prompts in TypeScript", () => {
    const ts = `export const triage = (ticket: string) => \`Classify this support ticket as bug, question or request. Reply with JSON only.\\n\${ticket}\`;
const url = "https://example.com";`;
    expect(scanSource(ts, "src/ai.ts")).toMatchObject([{ name: "triage", line: 1, vars: ["ticket"] }]);
  });

  it("shows the parts a prompt is built from, and functions with several returns", () => {
    const ts = `const RULES = "Never share secrets. Answer the user's question in one short paragraph.";
export function systemPrompt(tools: boolean) {
  if (!tools) return \`\${RULES}\`;
  return \`\${RULES}\\nYou can call tools when the user asks for files.\`;
}`;
    const out = formatScan(scanSource(ts, "src/ai.ts"));
    expect(out).toContain("src/ai.ts:3  systemPrompt  (built from: RULES; returns a prompt in 2 places; this is the first, add return: 2 (and so on) to test another)");
  });

  it("tells prompts from other text", () => {
    expect(looksLikePrompt("Could not reach the search service, try again later", "ERROR", [])).toBe(false);
    expect(looksLikePrompt("You are a support agent. Answer the question in JSON.", "x", [])).toBe(true);
    expect(looksLikePrompt("Hello {{name}}", "greeting_prompt", ["name"])).toBe(false);
  });

  it("prints the line that points a test at each prompt", () => {
    const out = formatScan(scanSource(python, "app/prompts.py"));
    expect(out).toContain("Found 3 prompts regressly can read from the code:");
    expect(out).toContain("dated_prompt  (vars: date_today = {date.today()}, question)");
    expect(out).toContain("app/prompts.py:13  summarize_prompt  (vars: words, text)");
    expect(out).toContain("prompt: { file: ../app/prompts.py, name: summarize_prompt }");
    expect(out).not.toContain("built with code");
    expect(formatScan(scanSource(python, "app/prompts.py"), "tests/llm")).toContain("file: ../../app/prompts.py");
    expect(formatScan([])).toMatch(/^No prompts found/);
  });
});

describe("scan: tool lists", () => {
  const source = `
SYSTEM_PROMPT = "You are a support agent for Acme. Answer the user's question about their order in two sentences."

TOOLS = [
    {"name": "get_order", "description": "Look up an order", "input_schema": {"type": "object", "properties": {}}},
    {"type": "function", "function": {"name": "refund", "parameters": {"type": "object", "properties": {}}}},
]
PRODUCTS = [{"name": "cake", "price": 3}]
agent_tools = [make_tool("x")]
`;

  it("finds tool lists written out in code, skips other data, and names tool lists built with code", () => {
    const found = scanSource(source, "app/agent.py");
    expect(found.map((f) => f.name)).toEqual(["SYSTEM_PROMPT", "TOOLS", "agent_tools"]);
    expect(found[1]).toMatchObject({ line: 4, tools: ["get_order", "refund"] });
    expect(found[2]).toMatchObject({ line: 9, tools: [], unreadable: 'built with code ("make_tool" is a name, not a value)' });
    const text = formatScan(found);
    expect(text).toContain("Found 1 tool list the app gives the model:");
    expect(text).toContain("app/agent.py:4  TOOLS  (2 tools: get_order, refund)");
    expect(text).toContain("tools: { file: ../app/agent.py, name: TOOLS }");
    expect(text).toContain("1 tool list is built with code regressly can't read");
    // the prompt section only counts prompts
    expect(text).toContain("Found 1 prompt regressly can read");
  });

  it("lists tool() tools made with zod, and names the ones it can't read", () => {
    const source = [
      'import { tool } from "ai";',
      'import { kinds } from "./kinds";',
      "export const getWeather = tool({",
      '  description: "Weather",',
      "  inputSchema: z.object({ city: z.string() }),",
      "});",
      "export const createDocument = ({ session }: Props) =>",
      "  tool({ inputSchema: z.object({ kind: z.enum(kinds) }) });",
    ].join("\n");
    const found = scanSource(source, "lib/tools.ts");
    expect(found.map((f) => [f.name, f.line, f.tools])).toEqual([
      ["getWeather", 3, ["getWeather"]],
      ["createDocument", 7, []],
    ]);
    expect(found[1].unreadable).toBe('built with code ("kinds" is imported from another file)');
    const text = formatScan(found);
    expect(text).toContain("tools: { file: ../lib/tools.ts, name: getWeather }");
    expect(text).toContain("1 tool list is built with code regressly can't read");
  });

  it("lists Python tools made with StructuredTool.from_function() and Tool() that the app binds", () => {
    const source = [
      "from langchain_core.tools import StructuredTool, Tool",
      "",
      "def lookup_stock(sku: str) -> str:",
      '    """Look up stock."""',
      "",
      "def calc(expression: str) -> str:",
      '    return ""',
      "",
      "stock_tool = StructuredTool.from_function(func=lookup_stock)",
      'calc_tool = Tool(name="calculator", func=calc, description="Do math")',
      "llm = model.bind_tools([stock_tool, calc_tool])",
    ].join("\n");
    expect(scanSource(source, "app/agent.py").map((f) => [f.name, f.line, f.tools])).toEqual([
      ["stock_tool", 9, ["lookup_stock"]],
      ["calc_tool", 10, ["calculator"]],
    ]);
  });

  it("lists LangChain JS tools made with new DynamicStructuredTool() and new DynamicTool()", () => {
    const source = [
      'import { DynamicStructuredTool, DynamicTool } from "@langchain/core/tools";',
      "export const search = new DynamicStructuredTool({",
      '  name: "search",',
      '  description: "Search the docs",',
      "  schema: z.object({ query: z.string() }),",
      "  func: async ({ query }) => lookup(query),",
      "});",
      'const calculator = new DynamicTool({ name: "calculator", description: "Do math", func: async (input) => run(input) });',
    ].join("\n");
    const found = scanSource(source, "src/tools.ts");
    expect(found.map((f) => [f.name, f.line, f.tools])).toEqual([
      ["search", 2, ["search"]],
      ["calculator", 8, ["calculator"]],
    ]);
  });

  it("lists LangChain JS tool classes, names the reason when one can't be read, and leaves other classes out", () => {
    const source = [
      'import { StructuredTool, Tool } from "@langchain/core/tools";',
      'import { SharedTool } from "./shared";',
      "export class LookupTool extends StructuredTool {",
      '  name = "lookup";',
      '  description = "Look up a product by SKU";',
      "  schema = z.object({ sku: z.string() });",
      "  async _call({ sku }) { return sku; }",
      "}",
      "class ClockTool extends Tool {",
      '  name = "clock";',
      "  description = `The time is ${new Date()}`;",
      "  async _call() { return ''; }",
      "}",
      "class AppError extends Error {}",
      "class Child extends SharedTool {}",
    ].join("\n");
    const found = scanSource(source, "src/tools.ts");
    expect(found.map((f) => [f.name, f.line, f.tools, f.unreadable])).toEqual([
      ["LookupTool", 3, ["lookup"], undefined],
      ["ClockTool", 9, [], "built with code (a template that fills in code)"],
    ]);
  });

  it("doesn't list a tool's description as a prompt of its own (found on vercel/ai-chatbot)", () => {
    const description = "Make a targeted edit to an existing artifact by finding and replacing an exact string. You must use the exact text from the document, and the old string must match exactly, including spaces, so include three to five surrounding lines for uniqueness.";
    const source = `export const editDocument = tool({\n  description:\n    "${description}",\n  inputSchema: z.object({ id: z.string() }),\n});\n`;
    const found = scanSource(source, "lib/tools/edit.ts");
    expect(found.map((f) => [f.name, f.tools])).toEqual([["editDocument", ["editDocument"]]]);
  });

  it("reports tool lists even when a file has no prompts", () => {
    const text = formatScan(scanSource('export const tools = [{ name: "search", parameters: { type: "object" } }];', "lib/tools.ts"));
    expect(text).toMatch(/^No prompts found in Python or JS\/TS code\.\n\nFound 1 tool list/);
  });
  it("lists Python @tool functions and Pydantic models given to the model as tools, not other models or plain functions", () => {
    const source = [
      "from pydantic import BaseModel, Field",
      "from .db import Region",
      "",
      "class Answer(BaseModel):",
      "    text: str",
      "",
      "class GetWeather(BaseModel):",
      '    """Get the weather."""',
      "    city: str",
      "",
      "class Route(BaseModel):",
      "    region: Region",
      "",
      "@tool",
      "def search(query: str) -> str:",
      '    """Search the docs for a question the user asked about billing."""',
      "",
      "def helper(x: int) -> int:",
      "    return x",
      "",
      "llm = model.bind_tools([GetWeather, Route])",
    ].join("\n");
    const found = scanSource(source, "app/agent.py");
    expect(found.map((f) => [f.name, f.line, f.tools])).toEqual([
      ["GetWeather", 7, ["GetWeather"]],
      ["Route", 11, []],
      ["search", 15, ["search"]],
    ]);
    expect(found[1].unreadable).toBe(`built with code ("Region" is imported from .db, which regressly didn't find in this project)`);
    expect(formatScan(found)).toContain("tools: { file: ../app/agent.py, name: search }");
  });
  it("lists a model given to the model as a tool in another file (state.py and graph.py, as in open_deep_research)", () => {
    const state = 'class ConductResearch(BaseModel):\n    """Research a topic."""\n    topic: str\n';
    const graph = "def supervisor(state):\n    tools = [ConductResearch, think_tool]\n    return model.bind_tools(tools)\n";
    expect(scanSource(state, "app/state.py")).toEqual([]);
    expect(scanSource(state, "app/state.py", toolUses(graph)).map((f) => f.tools)).toEqual([["ConductResearch"]]);
  });
  it("lists a model sent with pydantic_function_tool() inside the request with strict: true (as in openai-python's examples)", () => {
    const source = 'class Query(BaseModel):\n    table: str\n\n\ncompletion = client.chat.completions.parse(\n    tools=[\n        openai.pydantic_function_tool(Query),\n    ],\n)\n';
    const found = scanSource(source, "examples/parsing_tools.py", toolUses(source));
    expect(found.map((f) => [f.name, f.strict])).toEqual([["Query", true]]);
    expect(formatScan(found)).toContain("tools: { file: ../examples/parsing_tools.py, name: Query, strict: true }");
  });
  it("points at the list, not the model alone, when the list sends the model with pydantic_function_tool()", () => {
    const source = 'class Lookup(BaseModel):\n    """Look up an order."""\n    order_id: str\n\n\nTOOLS = [openai.pydantic_function_tool(Lookup)]\n';
    expect(scanSource(source, "app/agent.py", toolUses(source)).map((f) => [f.name, f.tools])).toEqual([["TOOLS", ["Lookup"]]]);
  });
  it("lists LangChain tool classes (class X(BaseTool)) even where no list uses them, and names an unreadable one", () => {
    const source = [
      "class ResumeInput(BaseModel):",
      "    path: str",
      "",
      "class ResumeExtractorTool(BaseTool):",
      '    name: str = "resume_extractor"',
      '    description: str = "Pull the text out of a resume"',
      "    args_schema: Type[BaseModel] = ResumeInput",
      "",
      "class WebSearch(BaseTool):",
      '    name: str = "web_search"',
      "    description: str = load_description()",
      "",
      "    def _run(self, query: str) -> str:",
      "        return ''",
      "",
      "class Helper:",
      "    pass",
    ].join("\n");
    const found = scanSource(source, "app/tools.py");
    expect(found.map((f) => [f.name, f.line, f.tools])).toEqual([
      ["ResumeExtractorTool", 4, ["resume_extractor"]],
      ["WebSearch", 9, []],
    ]);
    expect(found[1].unreadable).toBe("built with code (a description that is code)");
    expect(formatScan(found)).toContain("tools: { file: ../app/tools.py, name: ResumeExtractorTool }");
  });
});

describe("scan: names a file only imports", () => {
  it("lists a tool where it is defined, not in a file that imports it (import type or import)", async () => {
    const dir = await mkdtemp(join(process.cwd(), ".scan-test-"));
    try {
      await mkdir(join(dir, "ai"));
      await writeFile(join(dir, "ai", "weather.ts"), 'import { tool } from "ai";\nimport { z } from "zod";\nexport const getWeather = tool({ description: "Get the weather", inputSchema: z.object({ city: z.string() }) });\n');
      await writeFile(join(dir, "types.ts"), 'import type { getWeather } from "./ai/weather";\nimport { getWeather as w } from "./ai/weather";\ntype W = typeof getWeather;\nexport type ChatTools = {\n  getWeather: W;\n};\nexport const tools = { getWeather: w };\n');
      const found = await scan([relative(process.cwd(), dir)]);
      expect(found.filter((f) => f.tools).map((f) => [f.file.split(sep).slice(-2).join("/"), f.name, f.tools])).toEqual([
        ["ai/weather.ts", "getWeather", ["getWeather"]],
        [`${basename(dir)}/types.ts`, "tools", ["getWeather"]],
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("scan finds the schemas an app asks its answers in", () => {
  it("knows how each SDK is given one", () => {
    const py = "client.chat.completions.parse(response_format=Ticket)\nclient.messages.parse(output_format=Plan)\nAgent(name='x', output_type=Report)\nclient.responses.parse(text_format=Event)\nf(response_format={'type': 'text'}, output_type=list[Row])\nAgent(output_type=AgentOutputSchema(Loose))";
    expect([...answerUses(py, "a.py")].sort()).toEqual(["Event", "Plan", "Report", "Ticket"]);
    const ts = `zodResponseFormat(Ticket, "ticket"); zodOutputFormat(Plan);
      await generateObject({ model, prompt: \`a \${b}\`, schema: recipe });
      generateText({ output: Output.object({ schema: Trip }) });
      generateObject({ model, schema: z.object({ a: z.string() }) });
      const row = { schema: other };`;
    expect([...answerUses(ts, "a.ts")].sort()).toEqual(["Plan", "Ticket", "Trip", "recipe"]);
  });

  it("lists each where it is defined, with the line to paste, and says why one can't be read", () => {
    const uses = new Set(["Ticket", "Old", "Gone"]);
    const source = 'from pydantic import BaseModel\n\n\nclass Ticket(BaseModel):\n    n: int\n\n\n@dataclass\nclass Old:\n    n: int\n';
    const found = scanSource(source, "app/models.py", undefined, uses);
    expect(found.map((f) => [f.name, f.line, f.unreadable])).toEqual([["Ticket", 4, undefined], ["Old", 9, "a dataclass, which SDKs ask for in different ways"]]);
    const text = formatScan(found);
    expect(text).toContain("app/models.py:4  Ticket\n    output-schema: { file: ../app/models.py, name: Ticket }");
    expect(text).toContain("1 answer schema regressly can't read");
    // a model no call asks for (a database row, say) is not listed
    expect(scanSource(source, "app/models.py")).toEqual([]);
  });

  it("leaves out pages, drawings, React components and ids that only look like prompts or tools", () => {
    const rules = "you must answer the user with the following instructions and context in JSON ".repeat(4);
    const names = (source: string, path: string) => scanSource(source, path).map((p) => p.name);
    for (const start of ["<svg width='1'>", "\n<style>\n", "<!DOCTYPE html>", "<html>", '<?xml version="1.0"?>']) expect(names(`SYSTEM_PROMPT = """${start} ${rules}"""\n`, "a.py"), start).toEqual([]);
    expect(names(`SYSTEM_PROMPT = """<document>{doc}</document> ${rules}"""\n`, "a.py")).toEqual(["SYSTEM_PROMPT"]);
    const tools = "export const Tools = ({ open }) => {\n  return <div>{open}</div>;\n};\nexport const tools = makeTools();\n";
    expect(names(tools, "bar.tsx")).toEqual(["tools"]);
    expect(names('const prompt = document.getElementById("prompt").value;\nconst message = page.locator("[data-role=x]").first();\nconst systemPrompt = "\\n\\n".concat(parts);\n', "page.ts")).toEqual(["systemPrompt"]);
    const table = 'export const messageId = uuid("messageId").notNull();\nexport const message = text("message").notNull();\n';
    expect(names(table, "schema.ts")).toEqual([]);
    expect(names('const messageId = "a b".concat(c);\nconst message = "a b".concat(c);\n', "schema.ts")).toEqual(["message"]);
  });
});

describe("scan tells prompts of the same name apart", () => {
  const long = "You are an assistant. Answer the question in JSON, step by step, with the context.";
  it("Python: two classes with the same method, and a function outside them", () => {
    const source = `class Base:\n    def ask(self, q):\n        return f"${long} {q}"\n\n    def only(self):\n        return "Only one. ${long}"\n\nclass Short(Base):\n    def ask(self, q):\n        return f"Be short. ${long} {q}"\n\ndef ask_all():\n    ask = f"${long} local"\n    return ask\n`;
    const found = scanSource(source, "p.py");
    expect(found.map((f) => [f.name, f.line])).toEqual([["Base.ask", 3], ["only", 6], ["Short.ask", 10], ["ask_all", 13]]);
    expect(formatScan(found)).toContain("prompt: { file: ../p.py, name: Short.ask }");
  });

  it("JS/TS: the same prompt in two languages", () => {
    const source = `const EN = {\n  ask: \`${long}\`,\n};\nconst DE = {\n  ask: \`Deutsch. ${long}\`,\n};\n`;
    expect(scanSource(source, "p.ts").map((f) => f.name)).toEqual(["EN.ask", "DE.ask"]);
    expect(scanSource(`const ask = \`${long}\`;\n${source}`, "p.ts").map((f) => f.name)).toEqual(["ask", "EN.ask", "DE.ask"]);
  });

  it("gives each its own line when it can't be read, and goes by the method's name, not the class's", () => {
    const source = "class PromptA:\n    def prompt(self):\n        return 'a'.join(x)\n    def docs(self):\n        return 'a'.join(x)\n\nclass PromptB:\n    def prompt(self):\n        return 'b'.join(x)\n    def docs(self):\n        return 'b'.join(x)\n";
    expect(scanSource(source, "p.py").map((f) => [f.name, f.line])).toEqual([["PromptA.prompt", 2], ["PromptB.prompt", 8]]);
  });
});

describe("scan and the app's own tests", () => {
  it("skips test files in a folder, and reads one given by name", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-scan-tests-"));
    try {
      const text = 'PROMPT = "You are an assistant. Answer the question in JSON, step by step."\n';
      for (const name of ["app.py", "test_app.py", "app_test.py", "conftest.py", "contest.py"]) await writeFile(join(dir, name), text);
      for (const name of ["a.ts", "a.test.ts", "a.spec.tsx", "latest.js"]) await writeFile(join(dir, name), "export const " + text);
      await mkdir(join(dir, "__tests__"));
      await writeFile(join(dir, "__tests__", "b.ts"), "export const " + text);
      await writeFile(join(dir, "eslint.config.js"), "export const " + text);
      const files = async (path: string) => (await scan([path])).map((f) => f.file.split("/").at(-1));
      expect(await files(dir)).toEqual(["a.ts", "app.py", "contest.py", "latest.js"]);
      expect(await files(join(dir, "test_app.py"))).toEqual(["test_app.py"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("scan and names of tools in quotes", () => {
  it("doesn't take a class for a tool because a list has its name as a string", () => {
    const source = `from pydantic import BaseModel, Field
class RunCode(BaseModel):
    name: str = "RunCode"
    context: Context = Field(default_factory=lambda: make())
class Search(BaseModel):
    query: str
class Leader:
    tools: list[str] = ["Plan", "RunCode"]
    others = llm.bind_tools([Search, 'RunCode'])
`;
    expect([...toolUses(source)].filter((n) => !["list", "str"].includes(n))).toEqual(["Search"]);
    expect(scanSource(source, "roles.py").map((f) => f.name)).toEqual(["Search"]);
  });
});

describe("scan and constants made of models", () => {
  it("lists them only when they are given to a model as tools", () => {
    const source = `from pydantic import BaseModel
class Local(BaseModel):
    path: str
class Remote(BaseModel):
    url: str
RepoConfig = Local | Remote
KINDS = {"a": Local}
STEPS = [Local, Remote]
SEARCH_TOOLS = [Local, Remote]
llm.bind_tools(STEPS)
RAW = [{"name": "Find", "description": "Finds.", "input_schema": {"type": "object", "properties": {}}}]
`;
    expect(scanSource(source, "app.py").map((f) => f.name)).toEqual(["Local", "Remote", "STEPS", "SEARCH_TOOLS", "RAW"]);
  });
});

describe("scan and folders of tests", () => {
  it("skips stand-ins there, but not the prompts of an evaluation, nor a helper outside", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-scan-folders-"));
    try {
      const text = 'PROMPT = "You are an assistant. Answer the question in JSON, step by step."\n';
      for (const folder of ["tests/fixtures", "tests/evals", "app"]) await mkdir(join(dir, folder), { recursive: true });
      for (const name of ["tests/fixtures/a.py", "tests/mock_llm.py", "tests/_helpers.py", "tests/evals/fake_llm.py", "tests/evals/prompts.py", "tests/judge.py", "app/helpers.py"]) await writeFile(join(dir, name), text);
      await writeFile(join(dir, "app", "chat.vitest.ts"), "export const " + text);
      const found = (await scan([dir])).map((f) => f.file.split(/regressly-scan-folders-\w+\//).at(-1));
      expect(found).toEqual(["app/helpers.py", "tests/evals/prompts.py", "tests/judge.py"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("scan keeps its list short and to the point", () => {
  it("leaves out more kinds of code kept in a string, found in seven real apps", () => {
    const more = " the user must answer the question in the context of the following task and instructions, in JSON, step by step, with the text of the document";
    const code = [
      'import { defineFn } from "@browserbasehq/sdk-functions";\n', 'import Parser from "web-tree-sitter";', "import json, os, sys\n", "const selector = {{selector}};", "export const a =",
      'declare global {\n  import Parser', "async () => {", "query($owner: String!) {", "MATCH (n:`{{label}}`)", "CAST((CASE WHEN", "command -v python3 >/dev/null ||", '{ if mkdir -p {{dir}} && test -w {{dir}}; then',
      'if ( cd {{dir}} && test -e .git ); then', '<article class="summary">',
    ];
    for (const start of code) expect(looksLikePrompt(start + more, "template", []), start).toBe(false);
    const prose = ["Import the data from the file, then", "Let the user finish, then answer", "Declare your answer first,", "Query the database (once), then", "Match (exactly) the tone,", "If the user asks,", "If (and only if) you know,", "Case when the user is angry:", "<task>", "<p>Rules</p>"];
    for (const start of prose) expect(looksLikePrompt(start + more, "template", []), start).toBe(true);
  });
  it("leaves out commands and scripts by their name, but not a prompt that writes one", () => {
    const text = "curl --fail --location --silent {{url}} -o archive.zip && unzip archive.zip; must exit 0 or respond with an error, then extract json from the following context";
    for (const name of ["install_command", "PATH_SCRIPT", "rcloneInstallCommand", "buildClientScript", "cmd", "where_sql", "tooltipHtml"]) expect(looksLikePrompt(text, name, ["url"]), name).toBe(false);
    for (const name of ["setup", "command_prompt", "commandInstructions", "transcript"]) expect(looksLikePrompt(text, name, ["url"]), name).toBe(true);
    expect(looksLikePrompt("You are a writer for short films. Answer with a script about {{topic}} in the following context, step by step.", "write_script", ["topic"])).toBe(true);
  });
  it("leaves out programs and database queries kept in a string", () => {
    const more = " the user must answer the question in the context of the following task and instructions, in JSON, step by step, with the text of the document";
    // error messages of Continue and LightRAG, and the usage of Stagehand's scripts
    for (const start of ["Failed to parse colocated rule file {{path}}:", "Error converting invokable rule {{name}}:", "Couldn't read", "Cannot open", "Warning: token-limit truncation hit", "Usage: report.ts <exp> [options]"]) {
      expect(looksLikePrompt(start + more, "message", ["path"]), start).toBe(false);
      expect(looksLikePrompt(start + more, "repairPrompt", ["path"]), start).toBe(true);
    }
    for (const code of ["import pandas as pd\nimport numpy", "from x import y\n", "() => { const refs = {};", "(() => {", "async function run() {", "SELECT a FROM b WHERE", "WITH x AS (SELECT 1)", "CREATE TABLE t ON"]) expect(looksLikePrompt(code + more, "prompt", []), code).toBe(false);
    for (const text of ["From the text below, answer", "Import rules: always answer", "Select the best answer from the list", "Update the document, set the tone", "With care, answer", "Function calling is on: answer"]) expect(looksLikePrompt(text + more, "prompt", []), text).toBe(true);
  });

  it("shows a placeholder's code on one line, shortened", () => {
    const found = scanSource("const SYSTEM = `You are an assistant. Answer the question in JSON, step by step.\n${docs\n  .filter((d) => d.ok && d.text.length > 100)\n  .map((d) => `<doc>${d.text}</doc>`)\n  .join('\\n')}`;\n", "a.ts");
    expect(formatScan(found)).toContain("(vars: docs = ${docs .filter((d) => d.ok && d.text.length > 100) .map((d) => `<d ...)");
  });

  it("doesn't take a prompt about tools, or a function that saves them, for a tool list", () => {
    const prompt = 'pick_tools = PromptTemplate.from_template("""You are an assistant. Answer the question in JSON, step by step.""")\n';
    expect(scanSource(prompt, "a.py").map((f) => [f.name, f.tools])).toEqual([["pick_tools", undefined]]);
    const save = "export const createTools = async (rows: Row[]) => {\n  return db.insert(rows);\n};\nexport const listTools = (rows: Row[]) => {\n  return rows;\n};\n";
    expect(scanSource(save, "a.ts")).toEqual([]);
    expect(scanSource(`${save}const one = tool({ inputSchema: x });\n`, "a.ts").map((f) => f.name)).toContain("listTools");
  });

  it("doesn't list a yes/no or a handler as a prompt that can't be read", () => {
    const code = `const isBracketedMessage = "[" + title.startsWith("[") + "]";
const handlePrompt = "a " + send(x);
const systemPrompt = "You are " + role() + pick(x) + (on ? "a" : more());
const issuePrompt = "Fix " + (await load());
`;
    const names = scanSource(code, "a.ts").map((f) => f.name);
    expect(names).not.toContain("isBracketedMessage");
    expect(names).not.toContain("handlePrompt");
    expect(names).toContain("issuePrompt");
  });
});

describe("the settings of the app's Jinja", () => {
  const env = (args: string) => `from jinja2 import Environment, FileSystemLoader\nenv = Environment(\n    loader=FileSystemLoader(str(ROOT)),\n    ${args}\n)\n`;
  it("are read from the code when every Environment has the same", () => {
    expect(jinjaSettings([env("trim_blocks=True,\n    lstrip_blocks=True,"), "x = 1"])).toEqual({ trim: true, lstrip: true });
    expect(jinjaSettings([env("trim_blocks=True")])).toEqual({ trim: true, lstrip: false });
    expect(jinjaSettings([env("autoescape=False"), env("trim_blocks=False")])).toBe(true);
    expect(jinjaSettings([env("trim_blocks=True"), env("autoescape=False")])).toBe(true);
    expect(jinjaSettings(["class Environment(Base):\n    pass  # trim_blocks=True\n"])).toBe(true);
    expect(promptRef({ file: "p/a.j2", line: 1, name: "", vars: [], preview: "", jinja: { trim: true, lstrip: true } }, "..")).toBe("{ file: ../p/a.j2, jinja: { trim-blocks: true, lstrip-blocks: true } }");
  });
});

describe("names that only have prompt in them", () => {
  it("are left out of what scan can't read", () => {
    const source = `_PROMPT_ROOT = files("app").joinpath("prompts")\nprompt_tokens = "a b".join(parts)\nmessage = "Bearer x y".encode()\nsystem_prompt = "\\n\\n".join(parts)\n`;
    expect(scanSource(source, "p.py").map((p) => p.name)).toEqual(["system_prompt"]);
  });
});

describe("a Python text that holds what looks like code", () => {
  const source = `def save(db, note):
    # it's kept once
    db.execute(
        """INSERT INTO runs (id, prompt) VALUES (?, ?)
           ON CONFLICT(id) DO UPDATE SET
             prompt = excluded.prompt""",
        (note.id, note.agent, note.context, note.instructions, "json", "answer the user"),
    )


prompt = """You are a clerk. Answer the question in one line.
example = "not this"
"""
`;
  it("defines nothing: the real one is found", () => {
    expect(scanSource(source, "app/db.py").map((p) => [p.name, p.line, p.preview.slice(0, 16)])).toEqual([["prompt", 11, "You are a clerk."]]);
    expect(extractPrompt(source, "prompt", "app/db.py").template).toMatch(/^You are a clerk\./);
    expect(() => extractPrompt(source, "example", "app/db.py")).toThrow(/no function, variable or field called "example"/);
  });
});

describe("tool lists in files of their own", () => {
  it("are listed with the line a test needs", async () => {
    const dir = await mkdtemp(join(process.cwd(), "test/tmp-tools-"));
    try {
      const tool = { type: "function", name: "search", parameters: { type: "object", properties: {} } };
      const files: Record<string, unknown> = {
        "app/tools.json": [tool],
        "app/request.json": { model: "x", tools: [{ name: "book", input_schema: { type: "object" } }] },
        // a test file, one tool alone, which tools: { file } can't read, and an API's description
        "checks/a.yaml": { prompt: "Hi", tools: [tool], cases: [] },
        "app/one.json": tool,
        "app/api.json": { paths: { "/a": { get: { parameters: [{ name: "q", in: "query" }] } } } },
      };
      for (const [file, data] of Object.entries(files)) {
        await mkdir(join(dir, file, ".."), { recursive: true });
        await writeFile(join(dir, file), JSON.stringify(data));
      }
      const found = await scan([dir]);
      expect(found.map((f) => [f.file.split("/").slice(2).join("/"), f.name, f.tools])).toEqual([["app/request.json", "", ["book"]], ["app/tools.json", "", ["search"]]]);
      const text = formatScan(found);
      expect(text).toContain(`${basename(dir)}/app/tools.json  (1 tool: search)\n    tools: { file: ../${found[1].file} }`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("texts an app shows to people", () => {
  const is = (name: string, text: string) => looksLikePrompt(text, name, []);

  it("are not listed", () => {
    // from khoj, azure-search-openai-demo and gpt-researcher
    expect(is("ERROR_MESSAGE", "The app encountered an error processing your request. If you are an administrator of the app, view the full error in the logs of the task, with the question and its context.")).toBe(false);
    expect(is("excalidrawMessage", "Hey, I'm not ready to show you diagrams yet here. But you can view it in the web app at the following address, with your question and the answer.")).toBe(false);
    expect(is("getBackendStatusMessage", "🌈 Welcome to Khoj! Get your API key from the settings page and set it in the Khoj plugin settings to respond to the user.")).toBe(false);
    expect(is("prompt_feedback", "I'd prefer to not respond to that due to safety issues with your question. Do not try again with the same question or task.")).toBe(false);
    expect(is("ai_message", "I apologize, but I couldn't generate a proper response. Please try asking your question again, with more context for the task.")).toBe(false);
    expect(is("common_message_prefix", "You've unfortunately exceeded your usage limit for today. The assistant can answer the next question tomorrow, with the same context.")).toBe(false);
  });

  it("still lists a prompt that starts the same way, or talks about errors", () => {
    expect(is("GREETING_PROMPT", "Hello, you will answer the question of the user below. Do not use the context when it is empty, and reply in JSON.")).toBe(true);
    expect(is("message", "Hi, you are a tutor. Your task is to answer the question of the student with the context below, step by step.")).toBe(true);
    expect(is("error_message", "Explain the following error to the user in plain words, and answer with one task they can do next.")).toBe(true);
    expect(is("content", "You have the following context. Answer the question of the user with it, and do not make things up when it is not there.")).toBe(true);
  });
});

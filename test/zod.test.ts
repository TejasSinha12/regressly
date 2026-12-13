import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { extractData } from "../src/literal.js";
import { parseSuite } from "../src/suite.js";

// shaped like the AI SDK tools in vercel/ai-chatbot: execute comes first and is full of code
const aiSdk = `
import { tool, jsonSchema } from "ai";
import { z } from "zod";
import { kinds } from "./kinds";

const units = ["celsius", "fahrenheit"] as const;

export const getWeather = tool({
  description:
    "Get the current weather at a location.",
  execute: async (input) => {
    let latitude: number;
    if (input.city) {
      ({ latitude } = await geocode(\`\${input.city}?q={x}\`));
    }
    const ratio = latitude / 2; // not a regex
    return { error: "Couldn't find it }" };
  },
  needsApproval: true,
  inputSchema: z.object({
    city: z
      .string()
      .describe("City name (e.g., 'San Francisco')")
      .optional(),
    days: z.number().int().min(1).max(14).default(3),
    unit: z.enum(units),
    tags: z.array(z.string().regex(/^[a-z]+$/)).max(5),
    note: z.string().nullable(),
    exact: z.literal("yes").or(z.boolean()),
  }),
});

export const createDocument = ({ session }: { session: Session }) =>
  tool({
    description: "Create a document.",
    async execute({ title }) {
      return { title, by: session.user };
    },
    inputSchema: z.object({ title: z.string().trim().min(1) }).describe("New document"),
  });

const search = tool({ description: "Search the web", parameters: jsonSchema({ type: "object", properties: { q: { type: "string" } } }) });

export const tools = { getWeather, search, lookup: tool({ inputSchema: z.object({ id: z.string().uuid() }) }) };

export const broken = tool({ inputSchema: z.object({ kind: z.enum(kinds) }) });
export const odd = tool({ inputSchema: z.object({ when: z.string().cuid2() }) });
`;

// OpenAI Agents SDK and LangChain JS
const agents = `
export const refund = tool({
  name: "refund_order",
  description: "Refund an order",
  parameters: z.object({ order: z.string(), amount: z.number().positive() }),
  execute: async ({ order }) => \`Refunded \${order}\`,
});

export const multiply = tool(
  async ({ a, b }) => {
    return a * b;
  },
  { name: "multiply", description: "Multiply two numbers", schema: z.object({ a: z.number(), b: z.number() }) },
);
`;

/** The data as JSON, without the marker a tool() carries. */
const json = (value: unknown) => JSON.parse(JSON.stringify(value));

describe("reading tool() and zod schemas from code", () => {
  it("reads an AI SDK tool: description and zod schema as JSON Schema, skipping execute", () => {
    const { value, line } = extractData(aiSdk, "getWeather", "lib/tools.ts");
    expect(line).toBe(8);
    expect(json(value)).toEqual({
      description: "Get the current weather at a location.",
      input_schema: {
        type: "object",
        properties: {
          city: { type: "string", description: "City name (e.g., 'San Francisco')" },
          days: { type: "integer", minimum: 1, maximum: 14, default: 3 },
          unit: { type: "string", enum: ["celsius", "fahrenheit"] },
          tags: { type: "array", items: { type: "string", pattern: "^[a-z]+$" }, maxItems: 5 },
          note: { type: ["string", "null"] },
          exact: { anyOf: [{ const: "yes" }, { type: "boolean" }] },
        },
        required: ["unit", "tags", "note", "exact"],
      },
    });
  });

  it("reads a function that returns tool() directly, and jsonSchema()", () => {
    expect(json(extractData(aiSdk, "createDocument", "lib/tools.ts").value)).toEqual({
      description: "Create a document.",
      input_schema: { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"], description: "New document" },
    });
    expect((extractData(aiSdk, "search", "lib/tools.ts").value as any).input_schema).toEqual({ type: "object", properties: { q: { type: "string" } } });
  });

  it("refuses what it can't copy, naming why and where", () => {
    expect(() => extractData(aiSdk, "broken", "lib/tools.ts")).toThrow(/line 46 \("kinds" is imported from another file/);
    expect(() => extractData(aiSdk, "odd", "lib/tools.ts")).toThrow(/\.cuid2\(\) is a zod method regressly can't copy yet \(on a string\)/);
    expect(() => extractData("export const t = ({ s }) => { return tool({}) };", "t", "a.ts")).toThrow(/a function with a body/);
  });

  it("reads OpenAI Agents SDK and LangChain tools, which name themselves", () => {
    expect(json(extractData(agents, "refund", "a.ts").value)).toEqual({
      name: "refund_order",
      description: "Refund an order",
      input_schema: { type: "object", properties: { order: { type: "string" }, amount: { type: "number", exclusiveMinimum: 0 } }, required: ["order", "amount"] },
    });
    expect((extractData(agents, "multiply", "a.ts").value as any).name).toBe("multiply");
  });

  it("skips handler code kept next to a tool's definition (found on anthropics/claude-quickstarts)", () => {
    const ts = `
const rendered = (name: string) => () => \`Rendered "\${name}"\`;
export const vizTools: BackendCustomTool[] = [
  { name: "show_chart", description: "Show a chart", parameters: { type: "object", properties: {} }, handler: rendered("show_chart") },
  { name: "show_table", parameters: { type: "object" }, async handler(input) { return { ok: true }; } },
  { name: "ping", parameters: { type: "object" }, execute: async () => "pong", strict: true },
];`;
    expect(extractData(ts, "vizTools", "src/vizTools.ts").value).toEqual([
      { name: "show_chart", description: "Show a chart", parameters: { type: "object", properties: {} } },
      { name: "show_table", parameters: { type: "object" } },
      { name: "ping", parameters: { type: "object" }, strict: true },
    ]);
    // other keys holding code are still refused
    expect(() => extractData('export const t = [{ name: "a", parameters: make() }];', "t", "a.ts")).toThrow(/built with code/);
  });

  it("reads other constants of the same file by name, in Python too", () => {
    const py = 'GET_ORDER = {"name": "get_order"}\nLIMIT = 10\nTOOLS = [GET_ORDER, {"name": "list", "input_schema": {"type": "object", "properties": {"n": {"maximum": LIMIT}}}}]\n';
    expect(extractData(py, "TOOLS", "app/tools.py").value).toEqual([{ name: "get_order" }, { name: "list", input_schema: { type: "object", properties: { n: { maximum: 10 } } } }]);
  });
});

describe("tests that point at tool() tools", () => {
  const read = (p: string) => {
    if (p === join("lib", "tools.ts")) return aiSdk;
    if (p === join("lib", "agents.ts")) return agents;
    throw new Error("missing");
  };
  const suite = (tools: string) =>
    parseSuite(`model: echo\nprompt: hi\ntools: ${tools}\ncases:\n  - name: a\n    expect:\n      - tool-call: getWeather\n`, join("tests", "t.yaml"), { read });

  it("names a tool after its constant, or its key in a map of tools, as the AI SDK does", () => {
    expect(suite("{ file: ../lib/tools.ts, name: [getWeather, createDocument] }").tools.map((t) => t.name)).toEqual(["getWeather", "createDocument"]);
    const all = suite("{ file: ../lib/tools.ts, name: tools }").tools;
    expect(all.map((t) => t.name)).toEqual(["getWeather", "search", "lookup"]);
    expect(all[2].schema).toEqual({ type: "object", properties: { id: { type: "string", format: "uuid" } }, required: ["id"] });
  });

  it("keeps a name the tool gives itself", () => {
    const names = parseSuite(`model: echo\nprompt: hi\ntools: { file: ../lib/agents.ts, name: [refund, multiply] }\ncases:\n  - name: a\n    expect:\n      - tool-call: multiply\n`, join("tests", "t.yaml"), { read }).tools.map((t) => t.name);
    expect(names).toEqual(["refund_order", "multiply"]);
  });
});

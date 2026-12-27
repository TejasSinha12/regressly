import { join } from "node:path";
import { scanSource } from "../src/scan.js";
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
          exact: { anyOf: [{ type: "string", const: "yes" }, { type: "boolean" }] },
        },
        required: ["unit", "tags", "note", "exact"],
        // the AI SDK closes every object in a zod schema
        additionalProperties: false,
      },
    });
  });

  it("reads a function that returns tool() directly, and jsonSchema()", () => {
    expect(json(extractData(aiSdk, "createDocument", "lib/tools.ts").value)).toEqual({
      description: "Create a document.",
      input_schema: { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"], description: "New document", additionalProperties: false },
    });
    // jsonSchema() is sent as written: not closed
    expect((extractData(aiSdk, "search", "lib/tools.ts").value as any).input_schema).toEqual({ type: "object", properties: { q: { type: "string" } } });
  });

  it("refuses what it can't copy, naming why and where", () => {
    expect(() => extractData(aiSdk, "broken", "lib/tools.ts")).toThrow(/line 46 \("kinds" is imported from another file/);
    expect(() => extractData(aiSdk, "odd", "lib/tools.ts")).toThrow(/\.cuid2\(\) is a zod method regressly can't copy yet \(on a string\)/);
  });

  it("reads OpenAI Agents SDK and LangChain tools, which name themselves", () => {
    expect(json(extractData(agents, "refund", "a.ts").value)).toEqual({
      name: "refund_order",
      description: "Refund an order",
      input_schema: { type: "object", properties: { order: { type: "string" }, amount: { type: "number", exclusiveMinimum: 0 } }, required: ["order", "amount"], additionalProperties: false },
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
    // zod 4 adds its uuid pattern next to the format
    expect(all[2].schema).toEqual({ type: "object", properties: { id: { type: "string", format: "uuid", pattern: expect.stringMatching(/^\^\(\[0-9a-fA-F\]\{8\}-/) } }, required: ["id"], additionalProperties: false });
  });

  it("keeps a name the tool gives itself", () => {
    const names = parseSuite(`model: echo\nprompt: hi\ntools: { file: ../lib/agents.ts, name: [refund, multiply] }\ncases:\n  - name: a\n    expect:\n      - tool-call: multiply\n`, join("tests", "t.yaml"), { read }).tools.map((t) => t.name);
    expect(names).toEqual(["refund_order", "multiply"]);
  });
});

describe("zod schemas come out as zod 4's toJSONSchema() writes them", () => {
  const field = (zod: string) => (json(extractData(`const s = z.object({ x: ${zod} });`, "s", "a.ts").value) as any).properties.x;
  const SAFE = Number.MAX_SAFE_INTEGER;

  it("gives integers the safe-integer range unless the code sets a limit", () => {
    expect(field("z.int()")).toEqual({ type: "integer", minimum: -SAFE, maximum: SAFE });
    expect(field("z.number().int().min(0)")).toEqual({ type: "integer", minimum: 0, maximum: SAFE });
    expect(field("z.number().min(0).int()")).toEqual({ type: "integer", minimum: 0, maximum: SAFE });
    expect(field("z.number().int().positive()")).toEqual({ type: "integer", exclusiveMinimum: 0, maximum: SAFE });
    expect(field("z.number().int().gt(0).lt(9)")).toEqual({ type: "integer", exclusiveMinimum: 0, exclusiveMaximum: 9 });
  });

  it("types literals, and writes unions of bare types as a type list", () => {
    expect(field('z.literal("a")')).toEqual({ type: "string", const: "a" });
    expect(field("z.literal(3)")).toEqual({ type: "number", const: 3 });
    expect(field("z.literal(null)")).toEqual({ type: "null", const: null });
    expect(field("z.union([z.string(), z.number(), z.boolean()])")).toEqual({ type: ["string", "number", "boolean"] });
    expect(field("z.string().nullable()")).toEqual({ type: ["string", "null"] });
    expect(field('z.string().nullable().describe("d")')).toEqual({ type: ["string", "null"], description: "d" });
    // a branch with more than a type keeps the anyOf
    expect(field("z.string().min(1).nullable()")).toEqual({ anyOf: [{ type: "string", minLength: 1 }, { type: "null" }] });
    expect(field("z.int().nullable()")).toEqual({ anyOf: [{ type: "integer", minimum: -SAFE, maximum: SAFE }, { type: "null" }] });
    expect(field('z.union([z.string().describe("a"), z.number()])')).toEqual({ anyOf: [{ type: "string", description: "a" }, { type: "number" }] });
  });

  it("writes discriminated unions as oneOf, records with their keys, and loose objects as open", () => {
    expect(field('z.discriminatedUnion("k", [z.object({ k: z.literal("a") }), z.object({ k: z.literal("b") })])').oneOf).toHaveLength(2);
    expect(field("z.record(z.string(), z.number())")).toEqual({ type: "object", propertyNames: { type: "string" }, additionalProperties: { type: "number" } });
    expect(field('z.record(z.enum(["a", "b"]), z.number())')).toEqual({ type: "object", propertyNames: { type: "string", enum: ["a", "b"] }, additionalProperties: { type: "number" }, required: ["a", "b"] });
    expect(field("z.looseObject({})")).toEqual({ type: "object", properties: {}, additionalProperties: {} });
    expect(field("z.object({}).passthrough()")).toEqual({ type: "object", properties: {}, additionalProperties: {} });
  });

  it("adds zod's patterns to string formats, and refuses what zod can't write", () => {
    expect(field("z.string().time()")).toEqual({ type: "string", pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?$" });
    expect(field("z.string().url()")).toEqual({ type: "string", format: "uri" });
    expect(field('z.string().email("Bad email")')).toMatchObject({ format: "email", pattern: expect.stringContaining("@") });
    expect(field("z.ipv4()")).toMatchObject({ type: "string", format: "ipv4" });
    expect(() => field("z.string().datetime({ offset: true })")).toThrow(/\.datetime\(\) with options regressly can't copy yet/);
    expect(() => field("z.date()")).toThrow(/z\.date\(\) has no JSON Schema form/);
    expect(() => field("z.bigint()")).toThrow(/z\.bigint\(\) has no JSON Schema form/);
  });
});

describe("the AI SDK closes objects", () => {
  it("adds additionalProperties: false to every object without its own, inside lists, unions and records too", () => {
    const code = `export const t = tool({ inputSchema: z.object({ a: z.array(z.object({ b: z.string() })), c: z.object({ d: z.string() }).nullable(), e: z.record(z.string(), z.object({})), f: z.looseObject({}) }) });`;
    expect((json(extractData(code, "t", "a.ts").value) as any).input_schema).toEqual({
      type: "object",
      properties: {
        a: { type: "array", items: { type: "object", properties: { b: { type: "string" } }, required: ["b"], additionalProperties: false } },
        c: { anyOf: [{ type: "object", properties: { d: { type: "string" } }, required: ["d"], additionalProperties: false }, { type: "null" }] },
        e: { type: "object", propertyNames: { type: "string" }, additionalProperties: { type: "object", properties: {}, additionalProperties: false } },
        f: { type: "object", properties: {}, additionalProperties: {} },
      },
      required: ["a", "c", "e", "f"],
      additionalProperties: false,
    });
  });

});

describe("the OpenAI Agents SDK makes every zod tool strict, one of two ways", () => {
  const schema = (fields: string) => (json(extractData(`export const t = tool({ name: "t", parameters: z.object({ ${fields} }), execute: async () => "" });`, "t", "a.ts").value) as any).input_schema;

  it("keeps zod's schema when openai's helper accepts it: all required, closed, oneOf as anyOf", () => {
    expect(schema(`n: z.int().default(3), m: z.string().nullish(), s: z.discriminatedUnion("k", [z.object({ k: z.literal("a") })])`)).toEqual({
      type: "object",
      properties: {
        n: { type: "integer", minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER, default: 3 },
        m: { type: ["string", "null"] },
        s: { anyOf: [{ type: "object", properties: { k: { type: "string", const: "a" } }, required: ["k"], additionalProperties: false }] },
      },
      required: ["n", "m", "s"],
      additionalProperties: false,
    });
  });

  it("converts the whole tool its own way when a field is optional but not nullable", () => {
    expect(schema(`o: z.string().min(2).describe("O").optional(), n: z.int().min(1), e: z.email(), l: z.array(z.string()).max(3)`)).toEqual({
      type: "object",
      properties: {
        o: { description: "O", anyOf: [{ type: "string", description: "O" }, { type: "null" }] },
        n: { type: "number" },
        e: { type: "string" },
        l: { type: "array", items: { type: "string" } },
      },
      required: ["o", "n", "e", "l"],
      additionalProperties: false,
    });
  });

  it("reads plain JSON Schema parameters, made strict unless the tool says strict: false", () => {
    const plain = (params: string, more = "") => (json(extractData(`export const t = tool({ name: "t", parameters: ${params},${more} execute: async () => "" });`, "t", "a.ts").value) as any).input_schema;
    const params = `{ type: "object", properties: { q: { type: "string", description: "Q" }, n: { type: ["number", "null"] } } }`;
    expect(plain(params)).toEqual({
      type: "object",
      properties: { q: { description: "Q", anyOf: [{ type: "string", description: "Q" }, { type: "null" }] }, n: { type: ["number", "null"] } },
      required: ["q", "n"],
      additionalProperties: false,
    });
    expect(plain(params, " strict: false,")).toEqual({ type: "object", properties: { q: { type: "string", description: "Q" }, n: { type: ["number", "null"] } } });
    expect(() => plain(`{ type: "object", properties: { s: { oneOf: [{ type: "string" }] } } }`)).toThrow(/using "oneOf" \(the Agents SDK refuses it/);
    expect(() => plain(`{ type: "object", properties: { s: { $ref: "#/$defs/s" } } }`)).toThrow(/\$ref/);
    expect(() => plain(`{ properties: { s: { type: "string" } } }`)).toThrow(/open object that has no type/);
  });

  it("names a tool the way the Agents SDK does (found on openai-agents-js's examples)", () => {
    const name = (settings: string, before = "") => (extractData(`import { tool } from "@openai/agents";\n${before}export const t = tool({ ${settings}, parameters: { type: "object", properties: {} } });`, "t", "a.ts").value as any).name;
    // checked against real @openai/agents 0.23: an unnamed tool is named after its execute function
    expect(name(`execute: async () => ""`)).toBe("execute");
    expect(name(`async execute() { return ""; }`)).toBe("execute");
    expect(name(`execute: lookupOrder`, `async function lookupOrder() { return ""; }\n`)).toBe("lookupOrder");
    expect(name(`execute: async function findIt() { return ""; }`)).toBe("findIt");
    expect(name(`name: "get-weather now", execute: async () => ""`)).toBe("get_weather_now");
    expect(() => name(`description: "no execute"`)).toThrow(/no name and no execute function/);
  });

  it("goes by the import: tool from @openai/agents (or /realtime) is the Agents SDK, tool from ai the AI SDK", () => {
    const code = (from: string) => `import { tool } from "${from}";\nexport const t = tool({ name: "w", parameters: z.object({ a: z.string().optional() }), execute: async () => "" });`;
    expect((json(extractData(code("@openai/agents/realtime"), "t", "a.ts").value) as any).input_schema.properties.a).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
    expect((json(extractData(code("ai"), "t", "a.ts").value) as any).input_schema.properties.a).toEqual({ type: "string" });
  });

  it("refuses zod parameters with strict: false, as the Agents SDK does", () => {
    expect(() => extractData(`export const t = tool({ name: "t", parameters: z.object({ a: z.string() }), strict: false, execute: async () => "" });`, "t", "a.ts")).toThrow(/strict: false \(the Agents SDK refuses it\)/);
  });

  it("also does for records and loose objects, anywhere in the schema", () => {
    expect(schema(`r: z.record(z.enum(["a"]), z.int())`).properties.r).toEqual({ type: "object", additionalProperties: { type: "number" } });
    expect(schema(`x: z.array(z.object({ y: z.looseObject({ z: z.string().nullable() }) }))`).properties.x.items.properties.y).toEqual({
      type: "object",
      properties: { z: { anyOf: [{ type: "string" }, { type: "null" }] } },
      required: ["z"],
      additionalProperties: false,
    });
  });
});

describe("zod schemas kept in constants", () => {
  const schema = (code: string) => (json(extractData(code, "t", "a.ts").value) as any).input_schema;

  it("reads more calls on a zod constant (found on openai-agents-js's examples)", () => {
    const code = `const sku = z.string().min(3);\nconst params = z.object({ sku: sku.describe("SKU"), many: sku.array().optional() });\nexport const t = tool({ inputSchema: params });`;
    expect(schema(code)).toEqual({
      type: "object",
      properties: { sku: { type: "string", minLength: 3, description: "SKU" }, many: { type: "array", items: { type: "string", minLength: 3 } } },
      required: ["sku"],
      additionalProperties: false,
    });
  });

  it("makes only the listed fields optional with .partial({ field: true })", () => {
    const code = `const Base = z.object({ a: z.string(), b: z.string(), c: z.int().default(1) });\nexport const t = tool({ inputSchema: Base.partial({ b: true }) });`;
    expect(schema(code).required).toEqual(["a"]);
    expect(() => schema(`export const t = tool({ inputSchema: z.object({ a: z.string() }).partial(["a"]) });`)).toThrow(/partial\(\) needs its fields written out/);
  });
});

describe("LangChain JS sends zod's output schema, made strict", () => {
  it("requires fields with a default and closes every object, loose ones too", () => {
    const code = `export const t = tool(async () => "", { name: "t", schema: z.object({ a: z.string(), n: z.int().default(3), o: z.string().optional(), later: z.string().default("x").optional(), loose: z.looseObject({ b: z.string().default("y") }) }) });`;
    const schema = (json(extractData(code, "t", "a.ts").value) as any).input_schema;
    expect(schema.required).toEqual(["a", "n", "loose"]);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.loose).toEqual({ type: "object", properties: { b: { type: "string", default: "y" } }, required: ["b"], additionalProperties: false });
  });

  it("keeps extend() and partial() right about which defaults are required", () => {
    const code = `export const t = tool(async () => "", { name: "t", schema: z.object({ a: z.string().default("x"), b: z.string() }).extend({ c: z.int().default(1) }).partial() });`;
    expect((json(extractData(code, "t", "a.ts").value) as any).input_schema.required).toBeUndefined();
    const extended = `export const t = tool(async () => "", { name: "t", schema: z.object({ a: z.string().default("x") }).extend({ c: z.int().default(1) }) });`;
    expect((json(extractData(extended, "t", "a.ts").value) as any).input_schema.required).toEqual(["a", "c"]);
  });
});

describe("LangChain JS tool() defaults, as convertToOpenAITool() sends them", () => {
  const read = (settings: string) => json(extractData(`export const t = tool(async () => "", { name: "t"${settings} });`, "t", "a.ts").value) as any;
  const textInput = { type: "object", properties: { input: { type: "string" } }, additionalProperties: false };

  it("names a tool with no description after itself, or after its schema's description", () => {
    expect(read(`, schema: z.object({ q: z.string() })`).description).toBe("t tool");
    expect(read(`, schema: z.object({ q: z.string() }).describe("Looks things up")`).description).toBe("Looks things up");
    expect(read(`, description: "Mine", schema: z.object({ q: z.string() }).describe("Looks things up")`).description).toBe("Mine");
  });

  it("gives a tool with no schema, or a z.string() one, a single text field called input", () => {
    expect(read(`, description: "d"`).input_schema).toEqual(textInput);
    expect(read(`, description: "d", schema: z.string().describe("the query")`).input_schema).toEqual(textInput);
    expect(read(`, description: "d", schema: { type: "string" }`).input_schema).toEqual(textInput);
  });

  it("sends a JSON Schema written out as it is", () => {
    const schema = { type: "object", properties: { q: { type: "string" } }, required: ["q"] };
    expect(read(`, description: "d", schema: ${JSON.stringify(schema)}`).input_schema).toEqual(schema);
  });

  it("refuses a tool with no name, as it would reach the model nameless", () => {
    expect(() => extractData(`export const t = tool(async () => "", { description: "d", schema: z.object({}) });`, "t", "a.ts")).toThrow(/LangChain tool\(\) with no name/);
  });
});

describe("LangChain JS new DynamicStructuredTool() and new DynamicTool()", () => {
  it("reads a DynamicStructuredTool like tool(fn, {...}), without the made-up description", () => {
    const code = `export const t = new DynamicStructuredTool({ name: "search", schema: z.object({ q: z.string(), n: z.int().default(3) }), func: async ({ q }) => q, returnDirect: true });`;
    expect(json(extractData(code, "t", "a.ts").value)).toEqual({
      name: "search",
      input_schema: { type: "object", properties: { q: { type: "string" }, n: { type: "integer", minimum: -9007199254740991, maximum: 9007199254740991, default: 3 } }, required: ["q", "n"], additionalProperties: false },
    });
  });

  it("gives a DynamicTool its single input text field", () => {
    const code = `export const t = new DynamicTool({\n  name: "calculator",\n  description: "Do math",\n  async func(input) { return eval(input); },\n});`;
    expect(json(extractData(code, "t", "a.ts").value)).toEqual({
      name: "calculator",
      description: "Do math",
      input_schema: { type: "object", properties: { input: { type: "string" } }, additionalProperties: false },
    });
  });

  it("refuses a DynamicStructuredTool with no schema or no name", () => {
    expect(() => extractData(`export const t = new DynamicStructuredTool({ name: "x", func: async () => "" });`, "t", "a.ts")).toThrow(/DynamicStructuredTool with no schema/);
    expect(() => extractData(`export const t = new DynamicTool({ description: "d", func: async () => "" });`, "t", "a.ts")).toThrow(/DynamicTool with no name/);
  });
});

describe("LangChain JS tool classes (class X extends StructuredTool)", () => {
  const ts = `
import { StructuredTool, Tool } from "@langchain/core/tools";
import { z } from "zod";
import { db } from "./db";

const lookupSchema = z.object({ sku: z.string().describe("Product SKU") });

export class LookupTool extends StructuredTool<typeof lookupSchema> {
  static lc_name(): string {
    return "LookupTool";
  }
  static description = "static, not the tool's";

  override name: string = "lookup";
  public readonly description =
    "Look up a product. " +
    "Returns stock and price.";
  schema = lookupSchema;
  private client: typeof db;
  returnDirect = false;

  constructor(fields?: { client?: typeof db }) {
    super();
    this.client = fields?.client ?? db;
  }

  protected async _call(input: z.infer<typeof lookupSchema>): Promise<string> {
    const name = "not a field";
    return JSON.stringify(await this.client.get(input.sku, { name }));
  }
}

class CalcTool extends Tool {
  name = "calculator"
  description = "Do math. Input is an expression."
  async _call(input: string) { return String(input.length) }
}

export const tools = [new LookupTool({ client: db }), new CalcTool()];
`;

  it("reads the class's name, description and schema fields, with TypeScript types and modifiers", () => {
    const lookup = {
      name: "lookup",
      description: "Look up a product. Returns stock and price.",
      input_schema: { type: "object", properties: { sku: { type: "string", description: "Product SKU" } }, required: ["sku"], additionalProperties: false },
    };
    expect(json(extractData(ts, "LookupTool", "a.ts").value)).toEqual(lookup);
    expect(json(extractData(ts, "tools", "a.ts").value)).toEqual([
      lookup,
      { name: "calculator", description: "Do math. Input is an expression.", input_schema: { type: "object", properties: { input: { type: "string" } }, additionalProperties: false } },
    ]);
  });

  it("takes this.x = ... in the constructor and a parent tool class of the same file", () => {
    const code = `class Base extends StructuredTool {\n  name = "base";\n  schema = z.object({ q: z.string() });\n}\nclass Child extends Base {\n  name = "child";\n  constructor() {\n    super();\n    this.description = "Set in the constructor.";\n  }\n}\nexport const t = new Child();`;
    expect(json(extractData(code, "t", "a.ts").value)).toMatchObject({ name: "child", description: "Set in the constructor.", input_schema: { required: ["q"] } });
  });

  it("reads a DynamicStructuredTool subclass from what it passes to super({...})", () => {
    const code = `class W extends DynamicStructuredTool {\n  constructor() {\n    super({ name: "w", description: "d", schema: z.object({ c: z.string() }), func: async () => "" });\n  }\n}`;
    expect(json(extractData(code, "W", "a.ts").value)).toMatchObject({ name: "w", description: "d" });
    expect(() => extractData(`class W extends DynamicStructuredTool {}`, "W", "a.ts")).toThrow(/without a constructor that calls super/);
    expect(() => extractData(`class W extends DynamicTool {\n  constructor(f) { super(f); }\n}`, "W", "a.ts")).toThrow(/passes its settings to super\(\) from code/);
  });

  it("refuses what it can't read, naming why", () => {
    const tool = (body: string, parent = "StructuredTool") => () => extractData(`import { Base } from "./base";\nclass T extends ${parent} {\n${body}\n}`, "T", "a.ts");
    expect(tool(`name = "t"; description = "d";`)).toThrow(/a StructuredTool with no schema/);
    expect(tool(`name = "t"; schema = z.string();`)).toThrow(/schema isn't an object/);
    expect(tool(`description = "d"; schema = z.object({});`)).toThrow(/tool class T with no name/);
    expect(tool(`name = "t"; description = "d"; schema = z.object({}); get description() { return "x"; }`)).toThrow(/description getter/);
    expect(tool(`name = "t"; description = \`Today is \${new Date()}\`; schema = z.object({});`)).toThrow(/template that fills in code/);
    expect(tool(`name = "t"; schema = z.object({});`, "Base")).toThrow(/extends Base, which is imported from another file/);
    expect(tool(`name = "t";`, "Tool")).not.toThrow();
    expect(tool(`name = "t"; schema = z.object({});`, "Tool")).toThrow(/a Tool with its own schema/);
    expect(tool(`name = "t";`, "Thing")).toThrow(/isn't a LangChain tool class regressly reads/);
    // found on @langchain/tavily's TavilySearch: the constructor can rename the tool
    expect(tool(`name = "t"; schema = z.object({});\nconstructor(params) {\n  super(params);\n  this.name = params?.name ?? this.name;\n}`)).toThrow(/T's constructor sets this\.name from code/);
  });
});

describe("checks the model never sees", () => {
  it("skips every argument of .refine() and .transform(), also a message with its path", () => {
    const code = `export const t = tool({ description: "d", inputSchema: z.object({
      a: z.string().refine((v) => v.length > 1, "too short").describe("A"),
      b: z.number().superRefine((v, ctx) => { ctx.addIssue({ code: "x" }); }),
    }).refine((d) => { return !(d.a && d.b); }, { message: "a, or b", path: ["a", "b"], }), execute: run });`;
    expect((extractData(code, "t", "t.ts").value as { input_schema: unknown }).input_schema).toEqual({
      type: "object",
      properties: { a: { type: "string", description: "A" }, b: { type: "number" } },
      required: ["a", "b"],
      additionalProperties: false,
    });
  });
});

describe("tools made by a function with a body", () => {
  const code = `import { tool } from "ai";
import { z } from "zod";
export function searchTool(stream?: Writer<{ a: string }>) {
  const log = () => { return "x"; };
  return tool({ description: "Search.", inputSchema: z.object({ q: z.string() }), execute: async ({ q }) => { return { q }; } });
}
export const bookTool = async ({ user }: { user: string }): Promise<Tool> => {
  return tool({ description: "Book.", inputSchema: z.object({}) });
};
export function pick(kind: string) {
  if (kind === "a") return tool({ description: "A", inputSchema: z.object({}) });
  return tool({ description: "B", inputSchema: z.object({}) });
}
export function named(description: string) {
  return tool({ description, inputSchema: z.object({}) });
}
export const tools = { search: searchTool, book: bookTool };
export const called = { search: searchTool(writer, (x) => [x, 1]), book: bookTool({ user: "a", id: 2 }), both: arrow(1) };
const arrow = (n: number) => tool({ description: "Arrow.", inputSchema: z.object({}) });
export const asked = pick("a");
`;
  const read = (name: string) => extractData(code, name, "tools.ts").value as Record<string, any>;
  it("reads the tool the function returns", () => {
    expect(read("searchTool")).toMatchObject({ description: "Search.", input_schema: { properties: { q: { type: "string" } } } });
    expect(read("bookTool").description).toBe("Book.");
    expect(read("tools")).toMatchObject({ search: { description: "Search." }, book: { description: "Book." } });
  });
  it("follows a call to such a function in a list of tools, also one from another file", () => {
    expect(read("called")).toMatchObject({ search: { description: "Search." }, book: { description: "Book." }, both: { description: "Arrow." } });
    const files: Record<string, string> = { "tools.ts": code };
    const list = 'import { searchTool } from "./tools";\nexport const t = { find: searchTool(null) };\n';
    expect(extractData(list, "t", "list.ts", { path: "list.ts", read: (p) => files[p] }).value).toMatchObject({ find: { description: "Search." } });
    expect(() => read("asked")).toThrow();
  });
  it("refuses one that returns several, or that needs its arguments", () => {
    expect(() => read("pick")).toThrow("it returns a tool in 2 places");
    expect(() => read("named")).toThrow(/a shorthand key that names a variable: `description/);
  });
});

describe("tools made with Anthropic's own betaZodTool() and betaTool()", () => {
  const head = 'import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";\n';
  it("are listed by scan, also from a function that returns one", () => {
    const code = `${head}export const book = betaZodTool({ name: "book", description: "Books.", inputSchema: z.object({}), run: () => "" });
export function makeSearch(db: Db) {
  return betaTool({ name: "search", inputSchema: { type: "object", properties: {} }, run: () => db.all() });
}
`;
    expect(scanSource(code, "a.ts").map((f) => [f.name, f.tools])).toEqual([["book", ["book"]], ["makeSearch", ["search"]]]);
  });
  it("refuse a name built with code and a schema of the wrong kind", () => {
    const read = (call: string) => () => extractData(`${head}export const t = ${call};\n`, "t", "a.ts");
    expect(read('betaZodTool({ description: "x", inputSchema: z.object({}) })')).toThrow("a betaZodTool() whose name isn't text");
    expect(read('betaZodTool({ name: "a", inputSchema: { type: "object" } })')).toThrow("a betaZodTool() whose inputSchema isn't a zod schema");
    expect(read('betaTool({ name: "a", inputSchema: z.object({}) })')).toThrow("a betaTool() whose inputSchema isn't a JSON Schema written out");
  });
});

describe("tools made inside a function", () => {
  const code = `import { tool } from "ai";
export function shopTools(db: Db, note: string) {
  const search = tool({ description: "Searches.", inputSchema: z.object({ q: z.string() }), execute: ({ q }) => db.find(q) });
  const add = tool({ description: note, inputSchema: z.object({}) });
  return { search, add };
}
export function a() {
  const twice = tool({ description: "1", inputSchema: z.object({}) });
}
export function b() {
  const twice = tool({ description: "2", inputSchema: z.object({}) });
}
`;
  it("are read by the variable they are kept in", () => {
    expect(extractData(code, "search", "a.ts")).toMatchObject({ value: { description: "Searches.", input_schema: { required: ["q"] } }, line: 3 });
    expect(() => extractData(code, "add", "a.ts")).toThrow(/line 4 \("note" is a name, not a value/);
    expect(() => extractData(code, "twice", "a.ts")).toThrow("makes 2 tools called twice inside its functions");
  });
  it("are listed by scan", () => {
    expect(scanSource(code, "a.ts").filter((f) => f.tools).map((f) => [f.name, f.line, f.unreadable])).toEqual([["search", 3, undefined], ["add", 4, 'built with code ("note" is a name, not a value)'], ["twice", 8, "built with code (several tools under this name)"]]);
  });
});

describe("small functions that only return a schema", () => {
  const code = `function pathArg(what: string, more: { a: string } = {}): z.ZodString {
  return z.string().describe(what);
}
export const wrap = <T extends z.ZodRawShape>(shape: T) => z.object(shape);
function checked(what: string) {
  if (!what) throw new Error("x");
  return z.string();
}
function apart({ what }: { what: string }) { return z.string().describe(what); }
function round(what: string) { return round(what); }
export const ok = wrap({ a: pathArg("A"), b: pathArg("B").optional() });
export const missing = z.object({ a: pathArg() });
export const does = z.object({ a: checked("A") });
export const taken = z.object({ a: apart({ what: "A" }) });
export const loops = z.object({ a: round("A") });
export const none = z.object({ a: ok.shape.c });
`;
  const read = (name: string) => () => extractData(code, name, "a.ts").value as Record<string, any>;
  it("are followed, with what they are given filled in", () => {
    expect(read("ok")()).toMatchObject({ properties: { a: { type: "string", description: "A" }, b: { description: "B" } }, required: ["a"] });
  });
  it("are refused when they do more, or lack a value", () => {
    expect(read("missing")).toThrow(/"what" is a name, not a value/);
    expect(read("does")).toThrow(/checked/);
    expect(read("taken")).toThrow(/apart/);
    expect(read("loops")).toThrow(/round/);
    expect(read("none")).toThrow("ok.shape has no field c");
  });
});

describe("settings kept apart from the tool", () => {
  const code = `import { McpServer, fromJsonSchema } from "@modelcontextprotocol/server";
const schema = { type: "object", properties: { region: { type: "string" } }, required: ["region"] };
const base = { title: "Region", description: "Sets the region.", inputSchema: fromJsonSchema<{ region: string }>(schema), icons: icons() };
export const TOOL_NAMES_TOOLS = new Set(["set-region"]);
export const registerTools = (server: McpServer) => {
  registerRegionTool(server);
};
export function registerRegionTool(server: McpServer, open: boolean) {
  const annotations = { openWorldHint: open };
  server.registerTool("set-region", { ...base, annotations }, async () => ({ content: [] }));
  server.registerTool("other-region", { ...base, description: "Other." }, async () => ({ content: [] }));
}
`;
  it("is read through ...base, and fromJsonSchema() is taken as written", () => {
    expect(extractData(code, "set-region", "a.ts").value).toMatchObject({ name: "set-region", description: "Sets the region.", input_schema: { properties: { region: { type: "string" } }, required: ["region"] } });
    expect(extractData(code, "other-region", "a.ts").value).toMatchObject({ description: "Other." });
  });
  it("scan lists those tools, not the names of tools or the function that registers them", () => {
    expect(scanSource(code, "a.ts").map((f) => f.name)).toEqual(["set-region", "other-region"]);
  });
});

// The same tools as tools.mjs, made with LangChain JS's tool(fn, { name, description, schema }), then tools with parts
// left out, the DynamicStructuredTool / DynamicTool classes, and an app's own tool classes (class X extends StructuredTool).
// scripts/zod-schemas.mjs saves what LangChain really sends for them (convertToOpenAITool) in schemas.json.
import { DynamicStructuredTool, DynamicTool, StructuredTool, Tool, tool } from "@langchain/core/tools";
import { z } from "zod";

export const textFields = tool(async (input) => JSON.stringify(input), {
  name: "textFields",
  description: "Strings with limits and formats.",
  schema: z.object({
    name: z.string().min(1).max(40).describe("Full name"),
    code: z.string().length(6),
    slug: z.string().regex(/^[a-z-]+$/),
    tag: z.string().nonempty(),
    email: z.string().email(),
    site: z.string().url(),
    id: z.string().uuid(),
    at: z.string().datetime(),
    day: z.string().date(),
    clean: z.string().trim().toLowerCase(),
  }),
});

export const topLevelFormats = tool(async (input) => JSON.stringify(input), {
  name: "topLevelFormats",
  description: "zod 4's top-level string formats.",
  schema: z.object({
    email: z.email(),
    site: z.url(),
    id: z.uuid(),
  }),
});

export const numbers = tool(async (input) => JSON.stringify(input), {
  name: "numbers",
  description: "Numbers and their limits.",
  schema: z.object({
    price: z.number().positive(),
    count: z.number().int().min(1).max(100),
    whole: z.int(),
    above: z.number().gt(0).lt(10),
    stock: z.number().nonnegative(),
    loss: z.number().negative(),
    step: z.number().multipleOf(5),
  }),
});

export const choices = tool(async (input) => JSON.stringify(input), {
  name: "choices",
  description: "Enums, literals, booleans and unions.",
  schema: z.object({
    unit: z.enum(["celsius", "fahrenheit"]),
    mode: z.literal("fast"),
    on: z.boolean(),
    either: z.union([z.string(), z.number()]),
    or: z.string().or(z.number()),
  }),
});

export const optionals = tool(async (input) => JSON.stringify(input), {
  name: "optionals",
  description: "Fields a model may leave out or set to null.",
  schema: z.object({
    city: z.string().optional(),
    note: z.string().nullable(),
    maybe: z.string().nullish(),
    days: z.number().int().default(3),
    wrapped: z.optional(z.string()),
  }),
});

export const collections = tool(async (input) => JSON.stringify(input), {
  name: "collections",
  description: "Arrays, records and nested objects.",
  schema: z.object({
    tags: z.array(z.string()).min(1).max(5),
    ids: z.number().array(),
    scores: z.record(z.string(), z.number()),
    address: z.object({ street: z.string(), zip: z.string().optional() }).describe("Where to ship"),
    items: z.array(z.object({ sku: z.string(), qty: z.number().int() })),
  }),
});

export const strictness = tool(async (input) => JSON.stringify(input), {
  name: "strictness",
  description: "Closed and open objects.",
  schema: z.object({
    closed: z.object({ a: z.string() }).strict(),
    strictObj: z.strictObject({ b: z.string() }),
    open: z.looseObject({ c: z.string() }),
  }),
});

export const extended = tool(async (input) => JSON.stringify(input), {
  name: "extended",
  description: "An object built with extend() and partial().",
  schema: z.object({
    search: z.object({ query: z.string() }).extend({ page: z.number().int() }),
    patch: z.object({ title: z.string(), body: z.string() }).partial(),
  }),
});

export const discriminated = tool(async (input) => JSON.stringify(input), {
  name: "discriminated",
  description: "A discriminated union.",
  schema: z.object({
    shape: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("circle"), radius: z.number() }),
      z.object({ kind: z.literal("square"), side: z.number() }),
    ]),
  }),
});

// parts left out: tool() fills them in (a description, a single text field called input)
export const noDescription = tool(async (input) => JSON.stringify(input), {
  name: "noDescription",
  schema: z.object({ query: z.string() }),
});

export const describedSchema = tool(async (input) => JSON.stringify(input), {
  name: "describedSchema",
  schema: z.object({ query: z.string() }).describe("Uses the schema's description."),
});

export const noSchema = tool(async (input) => input, {
  name: "noSchema",
  description: "Takes plain text.",
});

export const stringSchema = tool(async (input) => input, {
  name: "stringSchema",
  description: "A z.string() schema.",
  schema: z.string().describe("lost: LangChain sends input instead"),
});

export const plainSchema = tool(async (input) => JSON.stringify(input), {
  name: "plainSchema",
  description: "A JSON Schema written out.",
  schema: { type: "object", properties: { q: { type: "string", minLength: 1 }, n: { type: "integer" } }, required: ["q"] },
});

// the classes tool() makes, used directly
export const structuredClass = new DynamicStructuredTool({
  name: "structuredClass",
  description: "new DynamicStructuredTool().",
  schema: z.object({ q: z.string(), page: z.int().default(1), tags: z.array(z.string()).optional() }),
  func: async (input) => JSON.stringify(input),
  returnDirect: false,
});

export const structuredNoDescription = new DynamicStructuredTool({
  name: "structuredNoDescription",
  schema: z.object({ q: z.string() }).describe("not used as the description"),
  func: async (input) => JSON.stringify(input),
});

export const structuredPlain = new DynamicStructuredTool({
  name: "structuredPlain",
  description: "A DynamicStructuredTool with a JSON Schema.",
  schema: { type: "object", properties: { q: { type: "string" } } },
  func: async (input) => JSON.stringify(input),
});

export const textClass = new DynamicTool({
  name: "textClass",
  description: "new DynamicTool().",
  func: async (input) => input,
});

// an app's own tool classes: what the model sees is the class's name, description and schema fields
const OrderInput = z.object({
  orderId: z.string().describe("The order number"),
  reason: z.enum(["damaged", "late", "other"]).optional(),
});

class RefundOrderTool extends StructuredTool {
  static lc_name() {
    return "RefundOrderTool";
  }

  name = "refundOrder";
  description = "Refund an order. " + "Only for orders under 30 days old.";
  schema = OrderInput;
  returnDirect = false;

  constructor(fields) {
    super(fields);
    this.client = fields?.client;
  }

  async _call({ orderId }) {
    return `refunded ${orderId}`;
  }
}

// settings given to new X({...}) don't change the tool: the class's fields are set after them
export const refundOrder = new RefundOrderTool({ name: "ignored", description: "ignored", client: {} });

class WebSearchTool extends Tool {
  name = "webSearch";
  description = "Search the web. Input is the search text.";
  async _call(query) {
    return query;
  }
}

export const webSearch = new WebSearchTool({ verbose: false });

class NoDescriptionTool extends StructuredTool {
  name = "classNoDescription";
  schema = z.object({ q: z.string(), limit: z.int().min(1).max(20).default(5) });
  async _call(input) {
    return JSON.stringify(input);
  }
}

export const classNoDescription = new NoDescriptionTool();

class PlainSchemaTool extends StructuredTool {
  name = "classPlainSchema";
  description = "A tool class with a JSON Schema.";
  schema = { type: "object", properties: { city: { type: "string" }, units: { type: "string", enum: ["c", "f"] } }, required: ["city"] };
  async _call(input) {
    return JSON.stringify(input);
  }
}

export const classPlainSchema = new PlainSchemaTool();

// a parent tool class with the shared parts; the constructor's this.description replaces the field
class InventoryBaseTool extends StructuredTool {
  description = "Look up stock.";
  schema = z.object({ sku: z.string(), warehouse: z.string().optional() });
  async _call(input) {
    return JSON.stringify(input);
  }
}

class StockLookupTool extends InventoryBaseTool {
  name = "stockLookup";
  constructor(fields) {
    super(fields);
    this.description = "Look up stock for one SKU in one warehouse.";
  }
}

export const stockLookup = new StockLookupTool();

// a DynamicStructuredTool subclass that passes its settings to super({...})
class WeatherTool extends DynamicStructuredTool {
  constructor() {
    super({
      name: "classWeather",
      description: "Get the weather for a city.",
      schema: z.object({ city: z.string(), days: z.int().min(1).max(7).default(1) }),
      func: async ({ city }) => city,
    });
  }
}

export const classWeather = new WeatherTool();

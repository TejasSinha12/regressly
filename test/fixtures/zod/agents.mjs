// The same tools as tools.mjs, made with the OpenAI Agents SDK's tool({ name, description, parameters, execute }).
// scripts/zod-schemas.mjs saves what the Agents SDK really sends for them (the tool's strict parameters) in
// schemas.json.
import { tool } from "@openai/agents";
import { z } from "zod";

export const textFields = tool({
  name: "textFields",
  description: "Strings with limits and formats.",
  parameters: z.object({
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
  execute: async (input) => JSON.stringify(input),
});

export const topLevelFormats = tool({
  name: "topLevelFormats",
  description: "zod 4's top-level string formats.",
  parameters: z.object({
    email: z.email(),
    site: z.url(),
    id: z.uuid(),
  }),
  execute: async (input) => JSON.stringify(input),
});

export const numbers = tool({
  name: "numbers",
  description: "Numbers and their limits.",
  parameters: z.object({
    price: z.number().positive(),
    count: z.number().int().min(1).max(100),
    whole: z.int(),
    above: z.number().gt(0).lt(10),
    stock: z.number().nonnegative(),
    loss: z.number().negative(),
    step: z.number().multipleOf(5),
  }),
  execute: async (input) => JSON.stringify(input),
});

export const choices = tool({
  name: "choices",
  description: "Enums, literals, booleans and unions.",
  parameters: z.object({
    unit: z.enum(["celsius", "fahrenheit"]),
    mode: z.literal("fast"),
    on: z.boolean(),
    either: z.union([z.string(), z.number()]),
    or: z.string().or(z.number()),
  }),
  execute: async (input) => JSON.stringify(input),
});

export const optionals = tool({
  name: "optionals",
  description: "Fields a model may leave out or set to null.",
  parameters: z.object({
    city: z.string().optional(),
    note: z.string().nullable(),
    maybe: z.string().nullish(),
    days: z.number().int().default(3),
    wrapped: z.optional(z.string()),
  }),
  execute: async (input) => JSON.stringify(input),
});

export const collections = tool({
  name: "collections",
  description: "Arrays, records and nested objects.",
  parameters: z.object({
    tags: z.array(z.string()).min(1).max(5),
    ids: z.number().array(),
    scores: z.record(z.string(), z.number()),
    address: z.object({ street: z.string(), zip: z.string().optional() }).describe("Where to ship"),
    items: z.array(z.object({ sku: z.string(), qty: z.number().int() })),
  }),
  execute: async (input) => JSON.stringify(input),
});

export const strictness = tool({
  name: "strictness",
  description: "Closed and open objects.",
  parameters: z.object({
    closed: z.object({ a: z.string() }).strict(),
    strictObj: z.strictObject({ b: z.string() }),
    open: z.looseObject({ c: z.string() }),
  }),
  execute: async (input) => JSON.stringify(input),
});

export const extended = tool({
  name: "extended",
  description: "An object built with extend() and partial().",
  parameters: z.object({
    search: z.object({ query: z.string() }).extend({ page: z.number().int() }),
    patch: z.object({ title: z.string(), body: z.string() }).partial(),
  }),
  execute: async (input) => JSON.stringify(input),
});

export const discriminated = tool({
  name: "discriminated",
  description: "A discriminated union.",
  parameters: z.object({
    shape: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("circle"), radius: z.number() }),
      z.object({ kind: z.literal("square"), side: z.number() }),
    ]),
  }),
  execute: async (input) => JSON.stringify(input),
});

// The Agents SDK uses openai's zod helper unless a field is optional without being nullable, or there's a record or a
// loose object; then it converts the whole tool its own way. These two cover the corners of each route.
export const helperRoute = tool({
  name: "helperRoute",
  description: "Nullable, nullish and default fields: openai's helper accepts these.",
  parameters: z.object({
    note: z.string().describe("A note").nullable(),
    maybe: z.string().nullish().describe("Maybe"),
    days: z.number().int().min(1).default(3),
    nested: z.object({ deep: z.string().nullish(), n: z.number().int() }),
    list: z.array(z.object({ tag: z.string().min(2) })).max(3),
  }),
  execute: async (input) => JSON.stringify(input),
});

export const ownRoute = tool({
  name: "ownRoute",
  description: "Optional fields and records: the Agents SDK converts these itself.",
  parameters: z.object({
    city: z.string().describe("City").optional(),
    unit: z.enum(["c", "f"]).optional(),
    either: z.union([z.string(), z.number()]).optional(),
    note: z.string().nullable().describe("Note"),
    raw: z.string().describe("Raw").nullable(),
    maybe: z.string().nullish(),
    later: z.number().default(2).optional(),
    box: z.object({ w: z.number().int().positive() }).nullable(),
    byKey: z.record(z.enum(["a", "b"]), z.string()).describe("By key"),
    mode: z.literal("fast"),
    count: z.number().int().describe("How many"),
  }),
  execute: async (input) => JSON.stringify(input),
});

// The Agents SDK also takes plain JSON Schema. Strict tools (the default) get every field required and objects
// closed, with optional fields made nullable; strict: false sends it as written.
export const plainStrict = tool({
  name: "plainStrict",
  description: "Plain JSON Schema in a strict tool.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 2, description: "What to look for" },
      limit: { type: "integer", minimum: 1, default: 10, description: "How many" },
      unit: { enum: ["c", "f"] },
      note: { type: ["string", "null"] },
      either: { anyOf: [{ type: "string" }, { type: "number" }] },
      filters: { type: "object", properties: { from: { type: "string", format: "date" }, tags: { type: "array", items: { type: "object", properties: { name: { type: "string" } } } } } },
      extra: { type: "object", additionalProperties: { type: "string" } },
      anything: {},
    },
    required: ["query"],
  },
  execute: async (input) => JSON.stringify(input),
});

export const plainLoose = tool({
  name: "plainLoose",
  description: "Plain JSON Schema with strict: false.",
  parameters: { type: "object", properties: { query: { type: "string" }, page: { type: "integer" } }, required: ["query"] },
  strict: false,
  execute: async (input) => JSON.stringify(input),
});

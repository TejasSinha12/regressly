// The same tools as tools.mjs, made with LangChain JS's tool(fn, { name, description, schema }).
// scripts/zod-schemas.mjs saves what LangChain really sends for them (convertToOpenAITool) in schemas.json.
import { tool } from "@langchain/core/tools";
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

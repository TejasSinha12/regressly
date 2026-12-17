// Tools made with the AI SDK's tool() and zod, covering every zod type and method regressly copies.
// scripts/zod-schemas.mjs runs this file with real zod and the real AI SDK and saves what they send in schemas.json;
// test/zod-real.test.ts checks regressly reads the same schemas from the code, without running it.
import { tool } from "ai";
import { z } from "zod";

export const textFields = tool({
  description: "Strings with limits and formats.",
  inputSchema: z.object({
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

export const topLevelFormats = tool({
  description: "zod 4's top-level string formats.",
  inputSchema: z.object({
    email: z.email(),
    site: z.url(),
    id: z.uuid(),
  }),
});

export const numbers = tool({
  description: "Numbers and their limits.",
  inputSchema: z.object({
    price: z.number().positive(),
    count: z.number().int().min(1).max(100),
    whole: z.int(),
    above: z.number().gt(0).lt(10),
    stock: z.number().nonnegative(),
    loss: z.number().negative(),
    step: z.number().multipleOf(5),
  }),
});

export const choices = tool({
  description: "Enums, literals, booleans and unions.",
  inputSchema: z.object({
    unit: z.enum(["celsius", "fahrenheit"]),
    mode: z.literal("fast"),
    on: z.boolean(),
    either: z.union([z.string(), z.number()]),
    or: z.string().or(z.number()),
  }),
});

export const optionals = tool({
  description: "Fields a model may leave out or set to null.",
  inputSchema: z.object({
    city: z.string().optional(),
    note: z.string().nullable(),
    maybe: z.string().nullish(),
    days: z.number().int().default(3),
    wrapped: z.optional(z.string()),
  }),
});

export const collections = tool({
  description: "Arrays, records and nested objects.",
  inputSchema: z.object({
    tags: z.array(z.string()).min(1).max(5),
    ids: z.number().array(),
    scores: z.record(z.string(), z.number()),
    address: z.object({ street: z.string(), zip: z.string().optional() }).describe("Where to ship"),
    items: z.array(z.object({ sku: z.string(), qty: z.number().int() })),
  }),
});

export const strictness = tool({
  description: "Closed and open objects.",
  inputSchema: z.object({
    closed: z.object({ a: z.string() }).strict(),
    strictObj: z.strictObject({ b: z.string() }),
    open: z.looseObject({ c: z.string() }),
  }),
});

export const extended = tool({
  description: "An object built with extend() and partial().",
  inputSchema: z.object({
    search: z.object({ query: z.string() }).extend({ page: z.number().int() }),
    patch: z.object({ title: z.string(), body: z.string() }).partial(),
  }),
});

export const discriminated = tool({
  description: "A discriminated union.",
  inputSchema: z.object({
    shape: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("circle"), radius: z.number() }),
      z.object({ kind: z.literal("square"), side: z.number() }),
    ]),
  }),
});

const sku = z.string().min(3);
const maybe = z.string().nullable();
const Base = z.object({ id: z.string(), note: z.string(), kind: z.enum(["a", "b"]) });

export const fromConstants = tool({
  description: "Fields built from zod constants, and partial() with a list of fields.",
  inputSchema: Base.partial({ note: true, kind: true }).extend({
    sku: sku.describe("SKU"),
    why: maybe.describe("Why").optional(),
    tags: sku.array().max(3),
    limit: z.int().default(5),
  }),
});

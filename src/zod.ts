/**
 * Turn a zod schema written in an app's code into the JSON Schema the model sees, for tools made with zod:
 *
 *   export const getWeather = tool({ description: "...", inputSchema: z.object({ city: z.string().optional() }) });
 *
 * src/literal.ts reads the code into a chain of calls (`z.string().min(1).describe("City")` is
 * [string()], [min(1)], [describe("City")]); this file turns the chain into JSON Schema. Only the common, plain zod
 * methods are known. Anything else is refused by name rather than guessed, so a test never offers the model a
 * different tool than the app does. Checks JSON Schema can't express (refine, transform, trim) are left out: the
 * model never sees those either.
 */

export interface ZodCall {
  method: string;
  /** undefined for a property (`z.coerce`), the arguments for a call. */
  args?: unknown[];
}

/** A zod schema read from code: its JSON Schema, and whether an object may leave it out. */
export class ZodSchema {
  constructor(
    public schema: Record<string, unknown>,
    public optional = false,
  ) {}
}

/** A regex literal (`/^\d+$/i`) read from code. */
export class RegexLiteral {
  constructor(
    public source: string,
    public flags: string,
  ) {}
}

const FORMATS: Record<string, string> = { email: "email", url: "uri", uuid: "uuid", datetime: "date-time", date: "date", time: "time", ipv4: "ipv4", ipv6: "ipv6" };
/** Methods that change nothing the model sees. */
const NO_SCHEMA = new Set(["trim", "toLowerCase", "toUpperCase", "refine", "superRefine", "transform", "brand", "readonly", "catch", "startsWith", "endsWith", "includes", "finite", "safe"]);

export function zodToSchema(chain: ZodCall[], fail: (what: string) => never): ZodSchema {
  const calls = chain.filter((c) => c.method !== "coerce");
  const [base, ...rest] = calls;
  if (!base || !base.args) fail(`zod schema without a type`);
  let out = baseSchema(base.method, base.args!, fail);
  for (const call of rest) out = modify(out, call, fail);
  return out;
}

function schemaArg(value: unknown, what: string, fail: (what: string) => never): ZodSchema {
  if (value instanceof ZodSchema) return value;
  return fail(`${what} must be a zod schema`);
}

function baseSchema(method: string, args: unknown[], fail: (what: string) => never): ZodSchema {
  const [first] = args;
  switch (method) {
    case "string":
      return new ZodSchema({ type: "string" });
    case "number":
      return new ZodSchema({ type: "number" });
    case "int":
      return new ZodSchema({ type: "integer" });
    case "bigint":
      return new ZodSchema({ type: "integer" });
    case "boolean":
      return new ZodSchema({ type: "boolean" });
    case "null":
      return new ZodSchema({ type: "null" });
    case "any":
    case "unknown":
      return new ZodSchema({});
    case "date":
      return new ZodSchema({ type: "string", format: "date-time" });
    case "email":
    case "url":
    case "uuid":
      return new ZodSchema({ type: "string", format: FORMATS[method] });
    case "literal":
      return new ZodSchema({ const: first });
    case "enum":
      if (!Array.isArray(first) || !first.length || !first.every((v) => typeof v === "string")) fail("z.enum() needs a list of texts written out in the file");
      return new ZodSchema({ type: "string", enum: first });
    case "object":
    case "strictObject":
    case "looseObject": {
      const schema = objectSchema(first, fail);
      if (method === "strictObject") schema.schema.additionalProperties = false;
      return schema;
    }
    case "array":
      return new ZodSchema({ type: "array", items: schemaArg(first, "z.array()'s item", fail).schema });
    case "union":
      if (!Array.isArray(first)) fail("z.union() needs a list of schemas");
      return new ZodSchema({ anyOf: (first as unknown[]).map((s) => schemaArg(s, "each z.union() option", fail).schema) });
    case "discriminatedUnion":
      if (!Array.isArray(args[1])) fail("z.discriminatedUnion() needs a list of schemas");
      return new ZodSchema({ anyOf: (args[1] as unknown[]).map((s) => schemaArg(s, "each z.discriminatedUnion() option", fail).schema) });
    case "record":
      return new ZodSchema({ type: "object", additionalProperties: schemaArg(args[args.length - 1], "z.record()'s value", fail).schema });
    case "optional":
      return new ZodSchema(schemaArg(first, "z.optional()'s argument", fail).schema, true);
    case "nullable":
      return nullable(schemaArg(first, "z.nullable()'s argument", fail));
    default:
      return fail(`z.${method}() is a zod type regressly can't copy yet`);
  }
}

function objectSchema(shape: unknown, fail: (what: string) => never): ZodSchema {
  if (!shape || typeof shape !== "object" || Array.isArray(shape) || shape instanceof ZodSchema) fail("z.object() needs its fields written out in the file");
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, value] of Object.entries(shape as Record<string, unknown>)) {
    const field = schemaArg(value, `field "${key}"`, fail);
    properties[key] = field.schema;
    if (!field.optional) required.push(key);
  }
  return new ZodSchema({ type: "object", properties, ...(required.length ? { required } : {}) });
}

function nullable(s: ZodSchema): ZodSchema {
  const { type, ...rest } = s.schema;
  if (typeof type === "string") return new ZodSchema({ type: [type, "null"], ...rest }, s.optional);
  return new ZodSchema({ anyOf: [s.schema, { type: "null" }] }, s.optional);
}

function modify(s: ZodSchema, call: ZodCall, fail: (what: string) => never): ZodSchema {
  const { method, args = [] } = call;
  const schema = { ...s.schema };
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  const n = args[0];
  const num = (): number => (typeof n === "number" ? n : fail(`.${method}() needs a number written out in the file`));
  const set = (key: string, value: unknown) => new ZodSchema({ ...schema, [key]: value }, s.optional);
  if (NO_SCHEMA.has(method)) return s;
  switch (method) {
    case "describe":
      if (typeof n !== "string") fail(".describe() needs a text written out in the file");
      return set("description", n);
    case "optional":
      return new ZodSchema(schema, true);
    case "nullish":
      return nullable(new ZodSchema(schema, true));
    case "nullable":
      return nullable(s);
    case "default":
      return new ZodSchema({ ...schema, default: n }, true);
    case "array":
      return new ZodSchema({ type: "array", items: schema }, false);
    case "or":
      return new ZodSchema({ anyOf: [schema, schemaArg(n, ".or()'s argument", fail).schema] });
    case "int":
      return set("type", "integer");
    case "email":
    case "url":
    case "uuid":
    case "datetime":
    case "date":
    case "time":
    case "ipv4":
    case "ipv6":
      return set("format", FORMATS[method]);
    case "regex":
      if (!(n instanceof RegexLiteral)) fail(".regex() needs a /regex/ written out in the file");
      return set("pattern", (n as RegexLiteral).source);
    case "strict":
      return set("additionalProperties", false);
    case "passthrough":
      return set("additionalProperties", true);
    case "partial":
      if (type !== "object") break;
      delete schema.required;
      return new ZodSchema(schema, s.optional);
    case "extend": {
      if (type !== "object") break;
      const more = objectSchema(n, fail).schema;
      const required = [...((schema.required as string[]) ?? []).filter((k) => !(k in (more.properties as object))), ...((more.required as string[]) ?? [])];
      const { required: _, ...without } = schema;
      return new ZodSchema({ ...without, properties: { ...(schema.properties as object), ...(more.properties as object) }, ...(required.length ? { required } : {}) }, s.optional);
    }
    case "nonempty":
      return set(type === "array" ? "minItems" : "minLength", 1);
    case "length": {
      const [lo, hi] = type === "array" ? ["minItems", "maxItems"] : ["minLength", "maxLength"];
      return new ZodSchema({ ...schema, [lo]: num(), [hi]: num() }, s.optional);
    }
    case "min":
    case "max":
    case "gte":
    case "lte":
    case "gt":
    case "lt": {
      const low = method === "min" || method === "gte" || method === "gt";
      if (type === "string") return set(low ? "minLength" : "maxLength", num());
      if (type === "array") return set(low ? "minItems" : "maxItems", num());
      if (type === "number" || type === "integer") {
        if (method === "gt") return set("exclusiveMinimum", num());
        if (method === "lt") return set("exclusiveMaximum", num());
        return set(low ? "minimum" : "maximum", num());
      }
      break;
    }
    case "positive":
      return set("exclusiveMinimum", 0);
    case "nonnegative":
      return set("minimum", 0);
    case "negative":
      return set("exclusiveMaximum", 0);
    case "nonpositive":
      return set("maximum", 0);
    case "multipleOf":
    case "step":
      return set("multipleOf", num());
  }
  return fail(`.${method}() is a zod method regressly can't copy yet${type ? ` (on a ${type})` : ""}`);
}

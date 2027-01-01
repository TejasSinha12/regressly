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
    /** Written out with the AI SDK's jsonSchema(), not zod: sent as it is. */
    public plain = false,
    /** Optional only because of `.default()`: an object field the "output" schema (LangChain) still requires. */
    public defaulted = false,
  ) {}
}

/** On an object schema: its fields that may be left out only because they have a default. */
const DEFAULTED = Symbol("defaulted fields");
/** On a schema with .prefault(): its default is for what comes in, and is not in zod's "output" schema, which SDKs send. */
const PREFAULT = Symbol("prefault");

/** A regex literal (`/^\d+$/i`) read from code. */
export class RegexLiteral {
  constructor(
    public source: string,
    public flags: string,
  ) {}
}

const FORMATS: Record<string, string> = { email: "email", url: "uri", uuid: "uuid", datetime: "date-time", date: "date", ipv4: "ipv4", ipv6: "ipv6", duration: "duration", guid: "uuid", uuidv4: "uuid", uuidv6: "uuid", uuidv7: "uuid", httpUrl: "uri", ...Object.fromEntries("nanoid cuid cuid2 ulid xid ksuid base64 base64url emoji jwt cidrv4 cidrv6 e164 hostname hex mac".split(" ").map((name) => [name, name])) };
/** The patterns zod 4's toJSONSchema() puts next to a format (copied from zod 4.6; `time` gets a pattern only). */
const PATTERNS: Record<string, string> = {
  email: "^(?:[A-Za-z0-9_'+\\-]+\\.)*[A-Za-z0-9_'+\\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$",
  uuid: "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$",
  datetime:
    "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z))$",
  date: "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$",
  time: "^(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?$",
  ipv4: "^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$",
  ipv6: "^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$",
  guid: "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$",
  uuidv4: "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$",
  uuidv6: "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-6[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$",
  uuidv7: "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$",
  nanoid: "^[a-zA-Z0-9_-]{21}$",
  cuid: "^[cC][0-9a-z]{6,}$",
  cuid2: "^[0-9a-z]+$",
  ulid: "^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$",
  xid: "^[0-9a-vA-V]{20}$",
  ksuid: "^[A-Za-z0-9]{27}$",
  base64: "^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$",
  base64url: "^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$",
  emoji: "^(?=[\\s\\S]*[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20E3])[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$",
  cidrv4: "^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\\/([0-9]|[1-2][0-9]|3[0-2])$",
  cidrv6: "^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))\\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$",
  e164: "^\\+[1-9]\\d{6,14}$",
  hostname: "^(?=.{1,253}\\.?$)[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\\.[a-zA-Z0-9](?:[-0-9a-zA-Z]{0,61}[0-9a-zA-Z])?)*\\.?$",
  hex: "^[0-9a-fA-F]*$",
  mac: "^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$|^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$",
  duration: "^P(?:(\\d+W)|(?!.*W)(?=\\d|T\\d)(\\d+Y)?(\\d+M)?(\\d+D)?(T(?=\\d)(\\d+H)?(\\d+M)?(\\d+([.,]\\d+)?S)?)?)$",
};
/** Formats that only stand on their own, z.hostname(), and not after z.string(). */
const ALONE = new Set(["hostname", "hex", "mac", "httpUrl", "duration"]);

/** The pattern of .datetime() and .time() with settings, as zod puts it together. */
function timePattern(method: string, { precision, offset, local }: Json): string {
  const minutes = "(?:[01]\\d|2[0-3]):[0-5]\\d";
  const exact = precision === -1 ? minutes : precision === 0 ? `${minutes}:[0-5]\\d` : typeof precision === "number" ? `${minutes}:[0-5]\\d\\.\\d{${precision}}` : undefined;
  const loose = exact ?? `${minutes}(?::[0-5]\\d(?:\\.\\d+)?)?`;
  if (method === "time") return `^${loose}$`;
  const zones = offset ? "Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)" : "Z";
  return `${PATTERNS.date.slice(0, -1)}T(?:${exact ?? `${minutes}:[0-5]\\d(?:\\.\\d+)?`}(?:${zones})${local ? `|${loose}` : ""})$`;
}

/** zod 4 gives every integer the safe-integer range unless the code sets its own limits. */
const SAFE = Number.MAX_SAFE_INTEGER;
/** Methods that change nothing the model sees. */
const NO_SCHEMA = new Set(["trim", "normalize", "overwrite", "toLowerCase", "toUpperCase", "refine", "superRefine", "transform", "brand", "finite", "safe"]);

const NEW_OBJECT = new Set(["strict", "passthrough", "loose", "strip", "catchall", "partial", "required", "extend", "pick", "omit"]);

export function zodToSchema(chain: ZodCall[], fail: (what: string) => never): ZodSchema {
  // z.iso.date() is a text, and z.date() a Date
  const iso = chain[0]?.method === "iso" && !chain[0].args;
  const calls = chain.slice(iso ? 1 : 0).filter((c) => c.method !== "coerce");
  const [base, ...rest] = calls;
  if (!base || !base.args) fail(`zod schema without a type`);
  let out = iso && /^(?:datetime|date|time|duration)$/.test(base.method) ? new ZodSchema(format({}, base.method, base.args!, fail)) : baseSchema(base.method, base.args!, fail);
  for (const call of rest) out = modify(out, call, fail);
  return new ZodSchema(compact(out.schema), out.optional, false, out.defaulted);
}

/** More calls on a zod schema kept in a constant: `const sku = z.string(); ... sku.describe("SKU")`. */
export function zodContinue(start: ZodSchema, chain: ZodCall[], fail: (what: string) => never): ZodSchema {
  if (start.plain) fail("a method called on a jsonSchema() value");
  let out = start;
  for (const call of chain.filter((c) => c.method !== "coerce")) out = modify(out, call, fail);
  return new ZodSchema(compact(out.schema), out.optional, false, out.defaulted);
}

/**
 * zod 4 writes a union of bare types (`anyOf: [{ type: "string" }, { type: "null" }]`) as `type: ["string", "null"]`.
 * A branch with anything more than a type (a limit, a description) keeps the anyOf, as in zod.
 */
function compact(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string | symbol, unknown> = {};
  for (const mark of [DEFAULTED, PREFAULT]) if (mark in schema) out[mark] = (schema as Record<symbol, unknown>)[mark];
  for (const [key, value] of Object.entries(schema)) {
    if (key === "properties" && value && typeof value === "object") out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, compact(v as Record<string, unknown>)]));
    else if (["anyOf", "oneOf", "items"].includes(key) && Array.isArray(value)) out[key] = value.map((v) => compact(v as Record<string, unknown>));
    else if (["items", "additionalItems", "additionalProperties", "propertyNames"].includes(key) && value && typeof value === "object" && !Array.isArray(value)) out[key] = compact(value as Record<string, unknown>);
    else out[key] = value;
  }
  const options = out.anyOf;
  if (!Array.isArray(options) || !options.length || out.type !== undefined) return out;
  const types: string[] = [];
  for (const option of options as Record<string, unknown>[]) {
    const keys = Object.keys(option);
    if (keys.length !== 1 || keys[0] !== "type") return out;
    for (const t of ([] as unknown[]).concat(option.type)) {
      if (typeof t !== "string") return out;
      if (!types.includes(t)) types.push(t);
    }
  }
  const { anyOf: _, ...rest } = out;
  return { ...rest, type: types.length === 1 ? types[0] : types };
}

/**
 * What the Vercel AI SDK adds before it sends a zod schema: every object without its own `additionalProperties`
 * gets `additionalProperties: false` (its addAdditionalPropertiesToJsonSchema). Not done for jsonSchema().
 */
export function closeObjects(schema: Record<string, unknown>): Record<string, unknown> {
  const out = { ...schema };
  const types = ([] as unknown[]).concat(out.type);
  if (types.includes("object")) {
    const extra = out.additionalProperties;
    out.additionalProperties = extra != null && typeof extra === "object" ? closeObjects(extra as Record<string, unknown>) : false;
    if (out.properties && typeof out.properties === "object")
      out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, typeof v === "object" && v ? closeObjects(v as Record<string, unknown>) : v]));
  }
  if (out.items && typeof out.items === "object") out.items = Array.isArray(out.items) ? out.items.map(closeObjects) : closeObjects(out.items as Record<string, unknown>);
  for (const key of ["anyOf", "allOf", "oneOf"]) if (Array.isArray(out[key])) out[key] = (out[key] as Record<string, unknown>[]).map(closeObjects);
  return out;
}

/** How zod's "output" schema for the newer JSON Schema differs in one field: no default of a .prefault(), and several patterns without a type each. */
function outputField(schema: Json): Json {
  const out = { ...schema };
  if (PREFAULT in schema) delete out.default;
  if (out.type === "string" && Array.isArray(out.allOf)) out.allOf = (out.allOf as Json[]).map(({ type: _, ...part }) => part);
  return out;
}

/** zod's "output" schema: a field with a default always has a value once it is parsed, so it is required. */
export function outputSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out = outputField(Array.isArray(schema.items) ? newerTuple(schema) : schema);
  const defaulted = ((schema as Record<symbol, unknown>)[DEFAULTED] as string[] | undefined) ?? [];
  const inner = (v: unknown) => (isMap(v) ? outputSchema(v) : v);
  if (isMap(out.properties)) {
    const required = new Set([...((out.required as string[]) ?? []), ...defaulted]);
    if (required.size) out.required = Object.keys(out.properties).filter((k) => required.has(k));
    out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, inner(v)]));
  }
  for (const key of ["items", "additionalProperties"]) if (key in out) out[key] = inner(out[key]);
  for (const key of ["anyOf", "allOf", "oneOf"]) if (Array.isArray(out[key])) out[key] = (out[key] as unknown[]).map(inner);
  // closeObjects() knows the older tuple only
  if (Array.isArray(out.prefixItems)) out.prefixItems = (out.prefixItems as Json[]).map((item) => closeObjects(outputSchema(item)));
  return out;
}

/**
 * What LangChain JS sends for a zod schema: zod's "output" schema with every object made strict. A field with a
 * default is required (it always has a value once parsed), and every object is closed, loose ones too.
 */
export function langchainSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out = outputField(Array.isArray(schema.items) ? newerTuple(schema) : schema);
  const types = ([] as unknown[]).concat(out.type);
  if (types.includes("object") && out.properties && typeof out.properties === "object") {
    const defaulted = ((schema as Record<symbol, unknown>)[DEFAULTED] as string[] | undefined) ?? [];
    const required = new Set([...((out.required as string[]) ?? []), ...defaulted]);
    const keys = Object.keys(out.properties);
    if (required.size) out.required = keys.filter((k) => required.has(k));
    out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, langchainSchema(v as Record<string, unknown>)]));
    out.additionalProperties = false;
  } else if (types.includes("object") && out.additionalProperties && typeof out.additionalProperties === "object") {
    out.additionalProperties = langchainSchema(out.additionalProperties as Record<string, unknown>);
  }
  if (isMap(out.$defs)) out.$defs = Object.fromEntries(Object.entries(out.$defs).map(([k, v]) => [k, langchainSchema(v as Record<string, unknown>)]));
  if (out.items && typeof out.items === "object" && !Array.isArray(out.items)) out.items = langchainSchema(out.items as Record<string, unknown>);
  for (const key of ["anyOf", "allOf", "oneOf", "prefixItems"]) if (Array.isArray(out[key])) out[key] = (out[key] as Record<string, unknown>[]).map(langchainSchema);
  return out;
}

/** Limits and formats the OpenAI Agents SDK's own zod converter leaves out (it keeps only types, enums and consts). */
const AGENTS_DROPPED = ["minLength", "maxLength", "pattern", "format", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minItems", "maxItems", "default", "propertyNames", "allOf", "readOnly", "contentEncoding"];

type Json = Record<string, unknown>;
const isMap = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const acceptsNull = (s: Json): boolean =>
  ([] as unknown[]).concat(s.type).includes("null") || (Array.isArray(s.anyOf) && (s.anyOf as Json[]).some(acceptsNull));

/**
 * What the OpenAI Agents SDK (JS) sends for a zod schema in tool({ name, parameters }). Its tools are always strict,
 * and it takes one of two routes, checked against real @openai/agents 0.23 output:
 * - openai's zod helper, when every optional field is also nullable and there are no records, loose objects, base64 or
 *   texts with two patterns: zod's
 *   own schema with every field required, every object closed, and oneOf written as anyOf;
 * - otherwise its own converter, for the whole tool: types, enums, consts and descriptions only (no limits, formats or
 *   defaults; integers become numbers), every field required, optional ones as anyOf [schema, null].
 */
export function agentsSchema(schema: Json): Json {
  return needsAgentsFallback(schema) ? agentsFallback(schema) : agentsStrict(schema);
}

function needsAgentsFallback(schema: Json): boolean {
  const props = isMap(schema.properties) ? (schema.properties as Record<string, Json>) : undefined;
  if (([] as unknown[]).concat(schema.type).includes("object")) {
    if (!props || isMap(schema.additionalProperties)) return true; // a record, or a loose object
    const required = new Set([...((schema.required as string[]) ?? []), ...(((schema as Record<symbol, unknown>)[DEFAULTED] as string[]) ?? [])]);
    if (Object.entries(props).some(([k, v]) => !required.has(k) && !acceptsNull(v))) return true; // .optional() without .nullable()
  }
  // OpenAI's strict mode has no allOf (two patterns on one text), no contentEncoding (base64) and no tuples
  if ("allOf" in schema || "contentEncoding" in schema || Array.isArray(schema.items)) return true;
  const children = [...Object.values(props ?? {}), ...(isMap(schema.items) ? [schema.items] : []), ...["anyOf", "oneOf", "allOf"].flatMap((k) => (Array.isArray(schema[k]) ? (schema[k] as Json[]) : []))];
  return children.some(needsAgentsFallback);
}

/** zod's schema made strict the way openai's helper does: every field required, objects closed, oneOf as anyOf. */
function agentsStrict(schema: Json): Json {
  const out: Json = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "properties" && isMap(value)) out.properties = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, agentsStrict(v as Json)]));
    else if (key === "items" && isMap(value)) out.items = agentsStrict(value);
    else if ((key === "anyOf" || key === "oneOf") && Array.isArray(value)) out.anyOf = (value as Json[]).map(agentsStrict);
    else if (key === "default" && PREFAULT in schema) continue;
    else out[key] = value;
  }
  if (isMap(out.properties)) {
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  }
  return out;
}

/** The Agents SDK's own converter (zodJsonSchemaCompat), used when openai's helper refuses the schema. */
function agentsFallback(schema: Json): Json {
  const out: Json = {};
  for (const [key, value] of Object.entries(schema)) {
    // the limits of a tuple stay, unlike those of a list
    const tuple = Array.isArray(schema.items);
    if (key === "additionalItems" || (AGENTS_DROPPED.includes(key) && !(tuple && /^(?:min|max)Items$/.test(key)))) continue;
    if (key === "type" && Array.isArray(value)) out.anyOf = value.map((t) => ({ type: t === "integer" ? "number" : t }));
    else if (key === "type") out.type = value === "integer" ? "number" : value;
    else if ((key === "anyOf" || key === "oneOf") && Array.isArray(value)) out.anyOf = (value as Json[]).map(agentsFallback);
    else if (key === "items" && Array.isArray(value)) out.items = (value as Json[]).map(agentsFallback);
    else if (key === "items" && isMap(value)) out.items = agentsFallback(value);
    else if (key === "additionalProperties" && isMap(value) && !isMap(schema.properties)) out.additionalProperties = agentsFallback(value);
    else if (key === "properties" || key === "required" || key === "additionalProperties") continue;
    else out[key] = value;
  }
  if (isMap(schema.properties)) {
    const required = new Set([...((schema.required as string[]) ?? []), ...(((schema as Record<symbol, unknown>)[DEFAULTED] as string[]) ?? [])]);
    out.properties = Object.fromEntries(
      Object.entries(schema.properties as Record<string, Json>).map(([k, v]) => {
        const field = agentsFallback(v);
        if (required.has(k) || acceptsNull(field)) return [k, field];
        // an optional field becomes nullable and required; its description is copied onto the wrapper
        return [k, { ...(field.description !== undefined ? { description: field.description } : {}), anyOf: [field, { type: "null" }] }];
      }),
    );
    out.required = Object.keys(schema.properties);
    out.additionalProperties = false;
  }
  return out;
}

/** JSON Schema keywords the OpenAI Agents SDK can't make strict: a tool using one throws when it's made. */
const AGENTS_UNSUPPORTED = ["$dynamicRef", "$recursiveRef", "additionalItems", "allOf", "contains", "contentSchema", "dependencies", "dependentRequired", "dependentSchemas", "else", "if", "maxContains", "minContains", "not", "oneOf", "patternProperties", "prefixItems", "propertyNames", "then", "unevaluatedItems", "unevaluatedProperties"];

/** Whether a JSON Schema lets null through, as the Agents SDK decides it ("unknown" when it can't tell). */
function agentsNullability(schema: Json): "allows" | "disallows" | "unknown" {
  if ("type" in schema) {
    if (typeof schema.type !== "string" && !Array.isArray(schema.type)) return "unknown";
    if (schema.type !== "null" && !(Array.isArray(schema.type) && schema.type.includes("null"))) return "disallows";
  }
  if ("enum" in schema) {
    if (!Array.isArray(schema.enum)) return "unknown";
    if (!schema.enum.includes(null)) return "disallows";
  }
  if ("const" in schema && schema.const !== null) return "disallows";
  if ("anyOf" in schema) {
    if (!Array.isArray(schema.anyOf)) return "unknown";
    const each = (schema.anyOf as unknown[]).map((s) => (isMap(s) ? agentsNullability(s) : "unknown"));
    if (each.includes("allows")) return "allows";
    return each.every((n) => n === "disallows") ? "disallows" : "unknown";
  }
  if (!("type" in schema) && isMap(schema.properties)) return "disallows";
  return "allows";
}

/**
 * What the OpenAI Agents SDK sends for parameters written as plain JSON Schema in a strict tool (the default): every
 * object with properties is closed and requires all of them, and an optional field that doesn't allow null becomes
 * anyOf [field, null]. Limits and formats stay. Checked against real @openai/agents 0.23 output. Keywords it can't
 * make strict, and $ref, are refused by name.
 */
export function agentsPlainSchema(schema: Json, fail: (what: string) => never, root = true): Json {
  for (const key of AGENTS_UNSUPPORTED) if (key in schema) fail(`a strict OpenAI Agents SDK tool using "${key}" (the Agents SDK refuses it; set strict: false to send it as written)`);
  if ("$ref" in schema || "$defs" in schema || "definitions" in schema) fail("a strict OpenAI Agents SDK tool using $ref, which regressly can't copy yet");
  const out: Json = { ...schema };
  const props = isMap(out.properties) ? (out.properties as Record<string, unknown>) : undefined;
  if (out.type === undefined && (props || "additionalProperties" in out) && out.additionalProperties !== false) fail("a strict OpenAI Agents SDK tool with an open object that has no type (the Agents SDK refuses it)");
  if (!root && out.type === undefined && props) out.type = "object";
  const types = ([] as unknown[]).concat(out.type);
  if (props && (out.type === undefined || types.includes("object"))) {
    const required = new Set(Array.isArray(schema.required) ? (schema.required as unknown[]).map(String) : []);
    out.properties = Object.fromEntries(
      Object.entries(props).map(([k, v]) => {
        if (!isMap(v)) return [k, v];
        const field = agentsPlainSchema(v, fail, false);
        if (required.has(k) || agentsNullability(v) !== "disallows") return [k, field];
        return [k, { ...(typeof field.description === "string" ? { description: field.description } : {}), anyOf: [field, { type: "null" }] }];
      }),
    );
    out.required = Object.keys(props);
    out.additionalProperties = false;
  }
  if (Array.isArray(out.anyOf)) out.anyOf = (out.anyOf as unknown[]).map((s) => (isMap(s) ? agentsPlainSchema(s, fail, false) : s));
  if (isMap(out.items)) out.items = agentsPlainSchema(out.items, fail, false);
  else if (Array.isArray(out.items)) out.items = (out.items as unknown[]).map((s) => (isMap(s) ? agentsPlainSchema(s, fail, false) : s));
  return out;
}

/** A string format: `.email()`, `z.uuid()`. Besides an error message only the settings of times are known, as any other changes zod's pattern. */
function format(schema: Record<string, unknown>, method: string, args: unknown[], fail: (what: string) => never): Record<string, unknown> {
  const isTime = method === "datetime" || method === "time";
  let settings: Json = {};
  for (const arg of args) {
    if (typeof arg === "string") continue;
    if (!isMap(arg) || !Object.keys(arg).every((k) => k === "message" || k === "error" || (isTime && /^(?:precision|offset|local)$/.test(k)))) return fail(`.${method}() with options regressly can't copy yet (only an error message)`);
    settings = arg;
  }
  const { format: _, ...rest } = schema;
  // a time without a zone, or without seconds, is not what JSON Schema calls a date-time
  const name = settings.local || settings.precision === -1 ? undefined : FORMATS[method];
  const out = { ...rest, type: "string", ...(name ? { format: name } : {}), ...(/^base64/.test(method) ? { contentEncoding: method } : {}) };
  const pattern = isTime ? timePattern(method, settings) : PATTERNS[method];
  return pattern ? withPattern(out, pattern) : out;
}

/** One more pattern a text must fit. zod writes several of them as allOf. */
function withPattern(schema: Record<string, unknown>, pattern: string): Record<string, unknown> {
  const { pattern: had, allOf, ...rest } = schema;
  const each = (p: unknown) => ({ type: "string", pattern: p });
  if (Array.isArray(allOf)) return { ...rest, allOf: [...allOf, each(pattern)] };
  return had === undefined ? { ...rest, pattern } : { ...rest, allOf: [each(had), each(pattern)] };
}

/** A rule for a text that zod writes as a pattern, and names in "format": .startsWith("x") is ^x.* */
function textRule(schema: Record<string, unknown>, name: string | undefined, pattern: string): Record<string, unknown> {
  const { format: _, ...rest } = schema;
  return withPattern({ ...rest, ...(name ? { format: name } : {}) }, pattern);
}

/** z.tuple([a, b], rest): any number of items more, all of one kind. */
function withRest({ maxItems: _, ...tuple }: Json, rest: ZodSchema): ZodSchema {
  return new ZodSchema({ ...tuple, additionalItems: rest.schema });
}

/** A tuple as the newer JSON Schema has it: prefixItems, and items for the rest. */
function newerTuple({ items, additionalItems, ...schema }: Json): Json {
  return { ...schema, prefixItems: items, items: additionalItems };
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
      return new ZodSchema({ type: "integer", minimum: -SAFE, maximum: SAFE });
    case "bigint":
    case "date":
      return fail(`z.${method}() has no JSON Schema form (zod's toJSONSchema() refuses it, so the app can't send this tool either)`);
    case "int32":
      return new ZodSchema({ type: "integer", minimum: -2147483648, maximum: 2147483647 });
    case "uint32":
      return new ZodSchema({ type: "integer", minimum: 0, maximum: 4294967295 });
    case "float32":
      return new ZodSchema({ type: "number", minimum: -3.4028234663852886e38, maximum: 3.4028234663852886e38 });
    case "float64":
      return new ZodSchema({ type: "number", minimum: -Number.MAX_VALUE, maximum: Number.MAX_VALUE });
    case "never":
      return new ZodSchema({ not: {} });
    case "boolean":
      return new ZodSchema({ type: "boolean" });
    case "null":
      return new ZodSchema({ type: "null" });
    case "any":
    case "unknown":
      return new ZodSchema({});
    case "literal": {
      if (Array.isArray(first) && first.length > 1 && first.every((v) => v === null || ["string", "number", "boolean"].includes(typeof v))) return new ZodSchema(listOf(first));
      const type = first === null ? "null" : typeof first;
      if (!["string", "number", "boolean", "null"].includes(type)) fail("z.literal() needs a text, number, true/false or null written out in the file");
      return new ZodSchema({ type, const: first });
    }
    case "enum":
    case "nativeEnum": {
      const values = isMap(first) ? Object.values(first) : first;
      if (!Array.isArray(values) || !values.length || !values.every((v) => typeof v === "string" || typeof v === "number")) return fail(`z.${method}() needs a list of texts written out in the file`);
      return new ZodSchema(listOf(values));
    }
    case "object":
    case "strictObject":
    case "looseObject": {
      const schema = objectSchema(first, fail);
      if (method === "strictObject") schema.schema.additionalProperties = false;
      if (method === "looseObject") schema.schema.additionalProperties = {};
      return schema;
    }
    case "lazy":
      return schemaArg(first, "z.lazy()'s function must return a schema; it", fail);
    case "array":
      return new ZodSchema({ type: "array", items: schemaArg(first, "z.array()'s item", fail).schema });
    case "tuple": {
      if (!Array.isArray(first)) return fail("z.tuple() needs a list of schemas");
      const items = first.map((s) => schemaArg(s, "each z.tuple() item", fail));
      // items at the end that may be left out
      let least = items.length;
      while (least && (items[least - 1].optional || items[least - 1].defaulted)) least--;
      const tuple = { type: "array", items: items.map((s) => s.schema), additionalItems: false, ...(least ? { minItems: least } : {}), maxItems: items.length };
      return args[1] instanceof ZodSchema ? withRest(tuple, args[1]) : new ZodSchema(tuple);
    }
    case "union":
      if (!Array.isArray(first)) fail("z.union() needs a list of schemas");
      return new ZodSchema({ anyOf: (first as unknown[]).map((s) => schemaArg(s, "each z.union() option", fail).schema) });
    case "xor":
      if (!Array.isArray(first)) fail("z.xor() needs a list of schemas");
      return new ZodSchema({ oneOf: (first as unknown[]).map((s) => schemaArg(s, "each z.xor() option", fail).schema) });
    case "preprocess":
      // z.preprocess((value) => ..., schema): the model is asked for the schema
      return schemaArg(args[0], "z.preprocess()'s schema", fail);
    case "discriminatedUnion":
      if (!Array.isArray(args[1])) fail("z.discriminatedUnion() needs a list of schemas");
      // zod writes these as oneOf: exactly one option matches
      return new ZodSchema({ oneOf: (args[1] as unknown[]).map((s) => schemaArg(s, "each z.discriminatedUnion() option", fail).schema) });
    case "partialRecord":
    case "record": {
      const value = schemaArg(args[args.length - 1], "z.record()'s value", fail).schema;
      if (args.length < 2) return new ZodSchema({ type: "object", additionalProperties: value });
      // zod 4: the key schema becomes propertyNames, and a record keyed by an enum needs every key
      const key = schemaArg(first, "z.record()'s key", fail).schema;
      const required = Array.isArray(key.enum) && method === "record" ? { required: key.enum.map(String) } : {};
      return new ZodSchema({ type: "object", propertyNames: key, additionalProperties: value, ...required });
    }
    case "intersection": {
      const [a, b] = [0, 1].map((k) => schemaArg(args[k], "each side of z.intersection()", fail));
      if (a.schema.type !== "object" || b.schema.type !== "object") fail("z.intersection() of something that isn't two objects");
      return intersection(a, b, fail);
    }
    case "optional":
      return new ZodSchema(schemaArg(first, "z.optional()'s argument", fail).schema, true);
    case "nullable":
      return nullable(schemaArg(first, "z.nullable()'s argument", fail));
    default:
      if (method in FORMATS && !/^(?:datetime|duration)$/.test(method)) return new ZodSchema(format({}, method, args, fail));
      return fail(`z.${method}() is a zod type regressly can't copy yet`);
  }
}

/** One of these values: with their type when they all have the same one. */
function listOf(values: unknown[]): Json {
  const types = new Set(values.map((v) => (v === null ? "null" : typeof v)));
  return { ...(types.size === 1 ? { type: [...types][0] } : {}), enum: values };
}

/** The fields of a zod object, as its `.shape` gives them. */
export function zodFields(object: ZodSchema, fail: (what: string) => never): Record<string, ZodSchema> {
  const { properties, required } = object.schema as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
  if (object.schema.type !== "object" || !properties) return fail(".shape of something that isn't a z.object()");
  const defaulted = ((object.schema as Record<symbol, unknown>)[DEFAULTED] as string[] | undefined) ?? [];
  return Object.fromEntries(Object.entries(properties).map(([key, schema]) => [key, new ZodSchema(schema, !required?.includes(key), false, defaulted.includes(key))]));
}

function objectSchema(shape: unknown, fail: (what: string) => never): ZodSchema {
  if (!shape || typeof shape !== "object" || Array.isArray(shape) || shape instanceof ZodSchema) fail("z.object() needs its fields written out in the file");
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const defaulted: string[] = [];
  for (const [key, value] of Object.entries(shape as Record<string, unknown>)) {
    const field = schemaArg(value, `field "${key}"`, fail);
    properties[key] = field.schema;
    if (!field.optional) required.push(key);
    else if (field.defaulted) defaulted.push(key);
  }
  const schema: Record<string | symbol, unknown> = { type: "object", properties, ...(required.length ? { required } : {}) };
  if (defaulted.length) schema[DEFAULTED] = defaulted;
  return new ZodSchema(schema);
}

/** zod writes `.nullable()` as anyOf [schema, null]; compact() turns a bare type into `type: [t, "null"]`, as zod does. */
function nullable(s: ZodSchema): ZodSchema {
  return new ZodSchema({ anyOf: [s.schema, { type: "null" }] }, s.optional, false, s.defaulted);
}

function modify(s: ZodSchema, call: ZodCall, fail: (what: string) => never): ZodSchema {
  const { method, args = [] } = call;
  const schema = { ...s.schema };
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  // zod makes a new object for each of these, and a description or other notes given before them are gone
  if (type === "object" && NEW_OBJECT.has(method)) for (const key of Object.keys(schema)) if (!["type", "properties", "required", "additionalProperties"].includes(key)) delete schema[key];
  const n = args[0];
  const num = (): number => (typeof n === "number" ? n : fail(`.${method}() needs a number written out in the file`));
  const changed = (to: Record<string, unknown>) => new ZodSchema(to, s.optional, false, s.defaulted);
  const set = (key: string, value: unknown) => new ZodSchema({ ...schema, [key]: value }, s.optional, false, s.defaulted);
  if (NO_SCHEMA.has(method)) return s;
  switch (method) {
    case "describe":
      if (typeof n !== "string") fail(".describe() needs a text written out in the file");
      return set("description", n);
    case "meta": {
      // its keys stand in the JSON Schema as they are; "$schema" only names the dialect
      if (!isMap(n)) return fail(".meta() needs its notes written out in the file");
      const { $schema, id, ...notes } = n;
      if (id !== undefined) fail(".meta() with an id, which moves the schema into $defs");
      return new ZodSchema({ ...schema, ...plainJson(notes) }, s.optional, false, s.defaulted);
    }
    case "readonly":
      return set("readOnly", true);
    case "catch":
      // what an answer that doesn't fit becomes; zod notes it as the default, and the field stays required
      return set("default", n);
    case "prefault":
      return new ZodSchema({ ...schema, default: n, [PREFAULT]: true } as Json, true, false, true);
    case "optional":
      return new ZodSchema(schema, true);
    case "nullish":
      return nullable(new ZodSchema(schema, true));
    case "nullable":
      return nullable(s);
    case "default":
      return new ZodSchema({ default: n, ...schema, ...(schema.default !== undefined ? { default: n } : {}) }, true, false, true);
    case "array":
      return new ZodSchema({ type: "array", items: schema }, false);
    case "rest":
      if (!Array.isArray(schema.items)) break;
      return withRest(schema, schemaArg(n, ".rest()'s argument", fail));
    case "or":
      return new ZodSchema({ anyOf: [schema, schemaArg(n, ".or()'s argument", fail).schema] });
    case "int": {
      const low = "minimum" in schema || "exclusiveMinimum" in schema ? {} : { minimum: -SAFE };
      const high = "maximum" in schema || "exclusiveMaximum" in schema ? {} : { maximum: SAFE };
      return new ZodSchema({ ...schema, type: "integer", ...low, ...high }, s.optional, false, s.defaulted);
    }
    case "regex":
      if (!(n instanceof RegexLiteral)) fail(".regex() needs a /regex/ written out in the file");
      return changed(textRule(schema, undefined, (n as RegexLiteral).source));
    case "startsWith":
    case "endsWith":
    case "includes": {
      if (typeof n !== "string") return fail(`.${method}() needs a text written out in the file`);
      const text = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const from = isMap(args[1]) && typeof args[1].position === "number" ? `^.{${args[1].position},}` : "";
      return changed(method === "startsWith" ? textRule(schema, "starts_with", `^${text}.*`) : method === "endsWith" ? textRule(schema, "ends_with", `.*${text}$`) : textRule(schema, "includes", from + text));
    }
    case "lowercase":
      return changed(textRule(schema, "lowercase", "^[^A-Z]*$"));
    case "uppercase":
      return changed(textRule(schema, "uppercase", "^[^a-z]*$"));
    case "strict":
      return set("additionalProperties", false);
    case "passthrough":
      return set("additionalProperties", {});
    case "partial": {
      if (type !== "object") break;
      // .partial({ a: true }) makes only those fields optional
      if (n !== undefined && (!n || typeof n !== "object" || Array.isArray(n) || n instanceof ZodSchema)) fail(".partial() needs its fields written out in the file, like { name: true }");
      const which = n === undefined ? undefined : Object.keys(n as object).filter((k) => (n as Record<string, unknown>)[k] === true);
      const keep = (list: unknown) => (which ? ((list as string[] | undefined) ?? []).filter((k) => !which.includes(k)) : []);
      const required = keep(schema.required);
      const defaulted = keep((schema as Record<symbol, unknown>)[DEFAULTED]);
      delete schema.required;
      delete (schema as Record<symbol, unknown>)[DEFAULTED];
      if (required.length) schema.required = required;
      if (defaulted.length) (schema as Record<symbol, unknown>)[DEFAULTED] = defaulted;
      return new ZodSchema(schema, s.optional, false, s.defaulted);
    }
    case "extend": {
      if (type !== "object") break;
      const more = objectSchema(n, fail).schema;
      const required = [...((schema.required as string[]) ?? []).filter((k) => !(k in (more.properties as object))), ...((more.required as string[]) ?? [])];
      const defaulted = [...(((schema as Record<symbol, unknown>)[DEFAULTED] as string[]) ?? []).filter((k) => !(k in (more.properties as object))), ...(((more as Record<symbol, unknown>)[DEFAULTED] as string[]) ?? [])];
      const { required: _, [DEFAULTED]: __, ...without } = schema as Record<string | symbol, unknown>;
      const out: Record<string | symbol, unknown> = { ...without, properties: { ...(schema.properties as object), ...(more.properties as object) }, ...(required.length ? { required } : {}) };
      if (defaulted.length) out[DEFAULTED] = defaulted;
      return new ZodSchema(out, s.optional, false, s.defaulted);
    }
    case "safeExtend":
      return modify(s, { method: "extend", args }, fail);
    case "merge":
    case "and": {
      const other = schemaArg(n, `.${method}()'s argument`, fail);
      if (type !== "object" || other.schema.type !== "object") break;
      return method === "merge" ? merged(s, other, fail) : intersection(s, other, fail);
    }
    case "pick":
    case "omit":
    case "required": {
      if (type !== "object") break;
      if (n === undefined ? method !== "required" : !isMap(n) || n instanceof ZodSchema) fail(`.${method}() needs its fields written out in the file, like { name: true }`);
      const named = n === undefined ? Object.keys(schema.properties as object) : Object.keys(n as object).filter((k) => (n as Json)[k] === true);
      const unknown = named.find((k) => !(k in (schema.properties as object)));
      if (unknown) fail(`.${method}() of "${unknown}", which the object doesn't have (zod refuses it)`);
      const fields = Object.entries(zodFields(s, fail)).filter(([k]) => method === "required" || named.includes(k) === (method === "pick"));
      const all = fields.map(([k, field]) => [k, method === "required" && named.includes(k) ? new ZodSchema(field.schema) : field]);
      return changed(withFields(schema, objectSchema(Object.fromEntries(all), fail).schema));
    }
    case "exclude":
    case "extract": {
      if (!Array.isArray(schema.enum)) break;
      const all = schema.enum;
      if (!Array.isArray(n) || n.some((v) => !all.includes(v))) return fail(`.${method}() needs a list of values of the enum written out in the file`);
      // like the object methods, a new enum without the old one's notes
      return new ZodSchema(listOf(all.filter((v) => n.includes(v) === (method === "extract"))));
    }
    case "keyof":
      if (type !== "object") break;
      return new ZodSchema({ type: "string", enum: Object.keys(schema.properties as object) });
    case "loose":
      if (type !== "object") break;
      return set("additionalProperties", {});
    case "strip": {
      if (type !== "object") break;
      const { additionalProperties: _, ...rest } = schema as Record<string | symbol, unknown>;
      return changed(rest as Json);
    }
    case "catchall":
      if (type !== "object") break;
      return set("additionalProperties", schemaArg(n, ".catchall()'s argument", fail).schema);
    case "nonempty":
      return set(type === "array" ? "minItems" : "minLength", 1);
    case "length": {
      const [lo, hi] = type === "array" ? ["minItems", "maxItems"] : ["minLength", "maxLength"];
      return new ZodSchema({ ...schema, [lo]: num(), [hi]: num() }, s.optional, false, s.defaulted);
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
        if (method === "gt") return bound(s, "exclusiveMinimum", num());
        if (method === "lt") return bound(s, "exclusiveMaximum", num());
        return bound(s, low ? "minimum" : "maximum", num());
      }
      break;
    }
    case "positive":
      return bound(s, "exclusiveMinimum", 0);
    case "nonnegative":
      return bound(s, "minimum", 0);
    case "negative":
      return bound(s, "exclusiveMaximum", 0);
    case "nonpositive":
      return bound(s, "maximum", 0);
    case "multipleOf":
    case "step":
      return set("multipleOf", num());
  }
  if (type === "string" && (method in FORMATS || method === "time") && !ALONE.has(method)) return changed(format(schema, method, args, fail));
  return fail(`.${method}() is a zod method regressly can't copy yet${type ? ` (on a ${type})` : ""}`);
}

/** An object schema with other fields: its rule for unknown keys stays as it was. */
function withFields(schema: Json, fields: Json): Json {
  const { properties: _, required: __, [DEFAULTED]: ___, ...rest } = schema as Record<string | symbol, unknown>;
  return { ...(rest as Json), ...fields };
}

/** a.merge(b): the fields of both, those of b first, and b's rule for unknown keys. */
function merged(a: ZodSchema, b: ZodSchema, fail: (what: string) => never): ZodSchema {
  const fields = objectSchema({ ...zodFields(a, fail), ...zodFields(b, fail) }, fail).schema;
  return new ZodSchema({ ...fields, ...("additionalProperties" in b.schema ? { additionalProperties: b.schema.additionalProperties } : {}) });
}

/** a.and(b): zod 4.6 writes two plain objects as one. With a field in both, or more than fields in one, it writes an allOf. */
function intersection(a: ZodSchema, b: ZodSchema, fail: (what: string) => never): ZodSchema {
  const [left, right] = [zodFields(a, fail), zodFields(b, fail)];
  const more = [a, b].some(({ schema }) => Object.keys(schema).some((k) => !["type", "properties", "required"].includes(k)));
  if (more || Object.keys(left).some((k) => k in right)) fail("two zod objects joined with .and() that share a field or have more than fields");
  return new ZodSchema(objectSchema({ ...left, ...right }, fail).schema);
}

/** A number limit. It replaces the other kind on the same side (`.gt(0)` on an int drops the safe-integer minimum). */
function bound(s: ZodSchema, key: string, value: number): ZodSchema {
  const other: Record<string, string> = { minimum: "exclusiveMinimum", exclusiveMinimum: "minimum", maximum: "exclusiveMaximum", exclusiveMaximum: "maximum" };
  const { [other[key]]: _, ...rest } = s.schema;
  return new ZodSchema({ ...rest, [key]: value }, s.optional, false, s.defaulted);
}

/** A schema without regressly's own markers (like the list of fields with a default): only what is sent. */
export function plainJson(schema: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(schema));
}

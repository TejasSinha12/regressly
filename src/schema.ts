import { isIPv4, isIPv6 } from "node:net";

/**
 * A small JSON Schema checker for the `json-schema` check. It covers the parts apps use to describe a model's JSON
 * answer, and all that Pydantic and zod write for one: type, properties, required, additionalProperties, items,
 * prefixItems and additionalItems, enum, const, lengths, ranges, pattern, format, $ref to $defs, anyOf, oneOf, allOf, and if with then and else.
 * Errors name the place in the answer, e.g. `$.items[2].price must be a number`.
 */

export type Schema = Record<string, unknown>;

export class SchemaError extends Error {}

const TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"];
const KEYWORDS = new Set([
  "type", "properties", "required", "additionalProperties", "items", "enum", "const", "minLength", "maxLength",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minItems", "maxItems", "pattern",
  "multipleOf", "uniqueItems", "minProperties", "maxProperties", "dependentRequired", "dependentSchemas", "dependencies", "patternProperties", "not", "if", "then", "else", "contains", "minContains", "maxContains", "prefixItems", "additionalItems", "propertyNames", "format", "$ref", "$defs", "definitions", "anyOf", "oneOf", "allOf",
  // accepted and ignored, so schemas copied from an app still load. A discriminator (Pydantic) only repeats what oneOf says
  "$schema", "$id", "$comment", "title", "description", "default", "examples", "deprecated", "readOnly", "writeOnly", "discriminator", "contentEncoding", "contentMediaType", "contentSchema",
]);

/** What may follow the "https:" of an address. Letters such as é are let through, as every browser and client does. */
function isUriText(text: string): boolean {
  if (/[\\"<>{}^`|]/.test(text) || /%(?![\da-f]{2})/i.test(text)) return false;
  const [, host, rest] = /^(?:\/\/([^/?#]*))?(.*)$/s.exec(text)!;
  if (/[[\]]/.test(rest.replace(/[?#].*$/s, "")) || rest.split("#").length > 2) return false;
  if (host === undefined) return true;
  const m = /^(?:[^@[\]]*@)?(?:\[([^\]]+)\]|[^@:[\]]*)(?::\d*)?$/.exec(host);
  return !!m && (m[1] === undefined || isIPv6(m[1]) || /^v[\da-f]+\./i.test(m[1]));
}

/** An address as mail servers take it: dots only between parts, a domain of proper labels. A name without a dot, joe@example, is not one in an answer. */
function isEmail(text: string): boolean {
  const m = /^(?:[\p{L}\p{N}!#$%&'*+/=?^_`{|}~-]+(?:\.[\p{L}\p{N}!#$%&'*+/=?^_`{|}~-]+)*|"(?:[\x20\x21\x23-\x5b\x5d-\x7e]|\\[\x20-\x7e])*")@(.+)$/u.exec(text);
  if (!m) return false;
  const address = /^\[(?:(ipv6:)(.+)|(.+))\]$/i.exec(m[1]);
  if (address) return address[1] ? isIPv6(address[2]) : isIPv4(address[3]);
  return /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u.test(m[1]);
}

/** A real calendar day, so 2026-02-30 is not a date. */
function isDate(text: string): boolean {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text);
  if (!m) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
}
// the time zone may be left out: Pydantic takes such a datetime, and so do most date parsers
function isTime(text: string): boolean {
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d|60)(?:\.\d+)?)?(?:z|([+-])([01]\d|2[0-3]):?([0-5]\d))?$/i.exec(text);
  if (!m) return false;
  // a leap second comes at the end of a day in UTC
  const minutes = Number(m[1]) * 60 + Number(m[2]) - (m[4] ? Number(`${m[4]}1`) * (Number(m[5]) * 60 + Number(m[6])) : 0);
  return m[3] !== "60" || (minutes + 1440) % 1440 === 1439;
}

const FORMATS: Record<string, (text: string) => boolean> = {
  date: isDate,
  time: isTime,
  "date-time": (text) => /^.{10}[T ]/i.test(text) && isDate(text.slice(0, 10)) && isTime(text.slice(11)),
  duration: (text) => /^P(?:\d+W|(?=.)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?)$/.test(text),
  email: isEmail,
  hostname: (text) => text.length <= 253 && /^[a-z\d]([a-z\d-]{0,61}[a-z\d])?(\.[a-z\d]([a-z\d-]{0,61}[a-z\d])?)*$/i.test(text),
  uri: (text) => /^[a-z][a-z\d+.-]*:\S+$/i.test(text) && isUriText(text.slice(text.indexOf(":") + 1)),
  uuid: (text) => /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(text),
  ipv4: isIPv4,
  // node takes fe80::1%eth0 too, which names a network card of one computer
  ipv6: (text) => !text.includes("%") && isIPv6(text),
  // what zod 4 and Pydantic write besides JSON Schema's own
  "uri-reference": (text) => !/\s/.test(text) && isUriText(text.replace(/^[a-z][a-z\d+.-]*:/i, "")),
  e164: (text) => /^\+[1-9]\d{6,14}$/.test(text),
  base64: (text) => text.length % 4 === 0 && /^[A-Za-z\d+/]*={0,2}$/.test(text),
  base64url: (text) => /^[\w-]*={0,2}$/.test(text),
  cidrv4: (text) => isNetwork(text, isIPv4, 32),
  cidrv6: (text) => isNetwork(text, isIPv6, 128),
  regex: isRegex,
  jwt: (text) => isJwt(text),
  uuid4: (text) => /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(text),
};
/** Names zod gives a pattern of its own: .startsWith("x") is format "starts_with" with the pattern ^x.*, which is what is checked. */
const BY_PATTERN = new Set(["starts_with", "ends_with", "includes", "lowercase", "uppercase", "nanoid", "cuid", "cuid2", "ulid", "xid", "ksuid", "emoji", "hex", "mac"]);
const hasPattern = (schema: Schema) => typeof schema.pattern === "string" || (Array.isArray(schema.allOf) && schema.allOf.some((part) => isMap(part) && typeof part.pattern === "string"));
/** Three parts with dots between, the first of them JSON that names how it is signed. */
function isJwt(text: string): boolean {
  const parts = text.split(".");
  if (parts.length !== 3 || !parts.every((part) => /^[\w-]*$/.test(part)) || !parts[0]) return false;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as unknown;
    return isMap(header) && typeof header.alg === "string";
  } catch {
    return false;
  }
}
/** Formats that say how an app keeps a value, which no answer can break: OpenAPI's, and Pydantic's for a secret. */
const NOTES = new Set(["int32", "int64", "float", "double", "password"]);

/** Counted in whole numbers of the smallest decimal, as 0.3 / 0.1 is 2.9999999999999996 to a computer. */
function isMultiple(value: number, of: number): boolean {
  const parts = [value, of].map((n) => {
    const [digits, exponent] = n.toExponential().split("e");
    const [whole, decimals = ""] = digits.split(".");
    return { digits: BigInt(whole + decimals), power: Number(exponent) - decimals.length };
  });
  const least = Math.min(...parts.map((p) => p.power));
  const [a, b] = parts.map((p) => p.digits * 10n ** BigInt(p.power - least));
  return a % b === 0n;
}

function isNetwork(text: string, isAddress: (text: string) => boolean, most: number): boolean {
  const [address, bits, ...more] = text.split("/");
  return isAddress(address) && !more.length && /^\d{1,3}$/.test(bits ?? "") && Number(bits) <= most;
}

function isRegex(text: string): boolean {
  try {
    return !!regexOf(text);
  } catch {
    return false;
  }
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/**
 * A schema's pattern. Python and zod take some that JavaScript's strict mode refuses, though they mean the same: a needless
 * backslash (\\- or \\@), \\A and \\Z for the two ends, and (?i) at the start.
 */
function regexOf(pattern: string): RegExp {
  try {
    return new RegExp(pattern, "u");
  } catch (error) {
    const flags = /^\(\?i\)/.test(pattern) ? "iu" : "u";
    const plain = pattern.replace(/^\(\?i\)/, "").replace(/\\([\s\S])/g, (all, c: string) => {
      if (c === "A") return "^";
      if (c === "Z" || c === "z") return "$";
      return /[-@#%&'",:;<>=!~`_ ]/.test(c) ? `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}` : all;
    });
    try {
      return new RegExp(plain, flags);
    } catch {
      throw error;
    }
  }
}

function isMap(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** %20 and the like in a $ref; a lone % stays as it is. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The schema a "$ref" points to in the same document: "#", "#/$defs/Address". undefined when there is none. */
function resolveRef(ref: unknown, root: Schema): Schema | undefined {
  if (typeof ref !== "string" || !ref.startsWith("#")) return undefined;
  let node: unknown = root;
  for (const part of ref.slice(1).split("/").slice(1)) {
    const key = decoded(part).replace(/~1/g, "/").replace(/~0/g, "~");
    if (!node || typeof node !== "object" || !Object.hasOwn(node, key)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return isMap(node) ? node : undefined;
}

const LISTS = ["anyOf", "oneOf", "allOf", "prefixItems"];
const MAPS = ["dependentSchemas", "properties", "patternProperties", "$defs", "definitions"];
const ONE = ["not", "if", "then", "else", "contains", "propertyNames", "items", "additionalItems", "additionalProperties"];

/** JSON Schema lets true (anything) and false (nothing) stand for a schema. Written as {} and { not: {} } there is one form to check. */
function written(schema: unknown): unknown {
  if (schema === true) return {};
  if (schema === false) return { not: {} };
  if (!isMap(schema)) return schema;
  const out: Schema = { ...schema };
  // draft 7 has one word for both: { card: [address] } and { card: { required: [address] } }
  if (isMap(out.dependencies)) {
    const needs = Object.entries(out.dependencies);
    out.dependentRequired = { ...(out.dependentRequired as Schema), ...Object.fromEntries(needs.filter(([, need]) => Array.isArray(need))) };
    out.dependentSchemas = { ...(out.dependentSchemas as Schema), ...Object.fromEntries(needs.filter(([, need]) => !Array.isArray(need))) };
    delete out.dependencies;
  }
  for (const key of LISTS) if (Array.isArray(out[key])) out[key] = out[key].map(written);
  for (const key of MAPS) if (isMap(out[key])) out[key] = Object.fromEntries(Object.entries(out[key]).map(([k, v]) => [k, written(v)]));
  for (const key of ONE) {
    if (Array.isArray(out[key])) out[key] = out[key].map(written);
    // false for the keys or items not named has words of its own
    else if (typeof out[key] !== "boolean" || !/^(?:items|additional)/.test(key)) out[key] = written(out[key]);
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

/** Check that a schema only uses keywords this checker understands, so nothing is silently skipped. */
export function validateSchema(schema: unknown, path = "schema"): asserts schema is Schema {
  if (!isMap(schema)) throw new SchemaError(`${path} must be a map, e.g. { type: object, required: [name] }`);
  const whole = written(schema);
  validatePart(whole, path, whole);
}

function validatePart(schema: unknown, path: string, root: unknown): void {
  if (!isMap(schema)) throw new SchemaError(`${path} must be a map, e.g. { type: object, required: [name] }`);
  for (const key of Object.keys(schema)) {
    if (!KEYWORDS.has(key)) throw new SchemaError(`${path} uses "${key}", which regressly's json-schema check does not support`);
  }
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  for (const t of types) if (!TYPES.includes(t as string)) throw new SchemaError(`${path}: unknown type "${t}". Types: ${TYPES.join(", ")}`);
  if (schema.properties !== undefined) {
    if (!isMap(schema.properties)) throw new SchemaError(`${path}.properties must be a map`);
    for (const [k, v] of Object.entries(schema.properties)) validatePart(v, `${path}.properties.${k}`, root);
  }
  if (schema.required !== undefined && !(Array.isArray(schema.required) && schema.required.every((k) => typeof k === "string"))) {
    throw new SchemaError(`${path}.required must be a list of key names`);
  }
  if (schema.patternProperties !== undefined) {
    if (!isMap(schema.patternProperties)) throw new SchemaError(`${path}.patternProperties must be a map`);
    for (const [pattern, v] of Object.entries(schema.patternProperties)) {
      try {
        regexOf(pattern);
      } catch (error) {
        throw new SchemaError(`${path}.patternProperties: ${JSON.stringify(pattern)} is not a valid regex: ${(error as Error).message}`);
      }
      validatePart(v, `${path}.patternProperties.${pattern}`, root);
    }
  }
  if (schema.dependencies !== undefined) throw new SchemaError(`${path}.dependencies must be a map of key: [keys it needs], or key: a schema`);
  if (schema.dependentSchemas !== undefined) {
    if (!isMap(schema.dependentSchemas)) throw new SchemaError(`${path}.dependentSchemas must be a map of key: a schema`);
    for (const [k, v] of Object.entries(schema.dependentSchemas)) validatePart(v, `${path}.dependentSchemas.${k}`, root);
  }
  const dependent = schema.dependentRequired;
  if (dependent !== undefined && !(isMap(dependent) && Object.values(dependent).every((list) => Array.isArray(list) && list.every((k) => typeof k === "string")))) {
    throw new SchemaError(`${path}.dependentRequired must be a map of key: [keys it needs]`);
  }
  // a tuple as older JSON Schema (and zod's draft 7) has it: a list under items, and additionalItems for the rest
  if (Array.isArray(schema.items)) schema.items.forEach((s, i) => validatePart(s, `${path}.items[${i}]`, root));
  else if (schema.additionalItems !== undefined) throw new SchemaError(`${path}.additionalItems only counts when items is a list, one schema for each place`);
  if (isMap(schema.additionalItems)) validatePart(schema.additionalItems, `${path}.additionalItems`, root);
  else if (schema.additionalItems !== undefined && typeof schema.additionalItems !== "boolean") throw new SchemaError(`${path}.additionalItems must be a schema, or true or false`);
  if (schema.items !== undefined && typeof schema.items !== "boolean" && !Array.isArray(schema.items)) validatePart(schema.items, `${path}.items`, root);
  for (const key of ["not", "if", "then", "else"]) if (schema[key] !== undefined) validatePart(schema[key], `${path}.${key}`, root);
  if (schema.if === undefined && (schema.then !== undefined || schema.else !== undefined)) throw new SchemaError(`${path} has "${schema.then !== undefined ? "then" : "else"}" without an "if", so it would never count`);
  if (schema.contains !== undefined) validatePart(schema.contains, `${path}.contains`, root);
  if (schema.propertyNames !== undefined) validatePart(schema.propertyNames, `${path}.propertyNames`, root);
  for (const key of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
    const list = schema[key];
    if (list === undefined) continue;
    if (!Array.isArray(list) || !list.length) throw new SchemaError(`${path}.${key} must be a list of schemas`);
    list.forEach((s, i) => validatePart(s, `${path}.${key}[${i}]`, root));
  }
  for (const key of ["$defs", "definitions"]) {
    if (schema[key] === undefined) continue;
    if (!isMap(schema[key])) throw new SchemaError(`${path}.${key} must be a map`);
    for (const [k, v] of Object.entries(schema[key])) validatePart(v, `${path}.${key}.${k}`, root);
  }
  if (schema.$ref !== undefined && !resolveRef(schema.$ref, root as Schema)) {
    throw new SchemaError(`${path}: "$ref" points to ${JSON.stringify(schema.$ref)}, which is not in this schema. Write it like "#/$defs/Address"`);
  }
  if (schema.format !== undefined && !(typeof schema.format === "string" && (Object.hasOwn(FORMATS, schema.format) || NOTES.has(schema.format) || (BY_PATTERN.has(schema.format) && hasPattern(schema))))) {
    throw new SchemaError(`${path}: unknown format ${JSON.stringify(schema.format)}. Formats: ${Object.keys(FORMATS).join(", ")}`);
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean") {
    validatePart(schema.additionalProperties, `${path}.additionalProperties`, root);
  }
  for (const key of ["minLength", "maxLength", "minItems", "maxItems", "minContains", "maxContains", "minProperties", "maxProperties", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"]) {
    const limit = schema[key];
    // a limit in quotes would be skipped, and every answer would pass it
    if (limit !== undefined && (typeof limit !== "number" || !Number.isFinite(limit))) throw new SchemaError(`${path}.${key} must be a number, got ${JSON.stringify(limit)}`);
    if (key === "multipleOf" && limit !== undefined && (limit as number) <= 0) throw new SchemaError(`${path}.${key} must be above 0`);
  }
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== "boolean") throw new SchemaError(`${path}.uniqueItems must be true or false`);
  if (schema.pattern !== undefined && typeof schema.pattern !== "string") throw new SchemaError(`${path}.pattern must be a text`);
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) throw new SchemaError(`${path}.enum must be a list`);
  if (schema.pattern !== undefined) {
    try {
      regexOf(schema.pattern as string);
    } catch (error) {
      throw new SchemaError(`${path}.pattern is not a valid regex: ${(error as Error).message}`);
    }
  }
}

/** The same JSON value, whatever order an object's keys are in. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function show(value: unknown): string {
  const text = JSON.stringify(value) ?? "undefined";
  return text.length > 40 ? text.slice(0, 39) + "…" : text;
}

const article = (type: string) => `${/^[aeiou]/.test(type) ? "an" : "a"} ${type}`;

/** The types a schema allows at its top, through $ref; undefined when it doesn't say. */
function typesOf(schema: Schema, root: Schema): string[] | undefined {
  for (let n = 0; schema.type === undefined && schema.$ref !== undefined && n < 20; n++) schema = resolveRef(schema.$ref, root) ?? {};
  return schema.type === undefined ? undefined : ((Array.isArray(schema.type) ? schema.type : [schema.type]) as string[]);
}

/** Why a value fits none of a union's schemas: the errors of the one it was most likely meant to be. */
function unionErrors(variants: Schema[], value: unknown, path: string, root: Schema, refs: Set<string>): string[] {
  const actual = typeOf(value);
  const possible = variants.filter((v) => typesOf(v, root)?.some((t) => t === actual || (t === "number" && actual === "integer")) ?? true);
  if (!possible.length) {
    const types = [...new Set(variants.flatMap((v) => typesOf(v, root)!))];
    return [`${path} must be ${types.map(article).join(" or ")}, got ${actual === "integer" ? "number" : actual}`];
  }
  const closest = possible.map((v) => errorsIn(v, value, path, root, refs)).reduce((a, b) => (b.length < a.length ? b : a));
  return possible.length === 1 ? closest : [`${path} fits none of the ${variants.length} shapes allowed (closest: ${closest.slice(0, 2).join("; ")})`];
}

/** Every way `value` breaks `schema`, as readable sentences. An empty list means it fits. */
export function schemaErrors(schema: Schema, value: unknown, path = "$"): string[] {
  const whole = written(schema) as Schema;
  return errorsIn(whole, value, path, whole, new Set());
}

/** `refs` holds the $refs already followed for this same value, so a schema that only points at itself ends. */
function errorsIn(schema: Schema, value: unknown, path: string, root: Schema, refs: Set<string>): string[] {
  const errors: string[] = [];
  const actual = typeOf(value);
  if (isMap(schema.not) && !Object.keys(schema.not).length) return [`${path} is ${show(value)}, where the schema allows nothing`];
  if (schema.type !== undefined) {
    const types = (Array.isArray(schema.type) ? schema.type : [schema.type]) as string[];
    const ok = types.some((t) => t === actual || (t === "number" && actual === "integer"));
    if (!ok) return [`${path} must be ${types.map(article).join(" or ")}, got ${actual === "integer" ? "number" : actual}`];
  }
  if (typeof schema.$ref === "string" && !refs.has(schema.$ref)) {
    errors.push(...errorsIn(resolveRef(schema.$ref, root) ?? {}, value, path, root, new Set([...refs, schema.$ref])));
  }
  for (const part of (schema.allOf ?? []) as Schema[]) errors.push(...errorsIn(part, value, path, root, refs));
  for (const key of ["anyOf", "oneOf"] as const) {
    const variants = schema[key] as Schema[] | undefined;
    if (!variants) continue;
    const fits = variants.filter((v) => !errorsIn(v, value, path, root, refs).length).length;
    if (!fits) errors.push(...unionErrors(variants, value, path, root, refs));
    else if (key === "oneOf" && fits > 1) errors.push(`${path} fits ${fits} of the shapes in oneOf, which allows exactly one`);
  }
  if (isMap(schema.not) && !errorsIn(schema.not, value, path, root, refs).length) errors.push(`${path} is ${show(value)}, which the schema's "not" rules out`);
  if (isMap(schema.if)) {
    const branch = errorsIn(schema.if, value, path, root, refs).length ? schema.else : schema.then;
    if (isMap(branch)) errors.push(...errorsIn(branch, value, path, root, refs));
  }
  if (schema.const !== undefined && !same(schema.const, value)) errors.push(`${path} must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !(schema.enum as unknown[]).some((e) => same(e, value))) {
    errors.push(`${path} must be one of ${(schema.enum as unknown[]).map((e) => JSON.stringify(e)).join(", ")}, got ${JSON.stringify(value)}`);
  }
  if (typeof value === "string") {
    const length = [...value].length;
    if (typeof schema.minLength === "number" && length < schema.minLength) errors.push(`${path} is ${length} characters, shorter than ${schema.minLength}`);
    if (typeof schema.maxLength === "number" && length > schema.maxLength) errors.push(`${path} is ${length} characters, longer than ${schema.maxLength}`);
    if (typeof schema.pattern === "string" && !regexOf(schema.pattern).test(value)) errors.push(`${path} does not match /${schema.pattern}/`);
  }
  if (typeof value === "string" && typeof schema.format === "string" && FORMATS[schema.format] && !FORMATS[schema.format](value)) {
    errors.push(`${path} is ${JSON.stringify(value.length > 40 ? value.slice(0, 39) + "…" : value)}, not a valid ${schema.format}`);
  }
  if (typeof value === "number") {
    if (typeof schema.multipleOf === "number") {
      if (!isMultiple(value, schema.multipleOf)) errors.push(`${path} is ${value}, not a multiple of ${schema.multipleOf}`);
    }
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path} is ${value}, below ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path} is ${value}, above ${schema.maximum}`);
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) errors.push(`${path} is ${value}, must be above ${schema.exclusiveMinimum}`);
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) errors.push(`${path} is ${value}, must be below ${schema.exclusiveMaximum}`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${path} has ${value.length} items, fewer than ${schema.minItems}`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) errors.push(`${path} has ${value.length} items, more than ${schema.maxItems}`);
    if (schema.uniqueItems === true) {
      const twice = value.find((item, i) => value.slice(0, i).some((earlier) => same(earlier, item)));
      if (twice !== undefined) errors.push(`${path} has ${JSON.stringify(twice)} more than once`);
    }
    if (isMap(schema.contains)) {
      const n = value.filter((item) => !errorsIn(schema.contains as Schema, item, "", root, new Set()).length).length;
      const [min, max] = [schema.minContains ?? 1, schema.maxContains ?? Infinity] as [number, number];
      if (n < min) errors.push(`${path} has ${n} item${n === 1 ? "" : "s"} like ${show(schema.contains)}, fewer than ${min}`);
      if (n > max) errors.push(`${path} has ${n} items like ${show(schema.contains)}, more than ${max}`);
    }
    // a tuple: the first items have their own schemas, and `items` is for the rest
    const [fixed, others] = (Array.isArray(schema.items) ? [schema.items, schema.additionalItems] : [schema.prefixItems ?? [], schema.items]) as [Schema[], unknown];
    value.slice(0, others === false ? fixed.length + 1 : undefined).forEach((item, i) => {
      const own = fixed[i] ?? others;
      if (own as unknown === false) errors.push(`${path} has ${value.length} items, but only ${fixed.length} are allowed`);
      if (isMap(own)) errors.push(...errorsIn(own, item, `${path}[${i}]`, root, new Set()));
    });
  }
  if (isMap(value)) {
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    const size = Object.keys(value).length;
    if (typeof schema.minProperties === "number" && size < schema.minProperties) errors.push(`${path} has ${size} keys, fewer than ${schema.minProperties}`);
    if (typeof schema.maxProperties === "number" && size > schema.maxProperties) errors.push(`${path} has ${size} keys, more than ${schema.maxProperties}`);
    for (const [key, needs] of Object.entries((schema.dependentRequired ?? {}) as Record<string, string[]>)) {
      if (Object.hasOwn(value, key)) for (const other of needs) if (!Object.hasOwn(value, other)) errors.push(`${path} has "${key}", so it needs "${other}" too`);
    }
    for (const [key, own] of Object.entries((schema.dependentSchemas ?? {}) as Record<string, Schema>)) if (Object.hasOwn(value, key)) errors.push(...errorsIn(own, value, path, root, refs));
    for (const key of (schema.required ?? []) as string[]) if (!Object.hasOwn(value, key)) errors.push(`${path} is missing "${key}"`);
    for (const [key, child] of Object.entries(value)) {
      const where = /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
      if (isMap(schema.propertyNames) && errorsIn(schema.propertyNames, key, "", root, new Set()).length) errors.push(`${path} has the key ${JSON.stringify(key)}, which the schema does not allow`);
      const patterns = Object.entries((schema.patternProperties ?? {}) as Record<string, Schema>).filter(([pattern]) => regexOf(pattern).test(key));
      for (const [, own] of patterns) errors.push(...errorsIn(own, child, where, root, new Set()));
      if (Object.hasOwn(properties, key)) errors.push(...errorsIn(properties[key], child, where, root, new Set()));
      // additionalProperties is for the keys nothing else describes
      else if (patterns.length) continue;
      else if (schema.additionalProperties === false) errors.push(`${path} has "${key}", which the schema does not allow`);
      else if (isMap(schema.additionalProperties)) errors.push(...errorsIn(schema.additionalProperties, child, where, root, new Set()));
    }
  }
  return errors;
}

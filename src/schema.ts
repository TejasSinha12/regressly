/**
 * A small JSON Schema checker for the `json-schema` check. It covers the parts apps use to describe a model's JSON
 * answer: type, properties, required, additionalProperties, items, enum, const, lengths, ranges and pattern.
 * Errors name the place in the answer, e.g. `$.items[2].price must be a number`.
 */

export type Schema = Record<string, unknown>;

export class SchemaError extends Error {}

const TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"];
const KEYWORDS = new Set([
  "type", "properties", "required", "additionalProperties", "items", "enum", "const", "minLength", "maxLength",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minItems", "maxItems", "pattern",
  // accepted and ignored, so schemas copied from an app still load
  "$schema", "$id", "title", "description", "default", "examples",
]);

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function isMap(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Check that a schema only uses keywords this checker understands, so nothing is silently skipped. */
export function validateSchema(schema: unknown, path = "schema"): asserts schema is Schema {
  if (!isMap(schema)) throw new SchemaError(`${path} must be a map, e.g. { type: object, required: [name] }`);
  for (const key of Object.keys(schema)) {
    if (!KEYWORDS.has(key)) throw new SchemaError(`${path} uses "${key}", which regressly's json-schema check does not support`);
  }
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  for (const t of types) if (!TYPES.includes(t as string)) throw new SchemaError(`${path}: unknown type "${t}". Types: ${TYPES.join(", ")}`);
  if (schema.properties !== undefined) {
    if (!isMap(schema.properties)) throw new SchemaError(`${path}.properties must be a map`);
    for (const [k, v] of Object.entries(schema.properties)) validateSchema(v, `${path}.properties.${k}`);
  }
  if (schema.required !== undefined && !(Array.isArray(schema.required) && schema.required.every((k) => typeof k === "string"))) {
    throw new SchemaError(`${path}.required must be a list of key names`);
  }
  if (schema.items !== undefined) validateSchema(schema.items, `${path}.items`);
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean") {
    validateSchema(schema.additionalProperties, `${path}.additionalProperties`);
  }
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) throw new SchemaError(`${path}.enum must be a list`);
  if (schema.pattern !== undefined) {
    try {
      new RegExp(schema.pattern as string, "u");
    } catch (error) {
      throw new SchemaError(`${path}.pattern is not a valid regex: ${(error as Error).message}`);
    }
  }
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Every way `value` breaks `schema`, as readable sentences. An empty list means it fits. */
export function schemaErrors(schema: Schema, value: unknown, path = "$"): string[] {
  const errors: string[] = [];
  const actual = typeOf(value);
  if (schema.type !== undefined) {
    const types = (Array.isArray(schema.type) ? schema.type : [schema.type]) as string[];
    const ok = types.some((t) => t === actual || (t === "number" && actual === "integer"));
    if (!ok) return [`${path} must be ${types.map((t) => (/^[aeiou]/.test(t) ? `an ${t}` : `a ${t}`)).join(" or ")}, got ${actual === "integer" ? "number" : actual}`];
  }
  if (schema.const !== undefined && !same(schema.const, value)) errors.push(`${path} must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !(schema.enum as unknown[]).some((e) => same(e, value))) {
    errors.push(`${path} must be one of ${(schema.enum as unknown[]).map((e) => JSON.stringify(e)).join(", ")}, got ${JSON.stringify(value)}`);
  }
  if (typeof value === "string") {
    const length = [...value].length;
    if (typeof schema.minLength === "number" && length < schema.minLength) errors.push(`${path} is ${length} characters, shorter than ${schema.minLength}`);
    if (typeof schema.maxLength === "number" && length > schema.maxLength) errors.push(`${path} is ${length} characters, longer than ${schema.maxLength}`);
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(value)) errors.push(`${path} does not match /${schema.pattern}/`);
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path} is ${value}, below ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path} is ${value}, above ${schema.maximum}`);
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) errors.push(`${path} is ${value}, must be above ${schema.exclusiveMinimum}`);
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) errors.push(`${path} is ${value}, must be below ${schema.exclusiveMaximum}`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${path} has ${value.length} items, fewer than ${schema.minItems}`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) errors.push(`${path} has ${value.length} items, more than ${schema.maxItems}`);
    if (isMap(schema.items)) value.forEach((item, i) => errors.push(...schemaErrors(schema.items as Schema, item, `${path}[${i}]`)));
  }
  if (isMap(value)) {
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    for (const key of (schema.required ?? []) as string[]) if (!(key in value)) errors.push(`${path} is missing "${key}"`);
    for (const [key, child] of Object.entries(value)) {
      const where = /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
      if (key in properties) errors.push(...schemaErrors(properties[key], child, where));
      else if (schema.additionalProperties === false) errors.push(`${path} has "${key}", which the schema does not allow`);
      else if (isMap(schema.additionalProperties)) errors.push(...schemaErrors(schema.additionalProperties, child, where));
    }
  }
  return errors;
}

import { CodeError, languageOf } from "./code.js";
import { extractSchema } from "./literal.js";
import { type AppFiles, pythonDefinition, pythonRecord, strictSchema } from "./pytools.js";
import type { OutputSchema } from "./providers.js";
import { langchainSchema, plainJson } from "./zod.js";

/**
 * The schema of an app's JSON answer, read from the Pydantic model, zod schema or JSON Schema constant that describes
 * it in the code: `output-schema: { file: ../app/models.py, name: Ticket }`, and the same for a json-schema check.
 */

type Schema = Record<string, unknown>;
const isMap = (v: unknown): v is Schema => !!v && typeof v === "object" && !Array.isArray(v);

/** A schema pasted (or kept in code) inside Claude's `format` or OpenAI's `response_format`: the inner part. */
export function unwrapFormat(value: unknown): Schema | undefined {
  if (!isMap(value) || value.type !== "json_schema") return undefined;
  return isMap(value.json_schema) ? value.json_schema : value;
}

export interface AnswerSchema {
  /** What the app's own code accepts, for the json-schema check. */
  accepts: Schema;
  /** What is sent to ask for such an answer; undefined for a plain JSON Schema constant, which is sent as it is. */
  asked?: OutputSchema;
  /** The constant's value as it is written, when it is a plain JSON Schema or a whole response_format. */
  written?: unknown;
}

/** Read the answer schema called `name` from the app's code. Throws CodeError when it can't. */
export function answerSchema(source: string, name: string, path: string, app: AppFiles): AnswerSchema {
  // structured outputs take a model that holds itself, such as a comment with replies
  const files = { ...app, trees: true };
  const python = languageOf(path) === "python";
  const kind = python ? pythonDefinition(source, name) : undefined;
  if (kind === "function") throw new CodeError(`${name} in ${path} is a function, not a Pydantic model or a JSON Schema`);
  const record = python ? pythonRecord(source, name, path, files) : undefined;
  if (record?.kind === "dataclass") {
    throw new CodeError(
      `${name} in ${path} is a dataclass, and SDKs ask for one in different ways: the OpenAI Agents SDK puts it in {"response": ...}. For that, add a class Answer(TypedDict) with the one field "response: ${name}" to the app and point at it`,
    );
  }
  // the OpenAI Agents SDK sends a TypedDict as it sends a Pydantic model
  const found = record ? { kind: "pydantic" as const, schema: record.schema } : extractSchema(source, name, path, files);
  if (found.kind === "tool" || kind === "tool") throw new CodeError(`${name} in ${path} is a tool. Point at the model that describes the answer`);
  if (found.kind === "data") return { accepts: isMap(found.value) ? (unwrapFormat(found.value)?.schema as Schema) ?? found.value : {}, written: found.value };
  if (found.kind === "pydantic") {
    const { schema } = found;
    // type_to_response_format_param() in openai-python, transform_schema() in anthropic
    return { accepts: schema, asked: { name, schema: strictSchema(schema), strict: true, claude: claudeSchema(schema, PYTHON) } };
  }
  // zodResponseFormat() in openai-node, zodOutputFormat() in Anthropic's SDK: both send what parsing gives back, where a
  // field with a default is always there
  const output = plainJson(langchainSchema(found.schema));
  return { accepts: plainJson(found.schema), asked: { name, schema: output, strict: true, claude: claudeSchema(output, JS) } };
}

const CLAUDE_FORMATS = new Set(["date-time", "time", "date", "duration", "email", "hostname", "uri", "ipv4", "ipv6", "uuid"]);

/**
 * Claude's structured outputs refuse limits such as maxLength and minimum. Anthropic's SDKs move those into the
 * description, where the model still reads them, and close every object. This does the same, so the model is asked the
 * way the app asks it, down to the text of the description, which differs a little between the two SDKs.
 */
export function claudeSchema(schema: Schema, sdk: Sdk): Schema {
  const { enum: options, const: only, type, anyOf, oneOf, allOf, description, title: _, $schema: __, $defs: defs, $ref: ref, ...rest } = schema;
  const each = (list: unknown) => (list as Schema[]).map((s) => claudeSchema(s, sdk));
  const out: Schema = {};
  if (isMap(defs)) out.$defs = Object.fromEntries(Object.entries(defs).map(([k, v]) => [k, claudeSchema(v as Schema, sdk)]));
  if (ref !== undefined) return { ...out, $ref: ref, ...(description !== undefined ? { description } : {}) };
  if (Array.isArray(options)) out.enum = options;
  if (only !== undefined) out.const = only;
  if (Array.isArray(anyOf)) out.anyOf = each(anyOf);
  else if (Array.isArray(oneOf)) out.anyOf = each(oneOf);
  else if (Array.isArray(allOf)) out.allOf = each(allOf);
  else if (!("enum" in out) && !("const" in out) && type !== undefined) out.type = type;
  const left: Schema = { ...rest };
  if (type === "object") {
    out.properties = Object.fromEntries(Object.entries((left.properties ?? {}) as Record<string, Schema>).map(([k, v]) => [k, claudeSchema(v, sdk)]));
    out.additionalProperties = false;
    if (left.required !== undefined) out.required = left.required;
    for (const key of ["properties", "additionalProperties", "required"]) delete left[key];
  } else if (type === "string" && CLAUDE_FORMATS.has(left.format as string)) {
    out.format = left.format;
    delete left.format;
  } else if (type === "array") {
    if (isMap(left.items)) out.items = claudeSchema(left.items, sdk);
    delete left.items;
    if (left.minItems === 0 || left.minItems === 1) {
      out.minItems = left.minItems;
      delete left.minItems;
    }
  }
  // the SDKs look at these two first and put them back at the end when Claude doesn't take them
  const last = type === "array" ? "minItems" : type === "string" ? "format" : "";
  const keys = sdk.sorted ? Object.keys(left).sort() : Object.keys(left);
  const limits = [...keys.filter((k) => k !== last), ...keys.filter((k) => k === last)].map((key) => `${key}: ${sdk.show(left[key])}`);
  const text = [description, limits.length ? `{${limits.join(", ")}}` : undefined].filter((t) => t !== undefined);
  if (text.length) out.description = text.join("\n\n");
  return out;
}

/** A value as Python's str() writes it, which is how the Python SDK puts limits in a description. */
function pythonText(value: unknown): string {
  const repr = (v: unknown): string => {
    if (v === null) return "None";
    if (typeof v === "boolean") return v ? "True" : "False";
    if (Array.isArray(v)) return `[${v.map(repr).join(", ")}]`;
    if (isMap(v)) return `{${Object.entries(v).map(([k, x]) => `${repr(k)}: ${repr(x)}`).join(", ")}}`;
    if (typeof v !== "string") return String(v);
    const quote = v.includes("'") && !v.includes('"') ? '"' : "'";
    return quote + v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(quote === "'" ? /'/g : /$^/g, "\\'") + quote;
  };
  return typeof value === "string" ? value : repr(value);
}

/** How an SDK writes the limits it moves into a description. Pydantic also sorts a schema's keys. */
interface Sdk {
  show: (value: unknown) => string;
  sorted: boolean;
}
const PYTHON: Sdk = { show: pythonText, sorted: true };
const JS: Sdk = { show: (value) => JSON.stringify(value), sorted: false };

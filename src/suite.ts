import { readFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { isMap as isYamlMap, isScalar, isSeq, parse, parseDocument, visit, YAMLError } from "yaml";
import { type Attachment, mediaType } from "./attach.js";
import { type AnswerSchema, answerSchema, unwrapFormat } from "./answer.js";
import { CheckError, checkMatcher, flatChecks, isMatcher, isToolCheck, parseCheck, type Check } from "./checks.js";
import { CodeError, extractPrompt, languageOf } from "./code.js";
import { DatasetError, readDataset } from "./dataset.js";
import { AI_TOOL, extractData, importsOf } from "./literal.js";
import { type AppFiles, pythonDefinition, strictSchema } from "./pytools.js";
import { fromFormat, withoutFrontMatter } from "./format.js";
import { ConfigTextError, configText, isConfigFile } from "./config-prompts.js";
import { type Blocks, asJinja, fillJinja, includeFrom, isJinja, JinjaError } from "./jinja.js";
import type { OutputSchema, Tool, ToolResult } from "./providers.js";
import { SchemaError, validateSchema } from "./schema.js";
import { closest } from "./typo.js";
import { yamlProblem } from "./yaml-error.js";

/**
 * One test file. A suite is a prompt plus the cases it must keep passing, e.g.
 *
 *   model: anthropic:claude-haiku-5-5
 *   system: You are a support agent for Acme.
 *   prompt: "Customer: {{question}}"
 *   vars: { tone: friendly }          # every case gets these; a case's own vars win
 *   cases:
 *     - name: refund policy
 *       vars: { question: Can I get a refund? }
 *       expect:
 *         - contains: 30 days
 *         - max-words: 120
 */
export interface Suite {
  name: string;
  file: string;
  model?: string;
  system?: string;
  prompt: string;
  /**
   * Sampling temperature for OpenAI-compatible models (default 0, for repeatable runs). Current Claude models don't
   * accept a temperature, so it's not sent to them.
   */
  temperature: number;
  maxTokens: number;
  /** The model that grades `judge` checks. Default: the suite's own model. */
  judgeModel?: string;
  /** Claude effort level: low, medium, high, xhigh or max. Leave unset to use the model's default. */
  effort?: Effort;
  /** Earlier turns of a chat, sent before the prompt. A case's own history replaces it. */
  history: Turn[];
  /** Tools (functions) the model may call. Calls are recorded and checked, never run. */
  tools: Tool[];
  /** The JSON Schema the app asks the model to answer in, sent with every case. */
  outputSchema?: OutputSchema;
  /** Files and folders of the app the answers depend on, though no test reads them: the code behind exec: or a run check. */
  appFiles?: string[];
  /** Checks applied to every case, on top of the case's own. */
  expect: Check[];
  cases: Case[];
}

/** One earlier message of a chat. Its text can use {{placeholders}} like the prompt. */
export interface Turn {
  role: "user" | "assistant";
  content: string;
  /** Images and PDFs the user sent with this message. */
  attachments?: Attachment[];
  /** The tools the model called after this message of the user, with their results, before it answered. */
  toolResults?: ToolResult[];
}

/** What a tool gives back when the model calls it: a stand-in for the app's own tool, which regressly never runs. */
export interface Mock {
  tool: string;
  /** Only for calls with these arguments, matched as in a tool-call check. */
  args?: Record<string, unknown>;
  /** What the first of these calls gets, the second, and so on. The last is for every later one. */
  gives: Given[];
}

export interface Given {
  result: string;
  /** The call failed, and the result is the error. */
  failed?: true;
}

/** A turn as written: which files `attach` names, and what is in its tool results, can depend on the case's vars. */
type WrittenTurn = Turn & { attach?: unknown; results?: unknown };

export interface Case {
  name: string;
  vars: Record<string, string>;
  /** This case's own earlier turns, instead of the file's. */
  history?: Turn[];
  /** Images and PDFs sent with the prompt: the case's own, or else the file's. */
  attachments?: Attachment[];
  /** Tools the model already called after the prompt, with their results: the case tests what it does next. */
  toolResults?: ToolResult[];
  /** What the tools give back when the model calls them, so it can go on to its answer: the case's own first, then the file's. */
  mocks?: Mock[];
  expect: Check[];
  /** What the user says next, one message after each answer of the model. */
  then?: Step[];
}

/** A user's next message in a chat that goes on, and the checks for the answer to it. The file's own checks count for it too. */
export interface Step {
  user: string;
  attachments?: Attachment[];
  expect: Check[];
}

/** Every check of a case: the file's, its own, and those for each later answer of its chat. */
export function checksFor(suite: Suite, c: Case): Check[] {
  return [...suite.expect, ...c.expect, ...(c.then ?? []).flatMap((step) => [...suite.expect, ...step.expect])];
}

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export class SuiteError extends Error {}

// a new setting also goes in schemas/test-file.json, which editors read
export const SUITE_KEYS = ["name", "model", "judge-model", "system", "prompt", "temperature", "max-tokens", "effort", "vars", "history", "attach", "tools", "mock-tools", "output-schema", "app-files", "expect", "cases"];
export const CASE_KEYS = ["name", "vars", "history", "attach", "tool-results", "mock-tools", "expect", "then"];

/**
 * A setting regressly doesn't know is an error: a case with "expects:" would otherwise pass without its checks ever
 * running. Names starting with x- are free, e.g. for YAML anchors shared by several cases.
 */
function checkKeys(map: Record<string, unknown>, known: string[], where: string) {
  const key = Object.keys(map).find((k) => !known.includes(k) && !k.startsWith("x-"));
  if (key === undefined) return;
  const meant = closest(key, known);
  throw new SuiteError(`${where}: unknown setting "${key}". ${meant ? `Did you mean "${meant}"?` : `Settings here: ${known.join(", ")}`}`);
}

const EXTENSIONS = new Set([".yaml", ".yml"]);

/** Anything between {{ and }}, e.g. a CSV column called "Customer question". */
const PLACEHOLDER = /\{\{\s*([^{}\n]*[^{}\s])\s*\}\}/g;
/** A text that is one placeholder and nothing else. */
const ONLY_PLACEHOLDER = /^\s*\{\{\s*([^{}\n]*[^{}\s])\s*\}\}\s*$/;
/**
 * One word, with the letters of any language: {{question}}, {{質問}}. It must be a var. Anything longer is only a
 * placeholder when a var has that very name: {{ user.name | upper }} is the app's own template language.
 */
const ONE_WORD = /^[\p{L}\p{N}\p{M}_.-]+$/u;

/** The {{name}} placeholders in a template, in order. */
export function placeholders(template: string): string[] {
  return [...template.matchAll(PLACEHOLDER)].map((m) => m[1]).filter((name) => ONE_WORD.test(name));
}

/** Fill {{name}} placeholders. An unknown placeholder is an error, so a typo never reaches the model silently. */
export function render(template: string, vars: Record<string, string>, where: string): string {
  if (isJinja(template)) {
    const { text, missing } = fillJinja(template, vars);
    if (missing.length) throw new SuiteError(`${where}: the prompt uses {{${missing[0]}}} but the case has no var called "${missing[0]}"`);
    return text;
  }
  return template.replace(PLACEHOLDER, (whole, key: string) => {
    if (!Object.hasOwn(vars, key) && !ONE_WORD.test(key)) return whole;
    if (!Object.hasOwn(vars, key)) throw new SuiteError(`${where}: the prompt uses {{${key}}} but the case has no var called "${key}"`);
    return vars[key];
  });
}

/** The names a case's vars leave open in a Jinja prompt. */
function jinjaMissing(template: string, vars: Record<string, string>, where: string): string[] {
  try {
    return fillJinja(template, vars).missing;
  } catch (error) {
    if (error instanceof JinjaError) throw new SuiteError(`${where}: ${error.message}`);
    throw error;
  }
}

function checksOf(value: unknown, where: string): Check[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new SuiteError(`${where}: "expect" must be a list of checks`);
  return value.map((entry, i) => parseCheck(entry, `${where}, check ${i + 1}`));
}

/**
 * Put a case's vars into a check's texts, e.g. { icontains: "{{expected}}" }. A placeholder that isn't one of `names`
 * stays as written, for answers that hold {{...}} themselves. In a regex the value matches as plain text.
 */
function fillCheck(value: unknown, vars: Record<string, string>, names: Set<string>, where: string, inRegex = false): unknown {
  if (typeof value === "string") {
    return value.replace(PLACEHOLDER, (whole, key: string) => {
      if (!names.has(key)) return whole;
      if (!Object.hasOwn(vars, key)) throw new SuiteError(`${where}: a check uses {{${key}}} but the case has no var called "${key}"`);
      return inRegex ? vars[key].replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&") : vars[key];
    });
  }
  if (Array.isArray(value)) return value.map((v) => fillCheck(v, vars, names, where, inRegex));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillCheck(v, vars, names, where, inRegex || k === "regex" || k === "not-regex")]));
}

/** Checks that take a list of texts, which a case can hold in one var. */
const LIST_CHECKS = ["contains-all", "contains-any", "icontains-all", "icontains-any", "one-of", "starts-with", "not-starts-with", "ends-with", "not-contains", "not-icontains"];

/** Checks that look for the text they are given. */
const TEXT_CHECKS = [...LIST_CHECKS, "contains", "icontains", "equals"];

/** The list a "{{var}}" on its own holds, e.g. must_mention: [30 days, receipt], or undefined when it isn't a list. */
function varList(raw: unknown, vars: Record<string, string>, names: Set<string>): unknown[] | undefined {
  const key = typeof raw === "string" ? ONLY_PLACEHOLDER.exec(raw)?.[1] : undefined;
  if (key === undefined || !names.has(key)) return undefined;
  try {
    const value: unknown = JSON.parse(vars[key]);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A check with a case's vars put in. Vars are text (a CSV has nothing else), but a JSON answer or a tool's arguments
 * hold numbers, true/false and lists too. So where such a value is compared, a "{{var}}" on its own that reads as
 * JSON, like 2 or true, matches both the text and the value, and min and max get a number.
 */
function fillEntry(entry: unknown, vars: Record<string, string>, names: Set<string>, where: string): unknown {
  if (isMap(entry) && Array.isArray(entry["any-of"])) return { ...entry, "any-of": entry["any-of"].map((inner) => fillEntry(inner, vars, names, where)) };
  // a text from a CSV must never become part of a shell command
  const inCommand = isMap(entry) && typeof entry.run === "string" ? [...entry.run.matchAll(PLACEHOLDER)].find((m) => names.has(m[1])) : undefined;
  if (inCommand) throw new SuiteError(`${where}: "run" can't hold {{${inCommand[1]}}}, since the shell would run what is in it. The script finds the case's vars in the JSON file $REGRESSLY_CASE`);
  const filled = fillCheck(entry, vars, names, where);
  if (!isMap(entry) || !isMap(filled)) return filled;
  for (const type of LIST_CHECKS) {
    const list = varList(entry[type], vars, names);
    if (list) return { ...filled, [type]: list };
  }
  const forms = (raw: unknown, text: unknown): unknown[] => {
    const key = typeof raw === "string" ? ONLY_PLACEHOLDER.exec(raw)?.[1] : undefined;
    if (key === undefined || !names.has(key)) return [text];
    try {
      const value: unknown = JSON.parse(vars[key]);
      return typeof value === "string" ? [vars[key]] : [vars[key], value];
    } catch {
      return [vars[key]];
    }
  };
  // the settings of one comparison: { equals, one-of, min, max, ... }
  const compared = (raw: Record<string, unknown>, text: Record<string, unknown>): Record<string, unknown> => {
    const out = { ...text };
    for (const k of ["min", "max"]) {
      const number = forms(raw[k], text[k]).find((v) => typeof v === "number");
      if (number !== undefined) out[k] = number;
    }
    const list = varList(raw["one-of"], vars, names);
    if (list) out["one-of"] = list;
    else if (Array.isArray(raw["one-of"])) out["one-of"] = raw["one-of"].flatMap((v, i) => forms(v, (text["one-of"] as unknown[])[i]));
    const equals = forms(raw.equals, text.equals);
    if (equals.length > 1) {
      delete out.equals;
      out["one-of"] = equals;
    }
    return out;
  };
  if (isMap(entry["json-field"])) return { ...filled, "json-field": compared(entry["json-field"], filled["json-field"] as Record<string, unknown>) };
  const call = entry["tool-call"];
  if (!isMap(call) || !isMap(call.args)) return filled;
  const filledCall = filled["tool-call"] as Record<string, unknown>;
  const filledArgs = filledCall.args as Record<string, unknown>;
  const args = Object.entries(call.args).map(([k, raw]) => {
    if (isMap(raw)) return [k, isMatcher(raw) ? compared(raw, filledArgs[k] as Record<string, unknown>) : filledArgs[k]];
    const either = forms(raw, filledArgs[k]);
    return [k, either.length > 1 ? { "one-of": either } : either[0]];
  });
  return { ...filled, "tool-call": { ...filledCall, args: Object.fromEntries(args) } };
}

function fillAll(checks: unknown, vars: Record<string, string>, names: Set<string>, where: string): unknown {
  return Array.isArray(checks) ? checks.map((entry) => fillEntry(entry, vars, names, where)) : checks;
}

function isMap(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Earlier turns of a chat, written as
 *   history:
 *     - user: I ordered a lamp last week.
 *     - assistant: Thanks! What's the order number?
 * They must take turns, start with the user and end with the assistant, since the prompt is the next user message.
 * A user's message can have files: - { user: Here is my receipt., attach: fixtures/receipt.jpg }
 * and the tools the model called before it answered: - { user: Where is it?, tool-results: [...] }
 */
function historyOf(value: unknown, where: string): WrittenTurn[] | undefined {
  if (value === undefined || value === null) return undefined;
  const shape = `"history" must be a list like - user: ... / - assistant: ..., taking turns`;
  if (!Array.isArray(value)) throw new SuiteError(`${where}: ${shape}`);
  const turns = value.map((entry, i): WrittenTurn => {
    const keys = isMap(entry) ? Object.keys(entry).filter((k) => k !== "attach" && k !== "tool-results") : [];
    const role = keys[0];
    let content = keys.length === 1 ? (entry as Record<string, unknown>)[role] : undefined;
    // "- user: 1234" is an order number someone typed
    if (typeof content === "number" || typeof content === "boolean") content = String(content);
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") {
      throw new SuiteError(`${where}: history message ${i + 1}: ${shape}`);
    }
    const { attach, "tool-results": results } = entry as Record<string, unknown>;
    if (role === "assistant" && results) throw new SuiteError(`${where}: history message ${i + 1}: "tool-results" goes with the user's message before this one: the model called the tools first, and then wrote this`);
    if (attach === undefined || attach === null) return { role, content, ...(results ? { results } : {}) };
    if (role === "assistant") throw new SuiteError(`${where}: history message ${i + 1}: "attach" goes with a user's message, since models answer in text`);
    return { role, content, attach, ...(results ? { results } : {}) };
  });
  turns.forEach((turn, i) => {
    const expected = i % 2 === 0 ? "user" : "assistant";
    if (turn.role !== expected) throw new SuiteError(`${where}: history message ${i + 1} should be from the ${expected}: messages take turns, starting with the user`);
  });
  if (turns.length && turns[turns.length - 1].role !== "assistant") {
    throw new SuiteError(`${where}: history must end with an assistant message, since the prompt is the user's next message`);
  }
  return turns;
}

/** `then:` as written: - { user: And when does it arrive?, expect: [...] } */
function stepsOf(value: unknown, where: string, ignoreUnknown?: boolean): { user: string; attach?: unknown; expect?: unknown }[] {
  if (value === undefined || value === null) return [];
  const shape = `"then" must be a list of the user's next messages, like - { user: And when does it arrive?, expect: [{ icontains: Friday }] }`;
  if (!Array.isArray(value)) throw new SuiteError(`${where}: ${shape}`);
  return value.map((entry, i) => {
    const at = `${where}, then ${i + 1}`;
    if (!isMap(entry)) throw new SuiteError(`${at}: ${shape}`);
    if ("assistant" in entry) throw new SuiteError(`${at}: the model gives the answers in "then". To write an answer yourself, use "history"`);
    if (!ignoreUnknown) checkKeys(entry, ["user", "attach", "expect"], at);
    const user = typeof entry.user === "number" || typeof entry.user === "boolean" ? String(entry.user) : entry.user;
    if (typeof user !== "string" || !user.trim()) throw new SuiteError(`${at}: ${shape}`);
    return { user, attach: entry.attach, expect: entry.expect };
  });
}

/** A schema in its own file (`{ file: schema.json }`), or a model in the app's code (`{ file: app/models.py, name: Ticket }`). */
function isSchemaRef(value: unknown): value is { file: string; name?: string } {
  if (isFileRef(value)) return true;
  return isMap(value) && Object.keys(value).length === 2 && typeof value.file === "string" && typeof value.name === "string" && !!value.name;
}

/** Read what a schema reference points to: the model in the code, or the file's own JSON or YAML as `written`. */
function readSchema(ref: { file: string; name?: string }, where: string, file: string, read: ReadText): AnswerSchema | { written: unknown } {
  const path = resolveFileRef(ref.file, file);
  let text: string;
  try {
    text = read(path);
  } catch {
    throw new SuiteError(`${where} points to ${ref.file}, which could not be read (looked for ${path})`);
  }
  const code = languageOf(ref.file);
  if (!!code !== (ref.name !== undefined)) {
    throw new SuiteError(`${where}: ${code ? `${ref.file} is code, so add the name of the model in it, e.g. { file: ${ref.file}, name: Ticket }` : `"name" picks a model in Python or JS/TS code, but ${ref.file} is not code. Leave it out`}`);
  }
  try {
    return ref.name === undefined ? { written: parse(text) } : answerSchema(text, ref.name, ref.file, appFiles(path, read));
  } catch (error) {
    if (error instanceof CodeError) throw new SuiteError(`${where}: ${error.message}`);
    throw new SuiteError(`${where}: ${ref.file} is not valid JSON or YAML: ${(error as Error).message.split("\n")[0]}`);
  }
}

/**
 * `output-schema:` is the schema the app sends to get its answer as JSON: the bare JSON Schema, Claude's
 * `{ type: json_schema, schema }`, OpenAI's whole `response_format`, `{ file: schema.json }` holding any of these, or
 * `{ file: app/models.py, name: Ticket }` for a Pydantic model or zod schema in the app's code.
 * A bare schema is sent in OpenAI's strict mode; a response_format keeps its own setting.
 */
function outputSchemaOf(value: unknown, file: string, read: ReadText): OutputSchema | undefined {
  if (value === undefined || value === null) return undefined;
  let where = `${file}: "output-schema"`;
  if (isSchemaRef(value)) {
    const ref = value;
    const found = readSchema(ref, where, file, read);
    if ("asked" in found && found.asked) return found.asked;
    value = found.written;
    where += ` (from ${ref.name ? `${ref.name} in ` : ""}${ref.file})`;
  }
  const wrapped = unwrapFormat(value);
  const schema = wrapped ? wrapped.schema : value;
  if (!isMap(schema) || (schema.type !== "object" && !("$ref" in schema) && !("anyOf" in schema))) {
    throw new SuiteError(`${where} must be the JSON Schema the app sends, e.g. { type: object, properties: { category: { type: string } }, required: [category], additionalProperties: false }`);
  }
  return {
    name: typeof wrapped?.name === "string" ? wrapped.name : "answer",
    schema,
    // OpenAI's own default, when a pasted response_format says nothing, is not strict
    strict: isMap(wrapped) && "json_schema" in (value as object) ? wrapped.strict === true : true,
  };
}

/** Put the schema a `json-schema: { file, name }` check points to in its place. */
function withSchemas(checks: unknown, where: string, file: string, read: ReadText): unknown {
  if (!Array.isArray(checks)) return checks;
  return checks.map((entry, i) => {
    if (isMap(entry) && Array.isArray(entry["any-of"])) return { ...entry, "any-of": withSchemas(entry["any-of"], `${where}, check ${i + 1}`, file, read) };
    const ref = isMap(entry) ? entry["json-schema"] : undefined;
    if (!isSchemaRef(ref)) return entry;
    const found = readSchema(ref, `${where}, check ${i + 1}: "json-schema"`, file, read);
    return { ...(entry as object), "json-schema": "accepts" in found ? found.accepts : (unwrapFormat(found.written)?.schema ?? found.written) };
  });
}

/** The app's other files, for code that imports what it uses from them. */
function appFiles(path: string, read: ReadText): AppFiles {
  return {
    path,
    read: (other) => {
      try {
        return read(other);
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * What the app's tools gave back, written as
 *   tool-results:
 *     - { call: get_order, args: { order_id: "123" }, result: { status: shipped } }
 * A list inside the list holds calls the model made at once, in one message.
 * `fails: timed out` in place of a result is a call that went wrong.
 * A result is text, { file: path } or any other value, which is sent as JSON. Texts can use the case's vars.
 */
function toolResultsOf(value: unknown, vars: Record<string, string>, tools: Tool[], where: string, file: string, read: ReadText): ToolResult[] {
  if (value === undefined || value === null) return [];
  const shape = `"tool-results" must be a list like - { call: get_order, args: { order_id: "123" }, result: { status: shipped } }`;
  if (!Array.isArray(value) || !value.length) throw new SuiteError(`${where}: ${shape}`);
  if (value.some((step) => Array.isArray(step) && !step.length)) throw new SuiteError(`${where}: ${shape}`);
  const calls = value.flatMap((step) => (Array.isArray(step) ? step.map((entry, n) => ({ entry, together: n > 0 })) : [{ entry: step, together: false }]));
  return calls.map(({ entry, together }, i): ToolResult => {
    const at = `${where}, tool result ${i + 1}`;
    if (!isMap(entry) || typeof entry.call !== "string" || !entry.call.trim() || (entry.result === undefined) === (entry.fails === undefined)) throw new SuiteError(`${at}: ${shape}`);
    checkKeys(entry, ["call", "args", "result", "fails"], at);
    const name = entry.call.trim();
    if (!tools.some((tool) => tool.name === name)) throw new SuiteError(`${where}: "tool-results" names "${name}", but ${tools.length ? `the file's tools are ${tools.map((t) => t.name).join(", ")}` : 'the file has no "tools:" list'}`);
    const args = entry.args ?? {};
    if (!isMap(args)) throw new SuiteError(`${at}: "args" must be a map of argument: value`);
    return { name, input: fillDeep(args, vars, where), ...givenOf(entry, vars, at, file, read), ...(together ? { together: true as const } : {}) };
  });
}

/** The case's vars in every text of a value. Done before it becomes JSON, so a value with quotes in it can't break the JSON. */
function fillDeep(v: unknown, vars: Record<string, string>, where: string): unknown {
  if (typeof v === "string") return render(v, vars, where);
  if (Array.isArray(v)) return v.map((x) => fillDeep(x, vars, where));
  return isMap(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillDeep(x, vars, where)])) : v;
}

/** What a tool gave back, as the model gets it: text, a file's text, or any other value as JSON. */
function resultText(value: unknown, vars: Record<string, string>, at: string, file: string, read: ReadText): string {
  if (isFileRef(value)) {
    const path = resolveFileRef(value.file, file);
    try {
      return read(path);
    } catch {
      throw new SuiteError(`${at}: "result" points to ${value.file}, which could not be read (looked for ${path})`);
    }
  }
  const filled = fillDeep(value, vars, at);
  return typeof filled === "string" ? filled : JSON.stringify(filled);
}

/** One outcome of a call: `result: ...`, or `fails: timed out`. */
function givenOf(entry: Record<string, unknown>, vars: Record<string, string>, at: string, file: string, read: ReadText): Given {
  if (!("fails" in entry)) return { result: resultText(entry.result, vars, at, file, read) };
  if (typeof entry.fails !== "string" || !entry.fails.trim()) throw new SuiteError(`${at}: "fails" must be the error the model gets, e.g. fails: timed out`);
  return { result: render(entry.fails, vars, at), failed: true };
}

/** The keys that say what a call gets; an entry has one of them. */
const GIVES = ["result", "fails", "in-turn"];

/**
 * `mock-tools:` what each tool gives back when the model calls it:
 *   mock-tools:
 *     get_order: { status: shipped, eta: Friday }       # text, { file: ... } or any other value, for every call
 *     find_customer:                                    # or by the arguments; the first that fits is used
 *       - { args: { email: { icontains: "@acme.com" } }, result: { id: 7 } }
 *       - { result: { error: not found } }
 *     check_refund: { in-turn: [{ result: pending }, { result: done }] }   # the first call, the second and every later one
 */
function mocksOf(value: unknown, vars: Record<string, string>, tools: Tool[], where: string, file: string, read: ReadText): Mock[] {
  if (value === undefined || value === null) return [];
  if (!isMap(value)) throw new SuiteError(`${where}: "mock-tools" must be a map of tool: what it gives back, e.g. get_order: { status: shipped }`);
  return Object.entries(value).flatMap(([tool, given]): Mock[] => {
    const at = `${where}, mock-tools ${tool}`;
    if (!tools.some((t) => t.name === tool)) throw new SuiteError(`${where}: "mock-tools" names "${tool}", but ${tools.length ? `the file's tools are ${tools.map((t) => t.name).join(", ")}` : 'the file has no "tools:" list'}`);
    // a list of other things is what the tool gives back, like search results
    const entry = (g: unknown): g is Record<string, unknown> => isMap(g) && GIVES.filter((k) => k in g).length === 1 && Object.keys(g).every((k) => k === "args" || GIVES.includes(k));
    const alone = isMap(given) && /^(?:in-turn|fails)$/.test(Object.keys(given).join());
    const byArgs = Array.isArray(given) && given.length > 0 && given.every(entry);
    if (!byArgs && !alone) return [{ tool, gives: [{ result: resultText(given, vars, at, file, read) }] }];
    return ((alone ? [given] : given) as Record<string, unknown>[]).map(({ args, ...gives }, i) => {
      const nth = alone ? at : `${at}, result ${i + 1}`;
      const turns = gives["in-turn"];
      if (turns !== undefined && !(Array.isArray(turns) && turns.length && turns.every((t) => entry(t) && !("args" in t) && !("in-turn" in t)))) throw new SuiteError(`${nth}: "in-turn" must be a list of what each call gets, e.g. in-turn: [{ result: pending }, { result: done }]`);
      if (args !== undefined && !isMap(args)) throw new SuiteError(`${nth}: "args" must be a map of argument: value`);
      // filled as in a tool-call check, where a var that reads as a number also matches the number
      const wanted = args && ((fillEntry({ "tool-call": { name: tool, args } }, vars, new Set(Object.keys(vars)), nth) as { "tool-call": { args: Record<string, unknown> } })["tool-call"].args);
      try {
        for (const [arg, want] of Object.entries(wanted ?? {})) checkMatcher(want, `${nth}: args.${arg}`);
      } catch (error) {
        throw error instanceof CheckError ? new SuiteError(error.message) : error;
      }
      return { tool, ...(wanted ? { args: wanted } : {}), gives: ((turns as Record<string, unknown>[] | undefined) ?? [gives]).map((g) => givenOf(g, vars, nth, file, read)) };
    });
  });
}

const TOOL_SHAPE = `each tool needs a name, and may have a description and input_schema (or parameters), e.g.
  tools:
    - name: get_order
      description: Look up an order by its number
      input_schema: { type: object, properties: { order_id: { type: string } }, required: [order_id] }`;

/**
 * The tools a test offers the model, as the app defines them. Claude's shape (input_schema), OpenAI's shape
 * (parameters) and OpenAI's `type: function` entries, of its chat API and of its Responses API, all work, so a definition can be
 * pasted from the app as it is.
 */
function toolsOf(value: unknown, where: string, read: ReadText): Tool[] {
  if (value === undefined || value === null) return [];
  // the app's own tool definitions, from a JSON or YAML file: a list, or a request body with a "tools" list
  if (isToolsRef(value)) {
    const path = resolveFileRef(value.file, where);
    let text: string;
    try {
      text = read(path);
    } catch {
      throw new SuiteError(`${where}: "tools" points to ${value.file}, which could not be read (looked for ${path})`);
    }
    if (value.strict !== undefined && typeof value.strict !== "boolean") throw new SuiteError(`${where}: "tools": strict must be true or false`);
    if (value.strict) return toolsOf({ file: value.file, ...(value.name !== undefined ? { name: value.name } : {}) }, where, read).map((t) => strictTool(t, text, value));
    if (value.name !== undefined) {
      // a Python tool may use a Pydantic model or Enum it imports from another file of the app
      const files = appFiles(path, read);
      return toolsOf(toolsFromCode(text, value.file, value.name, where, files), `${where} (tools from ${value.file})`, read);
    }
    let data: unknown;
    try {
      data = parse(text);
    } catch (error) {
      throw new SuiteError(`${where}: ${value.file} is not valid JSON or YAML: ${(error as Error).message.split("\n")[0]}`);
    }
    const list = data && typeof data === "object" && !Array.isArray(data) && "tools" in data ? (data as { tools: unknown }).tools : data;
    if (!Array.isArray(list)) throw new SuiteError(`${where}: ${value.file} must hold a list of tools, or a map with a "tools" list`);
    return toolsOf(list, `${where} (tools from ${value.file})`, read);
  }
  if (!Array.isArray(value) || !value.length) throw new SuiteError(`${where}: "tools" must be a list; ${TOOL_SHAPE}`);
  // a list may mix tools written out with references to the app's files: [{ file: a.ts, name: x }, { name: y }]
  const tools = value.flatMap((entry, i): Tool[] => (isToolsRef(entry) ? toolsOf(entry, where, read) : [oneTool(entry, `${where}: tool ${i + 1}`)]));
  const names = new Set<string>();
  for (const t of tools) {
    if (names.has(t.name)) throw new SuiteError(`${where}: two tools are called "${t.name}"`);
    names.add(t.name);
  }
  return tools;
}

function oneTool(entry: unknown, at: string): Tool {
  let t = entry as Record<string, unknown>;
  if (t && typeof t === "object" && t.type === "function" && t.function && typeof t.function === "object") t = t.function as Record<string, unknown>;
  if (!t || typeof t !== "object" || Array.isArray(t) || typeof t.name !== "string") throw new SuiteError(`${at}: ${TOOL_SHAPE}`);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(t.name)) throw new SuiteError(`${at}: tool name "${t.name}" may only use letters, digits, _ and -, up to 64 characters`);
  // OpenAI's Responses API has type: function beside the name; Claude's own word for such a tool is custom
  const plain = t.type === "function" || t.type === "custom";
  // Claude's prompt caching and streaming settings change the price and the speed of a call, not what the model is asked
  const extra = Object.keys(t).filter((k) => !(k === "type" && plain) && !["name", "description", "input_schema", "parameters", "strict", "cache_control", "eager_input_streaming"].includes(k));
  if (extra.length) throw new SuiteError(`${at} ("${t.name}"): unknown field ${extra.map((k) => `"${k}"`).join(", ")}; ${TOOL_SHAPE}`);
  if (t.description !== undefined && typeof t.description !== "string") throw new SuiteError(`${at} ("${t.name}"): "description" must be text`);
  const schema = t.input_schema ?? t.parameters ?? { type: "object", properties: {} };
  if (!schema || typeof schema !== "object" || Array.isArray(schema) || (schema as Record<string, unknown>).type !== "object") {
    throw new SuiteError(`${at} ("${t.name}"): its input_schema must be a JSON Schema with type: object`);
  }
  return { name: t.name, ...(typeof t.description === "string" ? { description: t.description } : {}), schema: schema as Record<string, unknown> };
}

/**
 * `strict: true` sends a tool as OpenAI's strict mode needs it, the way openai-python's pydantic_function_tool() does,
 * for apps that wrap a model in that call where the request is made. A Pydantic model's docstring stays in its schema
 * too, as there.
 */
function strictTool(tool: Tool, source: string, ref: { file: string; name?: string | string[] }): Tool {
  const model = languageOf(ref.file) === "python" && pythonDefinition(source, tool.name) === "class" && tool.description;
  return { ...tool, schema: strictSchema(model ? { ...tool.schema, description: tool.description } : tool.schema) };
}

/**
 * `tools: { file: tools.json }`, or `{ file: app/tools.py, name: TOOLS }` (or a list of names) for tools kept in code,
 * either with `strict: true`.
 */
function isToolsRef(value: unknown): value is { file: string; name?: string | string[]; strict?: unknown } {
  if (isFileRef(value)) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { strict, ...v } = value as Record<string, unknown>;
  if (strict !== undefined && Object.keys(v).length === 1 && typeof v.file === "string") return true;
  const names = Array.isArray(v.name) ? v.name : [v.name];
  return Object.keys(v).length === 2 && typeof v.file === "string" && names.length > 0 && names.every((n) => typeof n === "string" && n);
}

/**
 * The tools a constant (or several) in the app's Python or JS/TS code holds: a list of tools, one tool, or a request
 * body with a "tools" list. Several names are joined, for apps that keep each tool in its own constant.
 */
function toolsFromCode(source: string, ref: string, name: string | string[], where: string, files: AppFiles): unknown[] {
  if (!languageOf(ref)) throw new SuiteError(`${where}: "tools" has a name, which reads a constant from Python or JS/TS code, but ${ref} is not code. Leave name out for a JSON or YAML file`);
  return (Array.isArray(name) ? name : [name]).flatMap((n) => {
    let data: unknown;
    try {
      data = extractData(source, n, ref, files).value;
    } catch (error) {
      if (error instanceof CodeError) throw new SuiteError(`${where}: "tools": ${error.message}`);
      throw error;
    }
    const list = toolList(data, n);
    if (typeof list === "string") throw new SuiteError(`${where}: "tools": ${list}`);
    if (!list) throw new SuiteError(`${where}: "tools": ${n} in ${ref} holds ${JSON.stringify(data)}, not a tool or a list of tools`);
    return list;
  });
}

/**
 * The tools in a constant's value. A tool() call (AI SDK, LangChain) has no name of its own unless it gives one: it
 * is named after its constant, or its key in a map of tools ({ getWeather: tool({...}) }), as the AI SDK does.
 */
export function toolList(data: unknown, name: string): unknown[] | string | undefined {
  const named = (tool: unknown, as: string) => (isAiTool(tool) && tool.name === undefined ? { name: as, ...tool } : tool);
  if (isAiTool(data)) return [named(data, name)];
  if (Array.isArray(data)) {
    const unnamed = data.findIndex((t) => isAiTool(t) && t.name === undefined);
    return unnamed < 0 ? data : `tool ${unnamed + 1} in ${name} is a tool() without a name; point at the constant that holds it, or at a map of tools`;
  }
  if (!data || typeof data !== "object") return undefined;
  const entries = Object.entries(data);
  if (entries.length && entries.every(([, t]) => isAiTool(t))) return entries.map(([key, t]) => named(t, key));
  if (Array.isArray((data as { tools?: unknown }).tools)) return toolList((data as { tools: unknown }).tools, name);
  return [data];
}

function isAiTool(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !!(value as Record<symbol, unknown>)[AI_TOOL];
}

/** A var value `{ file: path }` reads the value from a file, e.g. a long article to summarize. */
function isFileRef(value: unknown): value is { file: string } {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && typeof (value as { file?: unknown }).file === "string";
}

/** A var value `{ file: ../config/agents.yaml, name: writer.goal }`: a text of the app, by its name in code or a config file. */
function isNamedText(value: unknown): value is { file: string; name: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { file, name, ...rest } = value as Record<string, unknown>;
  // any other map is sent as JSON, also one that happens to have a file and a name
  return typeof file === "string" && typeof name === "string" && !!name && !!(languageOf(file) || isConfigFile(file)) && Object.keys(rest).every((k) => k === "format" || k === "return");
}

/** `texts` gets the names of the vars that are texts of the app: their own {{placeholders}} are filled with the other vars. */
function varsOf(value: unknown, where: string, file: string, read: ReadText, texts = new Set<string>()): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new SuiteError(`${where}: "vars" must be a map of name: value`);
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => {
      if (typeof v === "string") return [k, v];
      // `name:` with nothing after it is an empty value, as an empty CSV cell is, not the word null
      if (v === null) return [k, ""];
      if (isNamedText(v)) {
        texts.add(k);
        return [k, textOf(v, `var ${k}`, file, read)!];
      }
      if (isFileRef(v)) {
        const path = resolveFileRef(v.file, file);
        try {
          return [k, read(path)];
        } catch {
          throw new SuiteError(`${where}: var "${k}" points to ${v.file}, which could not be read (looked for ${path})`);
        }
      }
      return [k, JSON.stringify(v)];
    }),
  );
}

/**
 * Reads a file that a test file points to. `path` is already resolved against the test file's folder. An image or a PDF
 * is not text, so it is asked for as base64.
 */
export type ReadText = (path: string, encoding?: "utf8" | "base64") => string;

export interface ParseOptions {
  /** How to read `{ file: ... }` references (default: from disk). `--compare <ref>` reads them from git. */
  read?: ReadText;
  /**
   * Skip settings regressly doesn't know instead of refusing the file. For test files read from an older commit:
   * a typo there can't be fixed any more, and must not block the change that fixes it.
   */
  ignoreUnknown?: boolean;
}

const readFromDisk: ReadText = (path, encoding = "utf8") => readFileSync(path, encoding);

/**
 * Resolve a `{ file: path }` reference against the test file's folder, so a test can use the real prompt from the
 * app's code instead of a copy that drifts. The path must be relative and stay inside the folder regressly runs in
 * (the project), so a test file can't send ~/.ssh or similar to a model.
 */
export function resolveFileRef(ref: string, file: string): string {
  if (isAbsolute(ref)) throw new SuiteError(`${file}: "${ref}" must be a path relative to the test file, not an absolute path`);
  const path = normalize(join(dirname(file), ref));
  const rel = relative(process.cwd(), resolve(path));
  if (rel === "" || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) throw new SuiteError(`${file}: "${ref}" points outside the project folder`);
  return path;
}

/**
 * `attach:` holds the images and PDFs the app sends with the prompt: a path or a list of paths, next to the test file.
 * A path can use the case's vars, so `attach: "photos/{{photo}}"` works for every row of a CSV. One that comes out empty
 * is left out: a row without a photo.
 */
function attachmentsOf(value: unknown, vars: Record<string, string>, where: string, file: string, read: ReadText): Attachment[] {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.flatMap((entry): Attachment[] => {
    if (typeof entry !== "string") throw new SuiteError(`${where}: "attach" must be an image or PDF file, or a list of them, e.g. attach: [fixtures/receipt.jpg]`);
    const open = placeholders(entry).find((name) => !Object.hasOwn(vars, name));
    if (open) throw new SuiteError(`${where}: "attach" uses {{${open}}} but the case has no var called "${open}"`);
    const ref = render(entry, vars, where).trim();
    if (!ref) return [];
    if (/^https?:/i.test(ref)) throw new SuiteError(`${where}: "attach" takes files, not addresses, since what is at ${ref} can change. Save it next to the test file`);
    const path = resolveFileRef(ref, file);
    let data: string;
    try {
      data = read(path, "base64");
    } catch {
      throw new SuiteError(`${where}: "attach" points to ${ref}, which could not be read (looked for ${path})`);
    }
    const type = mediaType(data);
    if (!type) throw new SuiteError(`${where}: "attach": ${ref} is not a PNG, JPEG, GIF, WebP or PDF file. For a text file, use a var: { file: ${ref} }`);
    return [{ name: basename(path), type, data }];
  });
}

/** `app-files:` a file or folder of the app, or a list of them, from the test file. The project's own folder is fine too. */
function appFilesOf(value: unknown, file: string): string[] {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.map((entry) => {
    if (typeof entry !== "string" || !entry.trim()) throw new SuiteError(`${file}: "app-files" must be a file or folder of the app, or a list of them, e.g. app-files: ../app`);
    const whole = !isAbsolute(entry) && resolve(dirname(file), entry) === process.cwd();
    return whole ? "." : normalize(resolveFileRef(entry, file)).replace(/[\\/]+$/, "");
  });
}

/** A chat with the files its messages name and the tool results they have, for a case with these vars. */
function filledChat(turns: WrittenTurn[], vars: Record<string, string>, tools: Tool[], where: string, file: string, read: ReadText): Turn[] {
  return turns.map(({ attach, results, ...turn }, i) => {
    const at = `${where}, history message ${i + 1}`;
    const attachments = attachmentsOf(attach, vars, at, file, read);
    const toolResults = toolResultsOf(results, vars, tools, at, file, read);
    return { ...turn, ...(attachments.length ? { attachments } : {}), ...(toolResults.length ? { toolResults } : {}) };
  });
}

/**
 * A field that is either text, `{ file: path }` to read the text from a file next to the test file, or
 * `{ file: path, name: x }` to read the prompt that function or variable `x` holds in Python or JS/TS code.
 * In a YAML or JSON file `x` is the keys that lead to the text: review_task.description.
 * `return: n` reads the function's nth returned prompt instead of the first.
 */
function textOf(value: unknown, field: string, file: string, read: ReadText, filled: Record<string, string> = {}): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return partsOf(value, field, file, read, filled);
  if (typeof value === "object") {
    const keys = Object.keys(value);
    const { file: ref, name, return: nth, format, jinja, "front-matter": front } = value as Record<string, unknown>;
    const extra = keys.filter((k) => k !== "file" && k !== "name" && k !== "return" && k !== "format" && k !== "jinja" && k !== "front-matter");
    if (keys.includes("front-matter") && (typeof front !== "boolean" || keys.includes("name"))) {
      throw new SuiteError(`${file}: "${field}": "front-matter" is false for a prompt file whose settings between --- lines at the top are not sent to the model`);
    }
    if (keys.includes("format") && (typeof format !== "boolean" || (keys.includes("name") && typeof ref === "string" && languageOf(ref) === "python"))) {
      throw new SuiteError(`${file}: "${field}": "format" is true for a prompt whose {placeholders} the app fills with .format() or .replace(). A prompt in Python code is read that way already`);
    }
    const blocks = jinjaBlocks(jinja);
    if (keys.includes("jinja") && (blocks === undefined || (keys.includes("name") && !(typeof ref === "string" && isConfigFile(ref))) || (jinja && format))) {
      throw new SuiteError(`${file}: "${field}": "jinja" is true for a prompt file, or a prompt in a YAML or JSON file, that the app fills in with Jinja, without "format". When the app's Jinja has them on: jinja: { trim-blocks: true, lstrip-blocks: true }`);
    }
    if (keys.includes("return") && !(Number.isInteger(nth) && (nth as number) >= 1 && keys.includes("name"))) {
      throw new SuiteError(`${file}: "${field}": "return" picks which return of the function "name" to read, as a number from 1, e.g. return: 2`);
    }
    const named = !extra.length && keys.includes("name") && typeof name === "string" && !!name;
    if (((!extra.length && !keys.includes("name")) || named) && typeof ref === "string" && ref) {
      const path = resolveFileRef(ref, file);
      let text: string;
      try {
        text = read(path);
      } catch {
        throw new SuiteError(`${file}: "${field}" points to ${ref}, which could not be read (looked for ${path})`);
      }
      if (front === false) text = withoutFrontMatter(text);
      const inConfig = named && isConfigFile(ref);
      if (inConfig) {
        if (nth !== undefined) throw new SuiteError(`${file}: "${field}": "return" picks a return of a function, and ${ref} has none`);
        try {
          text = configText(text, name as string, ref);
        } catch (error) {
          if (error instanceof ConfigTextError) throw new SuiteError(`${file}: "${field}": ${error.message}`);
          throw error;
        }
      }
      if (!named || inConfig) {
        if (!jinja) return format ? fromFormat(text) : text;
        try {
          return asJinja(text, includeFrom(read), path, blocks);
        } catch (error) {
          if (!(error instanceof JinjaError)) throw error;
          throw new SuiteError(`${file}: "${field}": ${ref} is ${error.message}. jinja: true reads {{ name }}, if, elif, else, for, set and include; put the finished text in the test file instead`);
        }
      }
      // a prompt kept in the app's code: read the string that function or variable holds
      try {
        const found = extractPrompt(text, name as string, ref, (nth as number | undefined) ?? 1, importsOf(appFiles(path, read)));
        Object.assign(filled, found.filled);
        return format ? fromFormat(found.template, found.vars) : found.template;
      } catch (error) {
        if (error instanceof CodeError) throw new SuiteError(`${file}: "${field}": ${error.message}`);
        throw error;
      }
    }
  }
  throw new SuiteError(`${file}: "${field}" must be text, { file: path/to/${field}.md }, { file: app/prompts.py, name: the_function_or_variable }, or { file: config/tasks.yaml, name: review_task.description }`);
}

/**
 * A prompt the app puts together from parts when it runs: a list of texts and references, joined with an empty line, as
 * "\n\n".join(parts) does. Line ends around a part don't count, since a file mostly ends with one.
 */
function partsOf(parts: unknown[], field: string, file: string, read: ReadText, filled: Record<string, string>): string {
  if (!parts.length) throw new SuiteError(`${file}: "${field}" is an empty list. Give it the parts of the prompt, each a text or { file: ... }`);
  return parts
    .map((part, i) => {
      const text = Array.isArray(part) ? undefined : textOf(part, `${field}, part ${i + 1}`, file, read, filled);
      if (text === undefined) throw new SuiteError(`${file}: "${field}", part ${i + 1} must be text or { file: ... }`);
      if (isJinja(text)) throw new SuiteError(`${file}: "${field}", part ${i + 1}: "jinja" works for a prompt that is one file, not for a part of a list`);
      return text.replace(/^[\r\n]+|\s+$/g, "");
    })
    .join("\n\n");
}

/** A case as written, and the file its own { file: ... } paths start from. */
interface RawCase {
  entry: unknown;
  from: string;
}

/** What `jinja:` says: true or false, or the settings of the app's Jinja. Undefined when it is something else. */
function jinjaBlocks(value: unknown): Blocks | undefined {
  if (typeof value === "boolean") return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  if (!entries.length || !entries.every(([k, v]) => (k === "trim-blocks" || k === "lstrip-blocks") && typeof v === "boolean")) return undefined;
  const { "trim-blocks": trim, "lstrip-blocks": lstrip } = value as Record<string, boolean>;
  return { trim, lstrip };
}

/**
 * The suite's cases: written in the test file, read from data files (`cases: { file: questions.csv }`), or a list
 * that mixes both.
 */
function rawCases(value: unknown, file: string, read: ReadText): RawCase[] {
  if (isFileRef(value)) {
    const path = resolveFileRef(value.file, file);
    let text: string;
    try {
      text = read(path);
    } catch {
      throw new SuiteError(`${file}: "cases" points to ${value.file}, which could not be read (looked for ${path})`);
    }
    try {
      // a list of cases that several test files share, written like those in a test file
      const list = /\.ya?ml$/i.test(path) ? parseYaml(text) : undefined;
      return readDataset(text, path, list).map((entry) => ({ entry, from: path }));
    } catch (error) {
      if (isYamlError(error)) throw new SuiteError(`${file}: "cases": ${value.file} is not valid YAML: ${yamlProblem(error, text)}`);
      if (error instanceof SuiteError) throw new SuiteError(`${file}: "cases": ${value.file}: ${error.message}`);
      if (error instanceof DatasetError) throw new SuiteError(`${file}: "cases": ${value.file}: ${error.message}`);
      throw error;
    }
  }
  if (!Array.isArray(value) || value.length === 0) throw new SuiteError(`${file}: "cases" needs at least one case, or { file: cases.csv }`);
  return value.flatMap((entry) => (isFileRef(entry) ? rawCases(entry, file, read) : [{ entry, from: file }]));
}

/**
 * YAML reads 1.10 as the number 1.1, 007 as 7, and rounds a 20-digit id. In a place that holds text (a var, a text to
 * look for) such a number is kept as it was written.
 */
function keepWritten(node: unknown): void {
  if (isScalar(node) && typeof node.value === "number" && node.source !== undefined && String(node.value) !== node.source) node.value = node.source;
}

/**
 * "contains: order #1" holds only "order": in YAML the rest is a comment. Nobody writes a comment that starts with a number
 * right after the #, so a text that ends this way was cut by accident.
 */
function notCut(node: unknown): void {
  const number = isScalar(node) && typeof node.value === "string" && node.type === "PLAIN" ? /^\d+\b/.exec(node.comment ?? "")?.[0] : undefined;
  if (number) throw new SuiteError(`"${(node as { value: string }).value} #${number}" is cut at the #, which starts a comment in YAML; put quotes around the text`);
}

const isYamlError = (error: unknown): boolean => error instanceof YAMLError;

/** A test file as plain data, or the error of the YAML parser. */
function parseYaml(text: string): unknown {
  // merge: "<<: *shared" puts a shared map into this one, the usual way to reuse vars in YAML
  const doc = parseDocument(text, { merge: true });
  // "prompt: !important: be kind" is a tag in YAML, and the word would be gone from the text without a sound
  const lost = doc.errors[0] ?? doc.warnings.find((w) => w.code === "TAG_RESOLVE_FAILED");
  if (lost) throw lost;
  visit(doc, { Scalar: (_, node) => notCut(node) });
  const root = doc.contents;
  if (isYamlMap(root) || isSeq(root)) {
    // a file with only a list holds cases that test files share
    const cases = isSeq(root) ? root : root.get("cases", true);
    for (const part of [root, ...(isSeq(cases) ? cases.items : [])]) {
      if (!isYamlMap(part)) continue;
      // numbers inside a list or map stay numbers: those are sent as JSON
      const vars = part.get("vars", true);
      if (isYamlMap(vars)) for (const pair of vars.items) keepWritten(pair.value);
      const history = part.get("history", true);
      for (const turn of isSeq(history) ? history.items : []) if (isYamlMap(turn)) for (const pair of turn.items) keepWritten(pair.value);
      const expect = part.get("expect", true);
      const checks = isSeq(expect) ? [...expect.items] : [];
      const then = part.get("then", true);
      for (const step of isSeq(then) ? then.items : []) {
        if (!isYamlMap(step)) continue;
        for (const pair of step.items) if (String(pair.key) === "user") keepWritten(pair.value);
        const own = step.get("expect", true);
        if (isSeq(own)) checks.push(...own.items);
      }
      // grows while it is read: the checks inside an any-of come after the others
      for (const check of checks) {
        for (const pair of isYamlMap(check) ? check.items : []) {
          if (String(pair.key) === "any-of" && isSeq(pair.value)) checks.push(...pair.value.items);
          if (!TEXT_CHECKS.includes(String(pair.key))) continue;
          if (isSeq(pair.value)) pair.value.items.forEach(keepWritten);
          else keepWritten(pair.value);
        }
      }
    }
  }
  return doc.toJS();
}

/** A name as written. YAML reads `name: 404` as a number and `name: true` as a boolean, and both are fine names. */
function nameOf(value: unknown): string | undefined {
  const name = typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value).trim() : "";
  return name || undefined;
}

/** Parse and validate one suite. Errors name the file and the case, in words a person can act on. */
export function parseSuite(text: string, file: string, options: ParseOptions = {}): Suite {
  const read = options.read ?? readFromDisk;
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    if (error instanceof SuiteError) throw new SuiteError(`${file}: ${error.message}`);
    throw new SuiteError(`${file} is not valid YAML: ${yamlProblem(error, text)}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SuiteError(`${file}: expected a map with "prompt" and "cases"`);
  const s = raw as Record<string, unknown>;
  if (!options.ignoreUnknown) checkKeys(s, SUITE_KEYS, file);
  // vars that stand for code in a prompt read from the app, e.g. date_today for {date.today()}
  const filled: Record<string, string> = {};
  s.prompt = textOf(s.prompt, "prompt", file, read, filled);
  s.system = textOf(s.system, "system", file, read, filled);
  if (typeof s.prompt !== "string" || !s.prompt.trim()) throw new SuiteError(`${file}: "prompt" is missing`);
  const written = rawCases(s.cases, file, read);
  const temperature = s.temperature === undefined ? 0 : Number(s.temperature);
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw new SuiteError(`${file}: "temperature" must be between 0 and 2`);
  for (const key of ["model", "judge-model"]) {
    if (s[key] !== undefined && s[key] !== null && (typeof s[key] !== "string" || !s[key].trim())) throw new SuiteError(`${file}: "${key}" must be a model, written as provider:model, e.g. anthropic:claude-haiku-5-5`);
  }
  // generous by default: on thinking models, reasoning counts toward the limit, and a cut-off answer fails checks
  const maxTokens = s["max-tokens"] === undefined ? 16000 : Number(s["max-tokens"]);
  if (!Number.isInteger(maxTokens) || maxTokens < 1) throw new SuiteError(`${file}: "max-tokens" must be a whole number above 0`);
  if (s.effort !== undefined && !EFFORTS.includes(s.effort as Effort)) throw new SuiteError(`${file}: "effort" must be one of ${EFFORTS.join(", ")}`);

  // vars every case gets, e.g. the company name; a case's own vars win
  const sharedTexts = new Set<string>();
  const sharedVars = varsOf(s.vars, file, file, read, sharedTexts);
  const history = historyOf(s.history, file) ?? [];
  const tools = toolsOf(s.tools, file, read);
  const outputSchema = outputSchemaOf(s["output-schema"], file, read);
  const appPaths = appFilesOf(s["app-files"], file);
  const names = new Set<string>();
  const cases = written.map(({ entry: c, from }, i): Case => {
    if (!c || typeof c !== "object") throw new SuiteError(`${file}, case ${i + 1}: expected a map with "vars" and "expect"`);
    const entry = c as Record<string, unknown>;
    const name = nameOf(entry.name) ?? `case ${i + 1}`;
    if (names.has(name)) throw new SuiteError(`${file}: two cases are called "${name}". Names must be unique so results can be compared.`);
    names.add(name);
    const where = `${from}, case "${name}"`;
    if (!options.ignoreUnknown) checkKeys(entry, CASE_KEYS, where);
    const ownTexts = new Set<string>();
    const ownVars = varsOf(entry.vars, where, from, read, ownTexts);
    const vars = { ...sharedVars, ...ownVars };
    const appTexts = [...new Set([...ownTexts, ...[...sharedTexts].filter((key) => !Object.hasOwn(ownVars, key))])];
    const given = { ...vars };
    for (const key of appTexts) {
      const open = placeholders(vars[key]).find((name) => !Object.hasOwn(given, name));
      if (open) throw new SuiteError(`${where}: var "${key}" uses {{${open}}} but the case has no var called "${open}"`);
      vars[key] = render(vars[key], given, where);
    }
    const own = historyOf(entry.history, where);
    const next = stepsOf(entry.then, where, options.ignoreUnknown);
    // every placeholder the case doesn't fill, named at once, so a prompt from code with several is fixed in one go
    const texts = [s.prompt as string, ...(typeof s.system === "string" ? [s.system] : []), ...(own ?? history).map((t) => t.content), ...next.map((t) => t.user)];
    const missing = [...new Set(texts.flatMap((t) => (isJinja(t) ? jinjaMissing(t, vars, where) : placeholders(t))))].filter((key) => !Object.hasOwn(vars, key));
    if (missing.length === 1 && !Object.hasOwn(filled, missing[0])) {
      throw new SuiteError(`${where}: the prompt uses {{${missing[0]}}} but the case has no var called "${missing[0]}"`);
    }
    if (missing.length) {
      const lines = missing.map((key) => `  ${key}${Object.hasOwn(filled, key) ? `  (the app's code fills it with ${filled[key]}; give it a fixed value)` : ""}`);
      throw new SuiteError(`${where}: the prompt uses ${missing.length === 1 ? "a var" : `${missing.length} vars`} the case doesn't set:\n${lines.join("\n")}\nAdd ${missing.length === 1 ? "it" : "them"} to the case's vars, or to the file's vars block if every case uses the same value.`);
    }
    if (!isJinja(s.prompt as string) && !render(s.prompt as string, vars, where).trim()) {
      const empty = placeholders(s.prompt as string);
      throw new SuiteError(`${where}: the prompt is empty, and a model needs something to answer. Give ${empty.map((key) => `"${key}"`).join(" and ")} a text`);
    }
    const ownFiles = entry.attach !== undefined;
    // the file's own chat is copied to the case only when it has files or tool results, which can differ by case
    const chat = own ? filledChat(own, vars, tools, where, from, read) : history.some((t) => t.attach || t.results) ? filledChat(history, vars, tools, where, file, read) : undefined;
    const attachments = ownFiles ? attachmentsOf(entry.attach, vars, where, from, read) : attachmentsOf(s.attach, vars, where, file, read);
    const toolResults = toolResultsOf(entry["tool-results"], vars, tools, where, from, read);
    const ownMocks = mocksOf(entry["mock-tools"], vars, tools, where, from, read);
    // a tool the case answers for itself doesn't fall back on the file's results
    const mocks = [...ownMocks, ...mocksOf(s["mock-tools"], vars, tools, where, file, read).filter((m) => !ownMocks.some((o) => o.tool === m.tool))];
    const caseVars = new Set(Object.keys(vars));
    const checksAt = (checks: unknown, at: string) => checksOf(fillAll(withSchemas(checks, at, from, read), vars, caseVars, at), at);
    const then = next.map((step, n): Step => {
      const at = `${where}, then ${n + 1}`;
      const files = attachmentsOf(step.attach, vars, at, from, read);
      return { user: step.user, ...(files.length ? { attachments: files } : {}), expect: checksAt(step.expect, at) };
    });
    return { name, vars, ...(chat ? { history: chat } : {}), ...(attachments.length ? { attachments } : {}), ...(toolResults.length ? { toolResults } : {}), ...(mocks.length ? { mocks } : {}), expect: checksAt(entry.expect, where), ...(then.length ? { then } : {}) };
  });

  // a shared check that uses a case's var, e.g. - icontains: "{{expected}}", becomes a check of each case
  const known = new Set(cases.flatMap((c) => Object.keys(c.vars)));
  s.expect = withSchemas(s.expect, file, file, read);
  const all = Array.isArray(s.expect) ? s.expect : [];
  const usesVars = (entry: unknown): boolean =>
    typeof entry === "string" ? [...entry.matchAll(PLACEHOLDER)].some((m) => known.has(m[1])) : !!entry && typeof entry === "object" && Object.values(entry).some(usesVars);
  const shared = checksOf(Array.isArray(s.expect) ? all.filter((e) => !usesVars(e)) : s.expect, file);
  const perCase = all.filter(usesVars);
  for (const c of cases) {
    const where = `${file}, case "${c.name}"`;
    if (perCase.length) for (const { expect } of [c, ...(c.then ?? [])]) expect.unshift(...checksOf(fillAll(perCase, c.vars, known, where), where));
  }
  for (const c of cases) {
    if (!shared.length && ![c, ...(c.then ?? [])].some((part) => part.expect.length)) throw new SuiteError(`${file}, case "${c.name}": has nothing to check. Add an "expect" list.`);
  }
  // what a picture or a PDF says can't be read here, so every number the model takes from it would look made up
  for (const c of cases) {
    const files = c.attachments?.length || [...(c.history ?? []), ...(c.then ?? [])].some((t) => t.attachments?.length);
    if (files && flatChecks([...shared, ...c.expect, ...(c.then ?? []).flatMap((t) => t.expect)]).some((check) => check.type === "no-new")) {
      throw new SuiteError(`${file}, case "${c.name}": "no-new" compares the answer with the text that was sent, and can't read the attached files. Use a "judge" check, which sees them`);
    }
  }
  // a tool check must name a tool the model is offered, or it could never pass (or never fail)
  const toolNames = tools.map((t) => t.name);
  for (const [where, checks] of [[file, shared], ...cases.map((c) => [`${file}, case "${c.name}"`, [c, ...(c.then ?? [])].flatMap((part) => part.expect)] as const)] as const) {
    for (const check of flatChecks(checks)) {
      const named = check.type === "tool-call" ? [check.name] : check.type === "no-tool-call" || check.type === "tool-order" ? check.names : [];
      if (isToolCheck(check) && !tools.length) {
        throw new SuiteError(`${where}: "${check.type}" needs the tools the model may call; add a "tools:" list to the file`);
      }
      if (check.type === "valid-tool-calls") {
        for (const tool of tools) {
          try {
            validateSchema(tool.schema);
          } catch (error) {
            if (!(error instanceof SchemaError)) throw error;
            throw new SuiteError(`${where}: "valid-tool-calls" can't check ${tool.name}: ${error.message}`);
          }
        }
      }
      const unknown = named.find((n) => !toolNames.includes(n));
      if (unknown) throw new SuiteError(`${where}: "${check.type}" names "${unknown}", but the file's tools are ${toolNames.join(", ")}`);
    }
  }
  return {
    name: nameOf(s.name) ?? basename(file, extname(file)),
    file,
    model: typeof s.model === "string" ? s.model : undefined,
    system: typeof s.system === "string" ? s.system : undefined,
    judgeModel: typeof s["judge-model"] === "string" ? s["judge-model"] : undefined,
    prompt: s.prompt,
    temperature,
    maxTokens,
    effort: s.effort as Effort | undefined,
    history: history.map(({ role, content }) => ({ role, content })),
    tools,
    ...(outputSchema ? { outputSchema } : {}),
    ...(appPaths.length ? { appFiles: appPaths } : {}),
    expect: shared,
    cases,
  };
}

/** Is this a list of cases that test files share, and not a test file? Its first line that isn't empty or a comment starts a list. */
const holdsCases = async (path: string) => /^(?:\uFEFF)?(?:[ \t]*(?:#.*|---)?\r?\n)*-(?:\s|$)/.test(await readFile(path, "utf8").catch(() => ""));

/** Find suites: each path may be a .yaml file or a folder searched recursively. Sorted, so runs are stable. */
export async function findSuiteFiles(paths: string[]): Promise<string[]> {
  const out: string[] = [];
  async function walk(path: string) {
    const info = await stat(path).catch(() => null);
    if (!info) throw new SuiteError(`${path} does not exist`);
    if (info.isFile()) {
      // ./tests/a.yaml and tests/a.yaml are one file
      out.push(normalize(path));
      return;
    }
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (EXTENSIONS.has(extname(entry.name)) && !(await holdsCases(child))) out.push(child);
    }
  }
  for (const p of paths) await walk(p);
  return [...new Set(out)].sort();
}

/** Read every test file. `used` gets the test files and each file they read a prompt, tools or a var from, for --watch. */
export async function loadSuites(paths: string[], used?: Set<string>): Promise<Suite[]> {
  const files = await findSuiteFiles(paths);
  for (const f of files) used?.add(f);
  // added before it is read: a file that is missing now may be there the next time
  const read: ReadText | undefined = used && ((path, encoding) => {
    used.add(path);
    return readFromDisk(path, encoding);
  });
  if (!files.length) throw new SuiteError(`No test files found in ${paths.join(", ")}. Test files end in .yaml`);
  const suites = await Promise.all(files.map(async (f) => parseSuite(await readFile(f, "utf8"), f, read && { read })));
  const seen = new Map<string, string>();
  for (const s of suites) {
    const other = seen.get(s.name);
    if (other) throw new SuiteError(`${s.file} and ${other} are both called "${s.name}". Give one a different "name".`);
    seen.set(s.name, s.file);
  }
  return suites;
}

/** Keep only the cases `wanted` names, by test file name. Test files left with no cases are dropped. */
export function pickCases(suites: Suite[], wanted: Map<string, Set<string>>): Suite[] {
  return suites.map((s) => ({ ...s, cases: s.cases.filter((c) => wanted.get(s.name)?.has(c.name)) })).filter((s) => s.cases.length > 0);
}

/**
 * Keep only the cases whose name, or whose test file's name, contains `text` (any case) or one of several, e.g. to rerun one case
 * while fixing it. Test files left with no cases are dropped.
 */
export function filterSuites(suites: Suite[], text: string | string[]): Suite[] {
  const needles = [text].flat().map((t) => t.toLowerCase());
  const wanted = (name: string) => needles.some((n) => name.toLowerCase().includes(n));
  return suites
    .map((s) => (wanted(s.name) ? s : { ...s, cases: s.cases.filter((c) => wanted(c.name)) }))
    .filter((s) => s.cases.length > 0);
}

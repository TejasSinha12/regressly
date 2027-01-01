import { CodeError, WHOLE_FILE, fieldStart, languageOf, helperFunction, placesOfWord, returnedTool, tokenize, unescape, type Language, type Token, type Imports } from "./code.js";
import { dirname, join, relative, sep } from "node:path";
import { type AppFiles, type ZodTrees, importOf, insideProject, modulePaths, pythonDefinition, pythonLine, pythonTool, pythonToolCall, strictSchema } from "./pytools.js";
import { agentsPlainSchema, agentsSchema, closeObjects, outputSchema, langchainSchema, plainJson, RegexLiteral, ZodSchema, zodContinue, zodFields, zodToSchema, type ZodCall } from "./zod.js";

/**
 * Read plain data that an app keeps in its code, such as the tools it gives the model:
 *
 *   tools: { file: ../app/tools.py, name: TOOLS }
 *
 * `name` is a top-level constant whose value is a list or map written out in full: strings, numbers, true/false/null
 * (True/False/None in Python), lists and maps, in Python or JS/TS. Strings next to each other (or joined with + in
 * JS) are joined. A name that is another top-level constant in the same file is read in its place. Anything that
 * runs code (a function call, an f-string or ${...}) is refused with the line it is on, rather than guessed.
 *
 * In JS/TS, tools made with `tool({...})` (Vercel AI SDK, OpenAI Agents SDK) or `tool(fn, {...})` (LangChain) are
 * read too: their name, description and zod (or `jsonSchema(...)`) input schema, turned into JSON Schema by
 * src/zod.ts. The rest of the call (execute and other code) is skipped. A constant that is a function returning
 * `tool({...})` directly works the same way.
 */

/** Marks a tool read from a `tool(...)` call; it has no name unless the call gave one. */
export const AI_TOOL = Symbol("tool()");

/** Python calls around one tool that change only how it is sent: read through, see pythonWrapper(). */
const PY_WRAPPERS = new Set(["pydantic_function_tool", "convert_to_openai_tool"]);

/** The tool keys a test needs; the rest of a tool() call (execute, needsApproval, ...) is code, skipped. */
/** The name the OpenAI Agents SDK gives a function tool (its toFunctionToolName): spaces and other characters become _. */
function agentsToolName(name: string): string {
  return name.replace(/\s/g, "_").replace(/[^a-zA-Z0-9]/g, "_");
}

/**
 * The name of a tool()'s execute function, which the OpenAI Agents SDK uses when the tool has no name: `execute: lookup`
 * or `execute: async function lookup() {}` give "lookup"; an arrow function or a method is named "execute".
 */
function executeName(settings: string): string | undefined {
  const named = /\bexecute\s*:\s*(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/.exec(settings) ?? /\bexecute\s*:\s*(?!async\b|function\b)([A-Za-z_$][\w$]*)\s*[,}\n]/.exec(settings);
  if (named) return named[1];
  return /\bexecute\s*[:(]/.test(settings) ? "execute" : undefined;
}

const TOOL_KEYS = new Set(["name", "description", "inputSchema", "parameters", "schema", "strict"]);

/**
 * Keys that hold a tool's code next to its definition ({ name, parameters, handler: fn }). In JS/TS their value is
 * skipped and left out; the model never sees it.
 */
const HANDLER_KEYS = new Set(["handler", "execute", "run", "func", "fn", "callback", "invoke", "implementation"]);

/** LangChain JS tool classes an app's own tool class can extend. */
const LC_BASES = new Set(["StructuredTool", "Tool", "DynamicStructuredTool", "DynamicTool"]);
type LcBase = "StructuredTool" | "Tool" | "DynamicStructuredTool" | "DynamicTool";

/** The class fields that change what the model sees; the rest (clients, returnDirect, lc_name) are code. */
const CLASS_FIELDS = new Set(["name", "description", "schema"]);
const CLASS_MODIFIERS = new Set(["public", "private", "protected", "readonly", "override", "declare", "accessor", "static"]);

/**
 * A JS/TS class of this file that extends another, `class WeatherTool extends StructuredTool { name = "weather"; ... }`:
 * where the values of its name/description/schema fields start, what its constructor sets (`this.description = ...`)
 * and passes to `super({...})`, and getters for those fields (which run code).
 */
export interface JsClass {
  at: number;
  parent: string;
  fields: { key: string; value: number }[];
  /** `this.name = ...` in the constructor, in order; they run after the fields. */
  assigned: { key: string; value: number }[];
  /** Where super(...)'s first argument starts, when the constructor calls it. */
  superArg?: number;
  getters: string[];
}

function punct(t: Token | undefined, text: string): boolean {
  return !!t && t.kind === "punct" && t.text === text;
}

function word(t: Token | undefined, text?: string): boolean {
  return !!t && t.kind === "word" && (text === undefined || t.text === text);
}

/** The index of the bracket that closes tokens[open]. */
function closing(tokens: Token[], open: number): number {
  let depth = 0;
  for (let k = open; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.kind !== "punct") continue;
    if ("([{".includes(t.text)) depth++;
    else if (")]}".includes(t.text) && --depth === 0) return k;
  }
  return tokens.length - 1;
}

export function jsClass(source: string, name: string): JsClass | undefined {
  if (!placesOfWord(source, name).some((at) => /\bclass[ \t]+$/.test(source.slice(Math.max(0, at - 12), at)))) return undefined;
  const escaped = name.replace(/\$/g, "\\$");
  const m = new RegExp(`^[ \\t]*(?:export[ \\t]+)?(?:default[ \\t]+)?(?:abstract[ \\t]+)?class[ \\t]+${escaped}[ \\t]+extends[ \\t]+([A-Za-z_$][\\w$]*)`, "m").exec(source);
  if (!m) return undefined;
  const tokens = tokenize(source, "js", m.index + m[0].length);
  // past generics (StructuredTool<typeof schema>) and implements to the body
  let k = 0;
  for (let angle = 0; k < tokens.length && !(punct(tokens[k], "{") && angle === 0); k++) {
    if (punct(tokens[k], "<")) angle++;
    else if (punct(tokens[k], ">")) angle--;
  }
  const end = closing(tokens, k);
  const cls: JsClass = { at: m.index, parent: m[1], fields: [], assigned: [], getters: [] };
  let memberStart = true;
  for (let j = k + 1; j < end; j++) {
    const t = tokens[j];
    const newLine = j > k + 1 && source.slice(tokens[j - 1].end, t.start).includes("\n");
    if (newLine) memberStart = true;
    if (t.kind === "punct") {
      if ("([{".includes(t.text)) {
        j = closing(tokens, j);
        memberStart = true;
      } else memberStart = t.text === ";";
      continue;
    }
    if (!memberStart) continue;
    // modifiers: static members belong to the class, not the tool
    let s = j;
    let isStatic = false;
    while (word(tokens[s]) && CLASS_MODIFIERS.has((tokens[s] as { text: string }).text) && word(tokens[s + 1])) {
      if ((tokens[s] as { text: string }).text === "static") isStatic = true;
      s++;
    }
    const key = tokens[s] as { text: string };
    if (word(tokens[s], "get") && word(tokens[s + 1]) && punct(tokens[s + 2], "(") && CLASS_FIELDS.has((tokens[s + 1] as { text: string }).text)) {
      if (!isStatic) cls.getters.push((tokens[s + 1] as { text: string }).text);
    } else if (word(tokens[s], "constructor") && punct(tokens[s + 1], "(")) {
      const body = closing(tokens, s + 1) + 1;
      if (punct(tokens[body], "{")) {
        const bodyEnd = closing(tokens, body);
        for (let b = body + 1; b < bodyEnd; b++) {
          if (word(tokens[b], "super") && punct(tokens[b + 1], "(") && cls.superArg === undefined) cls.superArg = tokens[b + 2].start;
          if (word(tokens[b], "this") && punct(tokens[b + 1], ".") && word(tokens[b + 2]) && CLASS_FIELDS.has((tokens[b + 2] as { text: string }).text) && punct(tokens[b + 3], "=") && !punct(tokens[b + 4], "=")) {
            cls.assigned.push({ key: (tokens[b + 2] as { text: string }).text, value: tokens[b + 3].end });
          }
        }
        j = bodyEnd;
        memberStart = true;
        continue;
      }
    } else if (word(tokens[s]) && CLASS_FIELDS.has(key.text) && !isStatic) {
      // name = "x", name: string = "x", schema!: ZodObject<...> = z.object(...)
      let v = s + 1;
      if (punct(tokens[v], "?") || punct(tokens[v], "!")) v++;
      if (punct(tokens[v], ":")) {
        for (let angle = 0; v < end && !(punct(tokens[v], "=") && angle === 0 && !punct(tokens[v + 1], "=")); v++) {
          if (punct(tokens[v], ";") && angle === 0) break;
          if (punct(tokens[v], "<")) angle++;
          else if (punct(tokens[v], ">")) angle--;
          else if (tokens[v].kind === "punct" && "([{".includes((tokens[v] as { text: string }).text)) v = closing(tokens, v);
        }
      }
      if (punct(tokens[v], "=") && !punct(tokens[v + 1], "=")) cls.fields.push({ key: key.text, value: tokens[v].end });
      j = v;
    }
    memberStart = false;
  }
  return cls;
}

export interface CodeData {
  value: unknown;
  line: number;
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

/** Where the constant's value starts: `NAME = ...` in Python, `const NAME = ...` in JS/TS, at the start of a line. */
export function valueStart(source: string, name: string, language: Language): number | undefined {
  // only the places the name stands at are looked at: a scan asks this for every name of a file
  const before = language === "python" ? /^$/ : /^(?:export[ \t]+)?(?:const|let|var)[ \t]+$/;
  const after = language === "python" ? /[ \t]*(?::[^=\n]+)?=(?!=)[ \t]*/y : /[^=\n]*=(?!=)[ \t]*/y;
  for (const at of placesOfWord(source, name)) {
    if (!before.test(source.slice(source.lastIndexOf("\n", at - 1) + 1, at))) continue;
    after.lastIndex = at + name.length;
    if (after.test(source)) return after.lastIndex;
  }
  return undefined;
}

/**
 * The value a top-level constant (or a Python tool function or class) called `name` holds. `files` lets a Python tool
 * use a Pydantic model or Enum it imports from another file of the app.
 */
export function extractData(source: string, name: string, path: string, files?: AppFiles): CodeData {
  const { value, line } = readConstant(source, name, path, new Set(), files);
  return { value: plain(value), line };
}

/**
 * A constant or class that describes an answer: a zod schema (with regressly's own notes on defaults still in it), a
 * Pydantic model, a tool (not an answer at all), or plain data such as a JSON Schema written out.
 */
export function extractSchema(source: string, name: string, path: string, files?: AppFiles): { kind: "zod" | "pydantic"; schema: Record<string, unknown> } | { kind: "tool" } | { kind: "data"; value: unknown } {
  const trees: ZodTrees = { names: new Map(), defs: {} };
  const { value } = readConstant(source, name, path, new Set(), files?.trees ? { ...files, zodTrees: trees } : files);
  if (value instanceof ZodSchema) return value.plain ? { kind: "data", value: plain(value) } : { kind: "zod", schema: withDefs(value.schema, trees.defs) };
  if (value && typeof value === "object" && (value as Record<symbol, unknown>)[AI_TOOL]) {
    const { description, input_schema: schema } = value as Record<string, unknown>;
    if (languageOf(path) !== "python" || !schema) return { kind: "tool" };
    // read as a tool, a model keeps its docstring beside the schema; in an answer's schema it is inside
    return { kind: "pydantic", schema: { ...(description ? { description } : {}), ...(schema as Record<string, unknown>) } };
  }
  return { kind: "data", value: plain(value) };
}

const DEFS = "#/$defs/";

/** An answer's schema with the ones that hold themselves in "$defs". The answer itself is "#", as zod writes it. */
function withDefs(schema: Record<string, unknown>, defs: ZodTrees["defs"]): Record<string, unknown> {
  const { $ref, ...beside } = schema;
  const own = typeof $ref === "string" ? $ref.slice(DEFS.length) : undefined;
  const root = own === undefined ? schema : { ...defs[own], ...beside };
  const rest = Object.fromEntries(Object.entries(defs).filter(([name]) => name !== own));
  return pointToRoot(Object.keys(rest).length ? { ...root, $defs: rest } : root, own) as Record<string, unknown>;
}

function pointToRoot(value: unknown, own: string | undefined): unknown {
  if (own === undefined || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => pointToRoot(v, own));
  const out: Record<string | symbol, unknown> = {};
  // with Reflect.ownKeys, which also gives regressly's own notes on defaults
  for (const key of Reflect.ownKeys(value)) {
    const v = (value as Record<string | symbol, unknown>)[key];
    out[key] = key === "$ref" && v === DEFS + own ? "#" : pointToRoot(v, own);
  }
  return out;
}

/** Zod schemas become their JSON Schema once the whole value is read. */
function plain(value: unknown): unknown {
  if (value instanceof ZodSchema) return plainJson(value.schema);
  if (value instanceof RegexLiteral) return `/${value.source}/${value.flags}`;
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") {
    const out: Record<string | symbol, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = plain(v);
    if ((value as Record<symbol, unknown>)[AI_TOOL]) out[AI_TOOL] = true;
    return out;
  }
  return value;
}

/**
 * Where `name` may come from when a JS/TS file imports it, or passes it on: import { name } / import { other as name }
 * / export { name } from, then any export * from. Packages are told apart later, by jsModulePaths.
 */
export function jsImports(source: string, name: string, reexportsOnly = false): { module: string; name: string }[] {
  const out: { module: string; name: string }[] = [];
  // import type { X } and { type X } bring in a type only, never a value
  for (const m of source.matchAll(/^[ \t]*(import|export)\s+(type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm)) {
    if (m[2] || (reexportsOnly && m[1] === "import")) continue;
    for (const item of m[3].split(",")) {
      const [orig, as, local] = item.trim().split(/\s+/);
      if (orig && orig !== "type" && (as === "as" ? local : orig) === name) out.push({ module: m[4], name: orig });
    }
  }
  for (const m of source.matchAll(/^[ \t]*export\s+\*\s+from\s*["']([^"']+)["']/gm)) out.push({ module: m[1], name });
  return out;
}

/** JSON with the comments and trailing commas tsconfig.json allows. */
function looseJson(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const end = /^"(?:[^"\\]|\\.)*"/.exec(text.slice(i));
      out += end ? end[0] : c;
      i += end ? end[0].length - 1 : 0;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

/**
 * Where a path alias such as @/lib/x points, from the `paths` (and `baseUrl`) of the tsconfig.json (or jsconfig.json)
 * nearest the file: "@/*": ["./*"] makes @/lib/x the project's lib/x. Undefined when no alias matches, which means
 * the module is a package.
 */
function aliasPaths(module: string, file: string, read: AppFiles["read"]): string[] | undefined {
  for (let dir = dirname(file), n = 0; n < 20; n++) {
    for (const name of ["tsconfig.json", "jsconfig.json"]) {
      const text = insideProject(join(dir, name)) ? read(join(dir, name)) : undefined;
      if (text === undefined) continue;
      let options: { paths?: Record<string, string[]>; baseUrl?: string } | undefined;
      try {
        options = (looseJson(text) as { compilerOptions?: typeof options }).compilerOptions;
      } catch {
        return undefined;
      }
      const base = join(dir, options?.baseUrl ?? ".");
      for (const [key, targets] of Object.entries(options?.paths ?? {})) {
        const star = key.indexOf("*");
        const rest = star < 0 ? (module === key ? "" : undefined) : module.startsWith(key.slice(0, star)) && module.endsWith(key.slice(star + 1)) ? module.slice(star, module.length - (key.length - star - 1)) : undefined;
        if (rest === undefined || !Array.isArray(targets)) continue;
        return targets.map((t) => join(base, t.replace("*", rest)));
      }
      return undefined;
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return undefined;
}

/**
 * The files a JS/TS import may mean: ./schemas is schemas.ts, .tsx, .js, ... or schemas/index.ts; ./x.js may be x.ts.
 * A path alias (@/lib/x) is looked up in tsconfig.json's paths when `read` is given; a package gives nothing.
 */
export function jsModulePaths(module: string, file: string, read?: AppFiles["read"]): string[] {
  if (!module.startsWith("./") && !module.startsWith("../")) {
    const aliased = read ? aliasPaths(module, file, read) : undefined;
    return aliased ? [...new Set(aliased.flatMap((p) => jsModulePaths("./" + relative(dirname(file), p).split(sep).join("/"), file)))] : [];
  }
  const base = join(dirname(file), module);
  const out = [base, ...[".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs"].map((ext) => base + ext), ...["index.ts", "index.tsx", "index.js", "index.mjs"].map((f) => join(base, f))];
  const ext = /\.(m|c)?jsx?$/.exec(module);
  if (ext) {
    const stem = base.slice(0, -ext[0].length);
    out.unshift(...[`.${ext[1] ?? ""}ts`, `.${ext[1] ?? ""}tsx`].map((e) => stem + e));
  }
  return [...new Set(out)].filter(insideProject);
}

/** The module `name` stands for, when a file imports all of it: import * as prompts, import app.prompts as prompts, from app import prompts. */
function wholeFile(source: string, name: string, language: Language | undefined): { module: string; name: string }[] {
  const n = name.replace(/\$/g, "\\$");
  if (language !== "python") {
    const m = new RegExp(`^[ \\t]*import\\s*\\*\\s*as\\s+${n}\\s+from\\s*["']([^"']+)["']`, "m").exec(source);
    return m ? [{ module: m[1], name: WHOLE_FILE }] : [];
  }
  const m = new RegExp(`^[ \\t]*import[ \\t]+(?:([\\w.]+)[ \\t]+as[ \\t]+${n}|(${n}))[ \\t]*(?:#.*)?$`, "m").exec(source);
  if (m) return [{ module: m[1] ?? m[2], name: WHOLE_FILE }];
  // from app import prompts: a file of the package, unless the package has a constant of that name
  const from = importOf(source, name);
  return from ? [{ module: from.module.endsWith(".") ? from.module + from.name : `${from.module}.${from.name}`, name: WHOLE_FILE }] : [];
}

/** Where the file at `path` imports a name from, for a prompt that is built from a constant of another file. */
export function importsOf(files: AppFiles): Imports {
  const language = languageOf(files.path);
  const chain = [...(files.chain ?? []), files.path];
  return (source, name) => {
    const froms = [...wholeFile(source, name, language), ...(language === "python" ? [importOf(source, name)].filter((f) => !!f) : jsImports(source, name))];
    return froms.flatMap((from) => {
      const paths = language === "python" ? modulePaths(from.module, files.path) : jsModulePaths(from.module, files.path, files.read);
      return paths.flatMap((path) => {
        const text = chain.includes(path) || !languageOf(path) ? undefined : files.read(path);
        return text === undefined ? [] : [{ source: text, name: from.name, path, imports: importsOf({ ...files, path, chain }) }];
      });
    });
  };
}

/**
 * What `name` holds in the file of the app it's imported from (Python: from .tools import search; JS/TS: import {
 * search } from "./tools"), or undefined when it isn't imported from a file found in the project.
 */
function fromOtherFile(source: string, name: string, language: Language, files: AppFiles | undefined, reexportsOnly = false): CodeData | undefined {
  if (!files) return undefined;
  const chain = [...(files.chain ?? []), files.path];
  const froms = language === "python" ? [importOf(source, name)].filter((f) => !!f) : jsImports(source, name, reexportsOnly);
  for (const from of froms) {
    const paths = language === "python" ? modulePaths(from!.module, files.path) : jsModulePaths(from!.module, files.path, files.read);
    for (const path of paths) {
      if (chain.includes(path)) continue;
      const text = files.read(path);
      if (text === undefined) continue;
      try {
        return readConstant(text, from!.name, path, new Set(), { path, read: files.read, chain, zodTrees: files.zodTrees });
      } catch (error) {
        // an index file that passes the name on with export *, but not this one: try the next place
        if (error instanceof CodeError && error.message === `${path} has no top-level constant called ${from!.name}`) continue;
        throw error;
      }
    }
  }
  return undefined;
}

/** The members of an enum of TypeScript, as the object it is when the app runs: { Red: "red" }. A number without a value is one more than the last. */
function tsEnum(source: string, name: string): Record<string, string | number> | undefined {
  if (!/\benum\b/.test(source)) return undefined;
  const open = new RegExp(`^(?:export[ \\t]+)?(?:const[ \\t]+)?enum[ \\t]+${name.replace(/\$/g, "\\$")}\\s*\\{`, "m").exec(source);
  if (!open) return undefined;
  const out: Record<string, string | number> = {};
  const body = source.slice(open.index + open[0].length);
  const member = /(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*(?:(\})|(?:([A-Za-z_$][\w$]*)|"([^"\\\n]+)"|'([^'\\\n]+)')\s*(?:=\s*(?:"([^"\\\n]*)"|'([^'\\\n]*)'|(-?\d+(?:\.\d+)?)))?\s*(?:\/\/[^\n]*\s*|\/\*[\s\S]*?\*\/\s*)*(?:,|(?=\})))/y;
  let next: number | undefined = 0;
  for (;;) {
    const m = member.exec(body);
    if (!m) return undefined;
    if (m[1]) return out;
    const text = m[5] ?? m[6];
    const value: string | number | undefined = text ?? (m[7] !== undefined ? Number(m[7]) : next);
    // after a text every member needs its own value
    if (value === undefined) return undefined;
    out[(m[2] ?? m[3] ?? m[4])!] = value;
    next = typeof value === "number" ? value + 1 : undefined;
  }
}

/** Reads a constant. A zod schema that was met again inside itself moves to "$defs", and its place says where. */
function readConstant(source: string, name: string, path: string, seen: Set<string>, files?: AppFiles): CodeData {
  const members = languageOf(path) === "js" ? tsEnum(source, name) : undefined;
  if (members) return { value: members, line: lineOf(source, source.search(new RegExp(`\\benum[ \\t]+${name.replace(/\$/g, "\\$")}\\b`))) };
  const found = readOwn(source, name, path, seen, files);
  const def = files?.zodTrees?.names.get(`${path} ${name}`);
  if (def === undefined || !(found.value instanceof ZodSchema)) return found;
  files!.zodTrees!.defs[def] = found.value.schema;
  return { ...found, value: new ZodSchema({ $ref: DEFS + def }, found.value.optional, false, found.value.defaulted) };
}

/** Is this constant set to a zod schema: const Tree: z.ZodType<Tree> = z.lazy(...)? */
const holdsZod = (source: string, name: string) => new RegExp(`^(?:export[ \\t]+)?(?:const|let|var)[ \\t]+${name.replace(/\$/g, "\\$")}\\b(?:[^=]|=>)*=\\s*z\\s*\\.`, "m").test(source);

/** What stands for a zod schema inside itself, or undefined when `name` isn't one being read. */
function treeRef(source: string, name: string, path: string, files?: AppFiles): ZodSchema | undefined {
  if (!files?.zodTrees || !holdsZod(source, name)) return undefined;
  const { names } = files.zodTrees;
  const key = `${path} ${name}`;
  if (!names.has(key)) {
    let def = name;
    for (let n = 2; [...names.values()].includes(def); n++) def = `${name}_${n}`;
    names.set(key, def);
  }
  return new ZodSchema({ $ref: DEFS + names.get(key) });
}

/**
 * An app's own tool class that holds what Claude's API takes: name, description and input_schema, written out in the
 * class. Undefined for any other class.
 */
function claudeToolClass(source: string, name: string, path: string, seen: Set<string>, files?: AppFiles): CodeData | undefined {
  const at = fieldStart(source, name, "input_schema", "python");
  if (at === undefined || !new RegExp(`^class[ \\t]+${name}\\b`, "m").test(source)) return undefined;
  const field = (key: string) => {
    const from = fieldStart(source, name, key, "python");
    if (from === undefined) throw new CodeError(`${name} in ${path} has an input_schema but no ${key} written out in the class, so regressly can't read it as a tool`);
    return readOwn(source, name, path, seen, files, from).value;
  };
  const value = { name: field("name"), description: field("description"), input_schema: field("input_schema"), [AI_TOOL]: true };
  return { value, line: lineOf(source, source.search(new RegExp(`^class[ \\t]+${name}\\b`, "m"))) };
}

const MCP_SERVER = /\bMcpServer\b|@modelcontextprotocol\//;
const MCP_TOOL = /\.\s*(registerTool|tool)\s*\(\s*(?:(["'`])([^"'`\n$]+)\2|([A-Za-z_$][\w$]*))\s*,/g;

/** The tools a file gives an MCP server, server.registerTool("search", {...}, handler) or the older server.tool("search", ...): by name, where the call's ( is. */
export function mcpTools(source: string): { name: string; at: number }[] {
  if (!MCP_SERVER.test(source)) return [];
  const calls = [...source.matchAll(MCP_TOOL)].filter((m) => !/^\s*(?:\/\/|\*)/.test(source.slice(source.lastIndexOf("\n", m.index) + 1, m.index + 1)));
  return calls.flatMap((m) => {
    // const name = "echo"; server.registerTool(name, config, ...)
    const name = m[3] ?? new RegExp(`^(?:export[ \\t]+)?const[ \\t]+${m[4].replace(/\$/g, "\\$")}[ \\t]*=[ \\t]*(["'\`])([^"'\`\\n$]+)\\1`, "m").exec(source)?.[2];
    return name ? [{ name, at: m.index + m[0].indexOf("(") }] : [];
  });
}

const INNER_TOOL = /^[ \t]+(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)[ \t]*=[ \t]*(?=(?:tool|createTool|betaZodTool|betaTool|new[ \t]+Dynamic(?:Structured)?Tool)[ \t]*\()/gm;

/** createTool({ name: "web_search", ... }) given straight to a call, api.registerTool(createTool({...})): known by the tool's name. */
const PASSED_TOOL = /\(\s*(?=(?:tool|createTool|betaZodTool|betaTool)\s*\(\s*\{\s*name\s*:\s*(["'`])([\w$-]+)\1)/g;

/** Tools made inside a function, `function tools(db) { const search = tool({...}); ... }`: by variable, where the call starts; and tools without one, by their name. */
export function innerTools(source: string): { name: string; at: number }[] {
  const kept = [...source.matchAll(INNER_TOOL)].map((m) => ({ name: m[1], at: m.index + m[0].length }));
  const passed = [...source.matchAll(PASSED_TOOL)].filter((m) => !/^\s*(?:\/\/|\*)/.test(source.slice(source.lastIndexOf("\n", m.index) + 1, m.index + 1)));
  return [...kept, ...passed.map((m) => ({ name: m[2], at: m.index + m[0].length }))];
}

/** `from` reads the value that starts there instead of the constant's own; `given` holds the parameters of a helper function called with them. */
function readOwn(source: string, name: string, path: string, seen: Set<string>, files?: AppFiles, from?: number, given?: Map<string, unknown>): CodeData {
  const language = languageOf(path);
  if (!language) throw new CodeError(`${path} is not Python or JS/TS code`);
  let start = from ?? (language === "js" ? returnedTool(source, name, path) : undefined) ?? valueStart(source, name, language);
  if (start === undefined && language === "js") {
    const inner = innerTools(source).filter((t) => t.name === name);
    if (inner.length > 1) throw new CodeError(`${path} makes ${inner.length} tools called ${name} inside its functions, so regressly can't tell which one to read. Copy the one you need into the test file`);
    start = inner[0]?.at;
  }
  if (start === undefined && language === "python") {
    const own = claudeToolClass(source, name, path, seen, files);
    if (own) return own;
  }
  if (start === undefined && language === "python") {
    // a function marked @tool, or a Pydantic model: read by src/pytools.ts
    const tool = pythonTool(source, name, path, (word) => (word === name ? undefined : valueStart(source, word, language) !== undefined ? { value: plain(readConstant(source, word, path, seen, files).value) } : imported(word, true)), files);
    if (tool) {
      (tool as Record<symbol, unknown>)[AI_TOOL] = true;
      return { value: tool, line: pythonLine(source, name) };
    }
  }
  // an app's own LangChain JS tool class: class WeatherTool extends StructuredTool { ... }
  const ownClass = start === undefined && language === "js" ? jsClass(source, name) : undefined;
  const mcp = start === undefined && !ownClass && language === "js" ? mcpTools(source).filter((t) => t.name === name) : [];
  if (mcp.length > 1) throw new CodeError(`${path} gives an MCP server ${mcp.length} tools called ${name}, so regressly can't tell which one to read. Copy the one you need into the test file`);
  if (start === undefined && !ownClass && !mcp.length) {
    // a file that only passes the name on: from .search import search / export { search } from "./search"
    const passed = fromOtherFile(source, name, language, files, true);
    if (passed) return passed;
    throw new CodeError(`${path} has no top-level constant called ${name}`);
  }
  seen = new Set([...seen, name]);
  let i = start ?? ownClass?.at ?? mcp[0].at;
  const i0 = i;

  const fail = (at: number, what: string): never => {
    const snippet = source.slice(at, at + 40).split("\n")[0];
    throw new CodeError(`${name} in ${path} is built with code at line ${lineOf(source, at)} (${what}: \`${snippet}\`), so regressly can't read it. Point at a constant written out in full, or copy the value into the test file`);
  };

  function skip(): void {
    for (;;) {
      while (i < source.length && /\s/.test(source[i])) i++;
      if (language === "python" && source[i] === "#") i = lineEnd();
      else if (language === "js" && source.startsWith("//", i)) i = lineEnd();
      else if (language === "js" && source.startsWith("/*", i)) {
        const close = source.indexOf("*/", i + 2);
        i = close < 0 ? source.length : close + 2;
      } else return;
    }
  }
  /** What to say when a value goes on where it should end: most often it is joined to, or chosen by, code. */
  function expected(close: string): string {
    if (/^(?:\+|%)/.test(source.slice(i))) return "text joined to a value made by code";
    if (/^(?:\?(?!\.)|&&|\|\||if\b|or\b|and\b)/.test(source.slice(i))) return "a value chosen when the app runs";
    if (/^\??\.[A-Za-z_$]/.test(source.slice(i))) return "a value changed by a call";
    return `expected , or ${close}`;
  }
  function lineEnd(): number {
    const nl = source.indexOf("\n", i);
    return nl < 0 ? source.length : nl;
  }

  /** One string literal at i, or undefined when there is none. */
  function stringAt(): string | undefined {
    const from = i;
    let prefix = "";
    if (language === "python") {
      const m = /^([rRbBuUfF]{0,2})(?=['"])/.exec(source.slice(i, i + 3));
      if (!m) return undefined;
      prefix = m[1].toLowerCase();
      i += m[1].length;
    } else if (!/['"`]/.test(source[i] ?? "")) return undefined;
    const quote = language === "python" && (source.startsWith('"""', i) || source.startsWith("'''", i)) ? source.slice(i, i + 3) : source[i];
    let j = i + quote.length;
    while (j < source.length && !source.startsWith(quote, j)) {
      if (source[j] === "\\") j++;
      else if (quote.length === 1 && quote !== "`" && source[j] === "\n") fail(from, "a string that doesn't end on its line");
      j++;
    }
    if (j >= source.length) fail(from, "a string that never ends");
    const body = source.slice(i + quote.length, j);
    const raw = prefix.includes("r");
    if (prefix.includes("f")) {
      const text = filledIn(body, /\{\{|\}\}|\{([^{}]*)\}?/g, from, "an f-string that fills in code", raw);
      i = j + quote.length;
      return text;
    }
    if (quote === "`" && /(^|[^\\])\$\{/.test(body)) {
      const text = filledIn(body, /\\[\s\S]|\$\{([^{}]*)\}?/g, from, "a template that fills in code", raw);
      i = j + quote.length;
      return text;
    }
    i = j + quote.length;
    return unescape(body, raw, language);
  }

  /** A template whose placeholders are all constants written out, `Max ${LIMIT} rows`, with them filled in. */
  function filledIn(body: string, holes: RegExp, from: number, what: string, raw: boolean): string {
    let text = "";
    let last = 0;
    for (const m of body.matchAll(holes)) {
      if (m[1] === undefined && !/^\$?\{$/.test(m[0])) {
        // an escape is part of the text; {{ and }} are one brace
        if (m[0].startsWith("\\")) continue;
        text += unescape(body.slice(last, m.index), raw, language) + m[0][0];
      } else {
        const word = /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(m[1] ?? "")?.[1];
        const filled = word && m[0].endsWith("}") ? constantText(word, from) : undefined;
        if (filled === undefined) fail(from, what);
        text += unescape(body.slice(last, m.index), raw, language) + filled;
      }
      last = m.index + m[0].length;
    }
    return text + unescape(body.slice(last), raw, language);
  }

  /** A constant's value as a template writes it: text, or a number. Undefined for anything else. */
  function constantText(word: string, at: number): string | undefined {
    let found: unknown;
    try {
      found = constant(word, at)?.value;
    } catch (error) {
      if (error instanceof CodeError) return undefined;
      throw error;
    }
    if (typeof found === "string") return found;
    if (typeof found !== "number") return undefined;
    // Python writes 1.0 as "1.0" and 1e3 as "1000.0": only whole numbers written as such are sure
    return language === "js" || new RegExp(`^${word}[ \\t]*(?::[^=\\n]+)?=[ \\t]*-?[\\d_]+[ \\t]*(?:#.*)?$`, "m").test(source) ? String(found) : undefined;
  }

  /** Strings next to each other ("a" "b", or "a" + "b" in JS) are one string. */
  function joinedString(): string | undefined {
    const text = stringAt();
    return text === undefined ? undefined : joinedTo(text);
  }

  /** The text with what is joined to it from i on. */
  function joinedTo(text: string): string {
    for (;;) {
      const before = i;
      skip();
      if (language === "js" && source[i] === "+") {
        i++;
        skip();
      }
      const more = stringAt() ?? joinedConstant(before);
      if (more === undefined) {
        i = before;
        return text;
      }
      text += more;
    }
  }

  /** The constant after a +: "At most " + LIMIT + " rows". Undefined when there is none, or it isn't text. */
  function joinedConstant(before: number): string | undefined {
    if (language === "python") {
      skip();
      if (source[i] !== "+") return undefined;
      i++;
      skip();
      const text = stringAt();
      if (text !== undefined) return text;
    } else if (!/^\s*\+/.test(source.slice(before))) return undefined;
    const word = /^[A-Za-z_$][\w$]*(?!\s*[.([\w$])/.exec(source.slice(i, i + 100))?.[0];
    const text = word ? constantText(word, i) : undefined;
    // "a" + 1 is text in JS and an error in Python
    if (text === undefined || (language === "python" && /^-?\d+$/.test(text) && typeof constant(word!, i)?.value === "number")) return undefined;
    i += word!.length;
    return text;
  }

  /** TypeScript's `as const`, `as Type` and `satisfies Type` after a value change nothing about the data. */
  function typeSuffix(): void {
    if (language !== "js") return;
    for (;;) {
      const before = i;
      skip();
      const m = /^(as|satisfies)\s+(const\b|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/.exec(source.slice(i, i + 200));
      if (!m) {
        i = before;
        return;
      }
      i += m[0].length;
      // generics and arrays: Record<string, Tool>, Tool[]
      if (source[i] === "<") {
        let depth = 0;
        do {
          if (source[i] === "<") depth++;
          else if (source[i] === ">") depth--;
          i++;
        } while (i < source.length && depth);
      }
      while (source.startsWith("[]", i)) i += 2;
    }
  }

  function value(): unknown {
    const v = plainValue();
    typeSuffix();
    return v;
  }

  function plainValue(): unknown {
    skip();
    const at = i;
    const c = source[i];
    if (language === "js") {
      const arrow = arrowBody();
      if (arrow) return arrow;
      if (c === "/" && !source.startsWith("//", i) && !source.startsWith("/*", i)) return regex();
    }
    if (c === "[") return list("]");
    if (language === "python" && c === "(") {
      // ("a" "b") is one value in brackets; ("a",) and (a, b) are tuples
      const items = list(")");
      return items.length === 1 && !/,\s*\)$/.test(source.slice(at, i)) ? items[0] : items;
    }
    if (c === "{") return map();
    const text = joinedString();
    if (text !== undefined) return text;
    const num = /^-?(?:\d[\d_]*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(i, i + 40));
    if (num && !/[\w$]/.test(source[i + num[0].length] ?? "")) {
      i += num[0].length;
      return Number(num[0].replace(/_/g, ""));
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(source.slice(i, i + 100))?.[0];
    const words: Record<string, unknown> = language === "python" ? { True: true, False: false, None: null } : { true: true, false: false, null: null };
    if (word && word in words) {
      i += word.length;
      return words[word];
    }
    if (word && language === "js") {
      const after = source.slice(i + word.length).match(/^\s*([.(])/)?.[1];
      if (word === "z" && after === ".") return zod();
      if (word === "tool" && after === "(") return toolCall();
      if (word === "createTool" && after === "(") return createdTool();
      if ((word === "betaZodTool" || word === "betaTool") && after === "(") return anthropicTool(word);
      const made = /^new\s+(DynamicStructuredTool|DynamicTool)\s*\(/.exec(source.slice(i, i + 60));
      if (made) return langchainClass(made[1] as "DynamicTool" | "DynamicStructuredTool", made[0].length);
      const own = /^new\s+([A-Za-z_$][\w$]*)/.exec(source.slice(i, i + 200));
      if (own && jsClass(source, own[1])) return classInstance(own[1], own[0].length);
      // jsonSchema<Input>({...}): what stands in < > is only for TypeScript
      const typed = /^\s*(?:<[^()]*>\s*)?\(/.exec(source.slice(i + word.length))?.[0].length;
      if ((word === "jsonSchema" || word === "fromJsonSchema") && typed) {
        i += word.length + typed - 1;
        skip();
        i++;
        const schema = value();
        skip();
        if (source[i] !== ")") fail(i, "expected )");
        i++;
        if (!schema || typeof schema !== "object" || Array.isArray(schema)) fail(at, `${word}() needs a JSON Schema written out in the file`);
        return new ZodSchema(schema as Record<string, unknown>, false, true);
      }
    }
    if (language === "python") {
      const call = /^(?:[A-Za-z_]\w*\.)*([A-Za-z_]\w*)\s*\(/.exec(source.slice(i, i + 200));
      if (call && PY_WRAPPERS.has(call[1])) return pythonWrapper(call[1], call[0].length);
      // LangChain's StructuredTool.from_function(...) and Tool(...): read by src/pytools.ts
      const made = call && pythonToolCall(source, i, path, name, (word) => (seen.has(word) ? undefined : valueStart(source, word, "python") !== undefined ? { value: plain(readConstant(source, word, path, seen, files).value) } : imported(word, true)), files);
      if (made) {
        i = made.end;
        (made.tool as Record<string | symbol, unknown>)[AI_TOOL] = true;
        return made.tool;
      }
    }
    // a zod schema kept in a constant, with more calls on it: sku.describe("SKU")
    // z.object(Base.shape), { ...Base.shape, extra: z.string() }: the fields of a zod object
    if (word && language === "js" && /^\s*\.\s*shape\b/.test(source.slice(i + word.length))) {
      const found = constant(word, at);
      if (found?.value instanceof ZodSchema) {
        i += word.length + /^\s*\.\s*shape\b/.exec(source.slice(i + word.length))![0].length;
        const fields = zodFields(found.value, (what) => fail(at, what));
        const one = /^\s*\.\s*([A-Za-z_$][\w$]*)/.exec(source.slice(i));
        if (!one) return fields;
        if (!fields[one[1]]) fail(at, `${word}.shape has no field ${one[1]}`);
        i += one[0].length;
        return zodContinue(fields[one[1]], zodChain(), (what) => fail(at, what));
      }
    }
    if (word && language === "js" && /^\s*\./.test(source.slice(i + word.length))) {
      const found = constant(word, at);
      if (found?.value instanceof ZodSchema) {
        i += word.length;
        // Comment.extend({...}) needs the fields of a schema that holds itself, not its place in "$defs"
        const def = files?.zodTrees?.defs[String(found.value.schema.$ref ?? "").slice(DEFS.length)];
        const start = def && /^\s*\.\s*(?:extend|partial|strict|passthrough)\b/.test(source.slice(i)) ? new ZodSchema(def, found.value.optional, false, found.value.defaulted) : found.value;
        return zodContinue(start, zodChain(), (what) => fail(at, what));
      }
    }
    // pathArg("The file"): a small function that only returns a value, with what it is given filled in
    const helper = word && language === "js" && !seen.has(word) && /^\s*\(/.test(source.slice(i + word.length)) ? helperFunction(source, word) : undefined;
    if (helper && returnedTool(source, word!, path) === undefined) {
      i += word!.length;
      skip();
      const args = list(")");
      const made = readOwn(source, word!, path, seen, files, helper.at, new Map(helper.params.slice(0, args.length).map((p, n) => [p, args[n]]))).value;
      return made instanceof ZodSchema && /^\s*\./.test(source.slice(i)) ? zodContinue(made, zodChain(), (what) => fail(at, what)) : made;
    }
    // { search: searchTool(stream) }: the tool that function returns, which doesn't depend on what it's given
    if (word && language === "js" && !/^(?:tool|async|function|new)$/.test(word) && /^\s*\(/.test(source.slice(i + word.length))) {
      let found: { value: unknown } | undefined;
      try {
        found = constant(word, at);
      } catch (error) {
        // the function was looked for in the other file and makes no tool there
        if (error instanceof CodeError && error.message.includes("is imported from another file")) fail(at, `a call to ${word}()`);
        throw error;
      }
      if ((found?.value as Record<symbol, unknown> | undefined)?.[AI_TOOL]) {
        i += word.length;
        skip();
        do {
          i++;
          skipCode();
        } while (source[i] === ",");
        i++;
        return found!.value;
      }
    }
    // Object.values(Color), Object.keys(LABELS)
    const listed = language === "js" ? /^Object\s*\.\s*(values|keys)\s*\(/.exec(source.slice(i, i + 60)) : undefined;
    if (listed) {
      i += listed[0].length - 1;
      // an enum of numbers also holds its names by number when the app runs
      const numbers = Object.values(tsEnum(source, /^\(\s*([\w$]*)/.exec(source.slice(i, i + 100))?.[1] || "-") ?? {}).some((v) => typeof v === "number");
      const [of, ...more] = list(")");
      if (numbers) fail(at, `Object.${listed[1]}() of an enum of numbers`);
      if (!isPlainJson(of) || more.length) fail(at, `Object.${listed[1]}() of something that isn't written out in the file`);
      return listed[1] === "keys" ? Object.keys(of as object) : Object.values(of as object);
    }
    // Color.Red, LABELS.open
    const member = word && language === "js" ? /^\s*\.\s*([A-Za-z_$][\w$]*)(?!\s*[.([\w$])/.exec(source.slice(i + word.length, i + word.length + 200)) : undefined;
    if (member) {
      const found = constant(word!, at);
      if (isPlainJson(found?.value) && Object.hasOwn(found!.value as object, member[1])) {
        i += word!.length + member[0].length;
        return (found!.value as Record<string, unknown>)[member[1]];
      }
    }
    if (word && !/^\s*[.([]/.test(source.slice(i + word.length))) {
      const found = constant(word, at);
      if (found !== undefined) {
        i += word.length;
        // RULE + " More.": text that starts with a constant
        return typeof found.value === "string" && /^\s*\+/.test(source.slice(i)) ? joinedTo(found.value) : found.value;
      }
    }
    if (source.startsWith("...", i) || (language === "python" && source[i] === "*")) return fail(at, "items spread in from elsewhere");
    return fail(at, word ? `"${word}" is a name, not a value` : "not a plain value");
  }

  /**
   * `pydantic_function_tool(Model)` (openai-python) or `convert_to_openai_tool(tool)` (LangChain) around a tool of
   * this file. The first gives the model's strict schema, with its own name= and description= if given; the second
   * sends the tool as bind_tools() would.
   */
  function pythonWrapper(fn: string, length: number): Record<string | symbol, unknown> {
    const at = i;
    i += length;
    skip();
    const arg = /^[A-Za-z_]\w*/.exec(source.slice(i, i + 100))?.[0];
    if (!arg || /^\s*[.([]/.test(source.slice(i + arg.length))) return fail(i, `${fn}() of something that isn't a tool of this file`);
    i += arg.length;
    const kwargs: Record<string, unknown> = {};
    for (;;) {
      skip();
      if (source[i] === ")") break;
      if (source[i] === ",") {
        i++;
        continue;
      }
      const key = /^([A-Za-z_]\w*)\s*=(?!=)/.exec(source.slice(i, i + 100));
      if (!key) fail(i, `${fn}() with more than one tool`);
      i += key![0].length;
      kwargs[key![1]] = value();
    }
    i++; // )
    const strict = fn === "pydantic_function_tool";
    const allowed = strict ? ["name", "description"] : ["strict"];
    for (const [key, v] of Object.entries(kwargs)) {
      if (!allowed.includes(key)) fail(at, `${fn}() with ${key}=, which regressly doesn't read`);
      if (key === "strict" && v === true) fail(at, `${fn}() with strict=True, which regressly doesn't read yet`);
      if ((key === "name" || key === "description") && typeof v !== "string") fail(at, `${key}= that isn't text`);
    }
    const kind = pythonDefinition(source, arg);
    if (strict ? kind !== "class" : kind !== "class" && kind !== "tool") {
      if (new RegExp(`^\\s*(?:from\\s+\\S+\\s+)?import\\b.*\\b${arg}\\b`, "m").test(source)) fail(at, `"${arg}" is imported from another file`);
      fail(at, strict ? `"${arg}" isn't a Pydantic model in this file` : `"${arg}" isn't a @tool function or Pydantic model in this file`);
    }
    const tool = readConstant(source, arg, path, seen, files).value as Record<string | symbol, unknown>;
    if (!strict) return tool;
    // like openai-python: the docstring stays in the schema too, and the schema is strict
    const schema = tool.input_schema as Record<string, unknown>;
    const name = (kwargs.name as string | undefined) ?? (tool.name as string);
    const description = (kwargs.description as string | undefined) ?? (tool.description as string | undefined);
    return {
      name,
      ...(description !== undefined ? { description } : {}),
      input_schema: strictSchema(tool.description ? { ...schema, description: tool.description } : schema),
      [AI_TOOL]: true,
    };
  }

  /** What a name this file imports from another file of the app holds there (made plain for src/pytools.ts). */
  function imported(word: string, asPlain = false): { value: unknown } | undefined {
    const found = fromOtherFile(source, word, language!, files);
    return found ? { value: asPlain ? plain(found.value) : found.value } : undefined;
  }

  /** Another top-level constant of this file, read in place of its name; undefined when there is none. */
  function constant(word: string, at: number): { value: unknown } | undefined {
    if (given?.has(word)) return { value: given.get(word) };
    const members = language === "js" ? tsEnum(source, word) : undefined;
    if (members) return { value: members };
    // a function that makes a tool, whether it's called here or only named
    if (language === "js" && !seen.has(word) && returnedTool(source, word, path) !== undefined) return { value: readConstant(source, word, path, seen, files).value };
    if (language === "js" && seen.has(word)) {
      const tree = treeRef(source, word, path, files);
      if (tree) return { value: tree };
      if (holdsZod(source, word)) fail(at, `"${word}" contains itself, which regressly reads in an answer's schema but not in a tool`);
    }
    if (language === "python" && !seen.has(word) && valueStart(source, word, language) === undefined && pythonDefinition(source, word)) {
      return { value: readConstant(source, word, path, seen, files).value };
    }
    if (!seen.has(word) && valueStart(source, word, language!) === undefined && !(language === "python" && pythonDefinition(source, word))) {
      const found = imported(word);
      if (found) return found;
    }
    if (seen.has(word) || valueStart(source, word, language!) === undefined) {
      if (language === "js" && new RegExp(`^\\s*import\\b[^;]*\\b${word.replace(/\$/g, "\\$")}\\b[^;]*\\bfrom\\b`, "m").test(source)) fail(at, `"${word}" is imported from another file`);
      if (language === "python" && new RegExp(`^\\s*(?:from\\s+\\S+\\s+)?import\\b.*\\b${word}\\b`, "m").test(source)) fail(at, `"${word}" is imported from another file`);
      return undefined;
    }
    try {
      return { value: readConstant(source, word, path, seen, files).value };
    } catch (error) {
      if (error instanceof CodeError) fail(at, `"${word}" is a constant built with code`);
      throw error;
    }
  }

  /** A regex literal, for zod's .regex(). */
  function regex(): RegexLiteral {
    const from = i;
    let j = i + 1;
    let inClass = false;
    while (j < source.length && (inClass || source[j] !== "/")) {
      if (source[j] === "\\") j++;
      else if (source[j] === "[") inClass = true;
      else if (source[j] === "]") inClass = false;
      else if (source[j] === "\n") fail(from, "not a plain value");
      j++;
    }
    const flags = /^[a-z]*/.exec(source.slice(j + 1))![0];
    i = j + 1 + flags.length;
    return new RegexLiteral(source.slice(from + 1, j), flags);
  }

  /** `z.object({...}).describe("...")`: the chain of calls, turned into JSON Schema. */
  function zod(): ZodSchema {
    const at = i;
    i++; // z
    return zodToSchema(zodChain(), (what) => fail(at, what));
  }

  /** The calls after a zod value: `.object({...}).describe("...")`. */
  function zodChain(): ZodCall[] {
    const chain: ZodCall[] = [];
    for (;;) {
      const before = i;
      skip();
      if (source[i] !== ".") {
        i = before;
        break;
      }
      i++;
      skip();
      const method = /^[A-Za-z_$][\w$]*/.exec(source.slice(i, i + 100))?.[0];
      if (!method) fail(i, "expected a zod method");
      i += method!.length;
      const beforeArgs = i;
      skip();
      if (source[i] !== "(") {
        i = beforeArgs;
        chain.push({ method: method! });
        continue;
      }
      // code inside refine()/transform() and friends is skipped: the model never sees it
      if (["refine", "superRefine", "transform", "overwrite", "brand", "pipe"].includes(method!)) {
        // the check, and what to say when it fails: .refine((v) => v.a < v.b, { message: "..." })
        do {
          i++;
          skipCode();
        } while (source[i] === ",");
        i++;
        chain.push({ method: method!, args: [] });
        continue;
      }
      // z.preprocess((value) => ..., schema): its code comes first
      if (method === "preprocess") {
        i++;
        skipCode();
        if (source[i] !== ",") fail(i, "expected a schema after the code of z.preprocess()");
        chain.push({ method, args: list(")") });
        continue;
      }
      // .catch(() => "none"): zod calls it to write the schema, so the value is what it gives
      const called = method === "catch" ? /^\(\s*(?:\([\w$\s,]*\)|[\w$]+)\s*=>\s*(?!\{)/.exec(source.slice(i, i + 100)) : undefined;
      if (called) i += called[0].length - 1;
      chain.push({ method: method!, args: list(")") });
    }
    return chain;
  }

  /** A tool given to an MCP server, from the ( of the call, as the server lists it (and an app passes on to the model). */
  function mcpTool(): Record<string | symbol, unknown> {
    const at = i;
    const old = !/registerTool\s*$/.test(source.slice(Math.max(0, at - 40), at));
    const next = () => {
      skip();
      if (source[i] === ",") i++;
      skip();
    };
    i++;
    skip();
    if (stringAt() === undefined) i += /^[\w$]*/.exec(source.slice(i))![0].length; // its name
    next();
    let description: unknown;
    let shape: unknown;
    if (old) {
      // server.tool(name, description?, zod fields or annotations?, annotations?, handler)
      if (/["'`]/.test(source[i]) || (/^[A-Za-z_$][\w$.]*\s*,/.test(source.slice(i)) && !/^\{/.test(source.slice(i)))) {
        const first = value();
        if (typeof first === "string") description = first;
        else shape = first;
        next();
      }
      if (shape === undefined && (source[i] === "{" || /^[A-Za-z_$][\w$.]*\s*,/.test(source.slice(i)) || /^z\s*\./.test(source.slice(i)))) shape = value();
      // { readOnlyHint: true }: notes for the client, not fields
      if (isPlainJson(shape) && Object.keys(shape as object).length) shape = undefined;
    } else {
      // the settings, written here or in a constant of this file
      const config = /^([A-Za-z_$][\w$]*)\s*,/.exec(source.slice(i));
      const kept = config && valueStart(source, config[1], "js");
      if (kept !== undefined && kept !== null) i = kept;
      if (source[i] !== "{") fail(at, "a registerTool() call without its settings written out");
      ({ description, inputSchema: shape } = map(new Set(["description", "inputSchema"])));
    }
    if (description !== undefined && typeof description !== "string") fail(at, "an MCP tool whose description isn't text");
    let schema: Record<string, unknown> = { type: "object", properties: {} };
    if (shape instanceof ZodSchema) schema = plainJson(shape.schema);
    else if (shape !== undefined) schema = plainJson(zodToSchema([{ method: "object", args: [shape] }], (what) => fail(at, what)).schema);
    return { name, ...(description !== undefined ? { description } : {}), input_schema: schema, [AI_TOOL]: true };
  }

  /** betaZodTool({ name, description, inputSchema, run }) or betaTool(...) with plain JSON Schema, from Anthropic's SDK. */
  function anthropicTool(helper: string): Record<string | symbol, unknown> {
    const at = i;
    i += helper.length;
    skip();
    i++; // (
    skip();
    if (source[i] !== "{") fail(at, `a ${helper}() call without its settings written out`);
    const { name: toolName, description, inputSchema } = map(new Set(["name", "description", "inputSchema"]));
    skip();
    if (source[i] === ",") i++;
    skip();
    if (source[i] !== ")") fail(i, "expected )");
    i++;
    if (typeof toolName !== "string") fail(at, `a ${helper}() whose name isn't text`);
    if (description !== undefined && typeof description !== "string") fail(at, `a ${helper}() whose description isn't text`);
    const zod = helper === "betaZodTool";
    if (zod ? !(inputSchema instanceof ZodSchema) : !isPlainJson(inputSchema)) fail(at, `a ${helper}() whose inputSchema isn't ${zod ? "a zod schema" : "a JSON Schema written out"}`);
    return {
      name: toolName,
      ...(description !== undefined ? { description } : {}),
      input_schema: zod ? plainJson(closeObjects(outputSchema((inputSchema as ZodSchema).schema))) : inputSchema,
      [AI_TOOL]: true,
    };
  }

  /**
   * createTool({ id, description, inputSchema, execute }): Mastra's, which names a tool after its key as the AI SDK does,
   * or a function of the app's own. What that one does with a zod schema only the app knows, so it needs plain JSON Schema.
   */
  function createdTool(): Record<string | symbol, unknown> {
    const at = i;
    i += "createTool".length;
    skip();
    i++; // (
    skip();
    if (source[i] !== "{") fail(at, "a createTool() call without its settings written out");
    const { name: toolName, description, inputSchema, parameters } = map(TOOL_KEYS);
    skip();
    if (source[i] === ",") i++;
    skip();
    if (source[i] !== ")") fail(i, "expected )");
    i++;
    if (description !== undefined && typeof description !== "string") fail(at, "a createTool() whose description isn't text");
    const told = description !== undefined ? { description } : {};
    if (/^\s*import\s*\{[^}]*\bcreateTool\b[^}]*\}\s*from\s*["']@mastra\//m.test(source)) {
      if (inputSchema !== undefined && !(inputSchema instanceof ZodSchema) && !isPlainJson(inputSchema)) fail(at, "a createTool() whose inputSchema isn't zod or a JSON Schema written out");
      const schema = inputSchema instanceof ZodSchema ? sentSchema(inputSchema, "ai-sdk") : plainJson(closeObjects((inputSchema as Record<string, unknown> | undefined) ?? { type: "object", properties: {} }));
      return { ...told, input_schema: schema, [AI_TOOL]: true };
    }
    const schema = inputSchema ?? parameters;
    if (typeof toolName !== "string") fail(at, "a createTool() of the app's own, without a name written out");
    if (!isPlainJson(schema)) fail(at, "a createTool() of the app's own whose schema isn't JSON Schema written out");
    return { name: toolName, ...told, input_schema: schema, [AI_TOOL]: true };
  }

  /** `tool({ description, inputSchema, execute })` or LangChain's `tool(fn, { name, description, schema })`. */
  function toolCall(): Record<string | symbol, unknown> {
    const at = i;
    i += "tool".length;
    skip();
    i++; // (
    skip();
    // LangChain's tool(fn, { ... }) has code first; the AI SDK and the OpenAI Agents SDK take only the settings
    const langchain = source[i] !== "{";
    if (langchain) {
      skipCode();
      if (source[i] !== ",") fail(at, "a tool() call regressly can't read");
      i++;
      skip();
    }
    if (source[i] !== "{") fail(at, "a tool() call without its settings written out");
    const settingsFrom = i;
    const settings = map(TOOL_KEYS);
    const settingsText = source.slice(settingsFrom, i);
    skip();
    if (source[i] === ",") i++;
    skip();
    if (source[i] !== ")") fail(i, "expected )");
    i++;
    const schema = settings.inputSchema ?? settings.parameters ?? settings.schema;
    const library = langchain ? "langchain" : importsTool(/^@openai\/agents(?:-[\w]+)?(?:\/[\w-]+)?$/) ? "agents" : importsTool(/^ai$/) ? "ai-sdk" : settings.name === undefined ? "ai-sdk" : "agents";
    // the OpenAI Agents SDK also takes plain JSON Schema, made strict unless the tool says strict: false
    const agentsPlain = library === "agents" && settings.parameters !== undefined && isPlainJson(schema);
    if (library === "langchain") return langchainTool(at, settings, schema);
    if (schema !== undefined && !(schema instanceof ZodSchema) && !agentsPlain) fail(at, "a tool() whose input schema isn't zod or jsonSchema()");
    if (library === "agents" && settings.strict === false && schema instanceof ZodSchema && !schema.plain) fail(at, "an OpenAI Agents SDK tool with zod parameters and strict: false (the Agents SDK refuses it)");
    if (settings.name !== undefined && typeof settings.name !== "string") fail(at, "a tool() whose name isn't text");
    if (settings.description !== undefined && typeof settings.description !== "string") fail(at, "a tool() whose description isn't text");
    // the Agents SDK names a tool after its execute function when it has no name, and turns other characters into _
    const name = library === "agents" ? agentsToolName((settings.name as string | undefined) ?? executeName(settingsText) ?? fail(at, "an OpenAI Agents SDK tool with no name and no execute function")) : settings.name;
    const tool: Record<string | symbol, unknown> = {
      ...(name !== undefined ? { name } : {}),
      ...(settings.description !== undefined ? { description: settings.description } : {}),
      ...(agentsPlain
        ? { input_schema: settings.strict === false ? plainJson(schema as Record<string, unknown>) : plainJson(agentsPlainSchema(schema as Record<string, unknown>, (what) => fail(at, what))) }
        : schema
          ? { input_schema: sentSchema(schema as ZodSchema, library) }
          : {}),
    };
    tool[AI_TOOL] = true;
    return tool;
  }

  /** LangChain JS's `new DynamicStructuredTool({ name, description, schema, func })` or `new DynamicTool({ name, description, func })`. */
  function langchainClass(kind: "DynamicTool" | "DynamicStructuredTool", length: number): Record<string | symbol, unknown> {
    const at = i;
    i += length;
    skip();
    if (source[i] !== "{") fail(at, `a ${kind} without its settings written out`);
    const settings = map(TOOL_KEYS);
    skip();
    if (source[i] === ",") i++;
    skip();
    if (source[i] !== ")") fail(i, "expected )");
    i++;
    return langchainTool(at, settings, kind === "DynamicTool" ? undefined : settings.schema, kind);
  }

  /**
   * `new WeatherTool(...)` of a tool class of this file. What the constructor is given (API keys, clients) doesn't
   * change the tool: LangChain sets the class's fields after the constructor's fields, so even name/description
   * given there are replaced by the class's own.
   */
  function classInstance(className: string, length: number): Record<string | symbol, unknown> {
    const at = i;
    i += length;
    const tool = classTool(className, at);
    const before = i;
    skip();
    if (source[i] === "(") {
      i++;
      skipCode();
      if (source[i] !== ")") fail(i, "expected )");
      i++;
    } else i = before;
    return tool;
  }

  /** An app's own LangChain JS tool class, sent as convertToOpenAITool() sends an instance of it. */
  function classTool(className: string, at: number): Record<string | symbol, unknown> {
    const { base, settings } = classSettings(className, at, new Set());
    const label = `the tool class ${className}`;
    if (base === "Tool" && settings.schema !== undefined) fail(at, `${label}, a Tool with its own schema`);
    const kind = base === "Tool" ? "DynamicTool" : base;
    return langchainTool(at, settings, kind === "DynamicTool" ? undefined : settings.schema, kind, label);
  }

  /**
   * What an instance of the class has as name, description and schema, in the order JS sets them: the parent class
   * (its fields, then its constructor), then what this constructor passes to super({...}) for a Dynamic*Tool, then
   * this class's fields, then `this.x = ...` in its constructor.
   */
  function classSettings(className: string, at: number, chain: Set<string>): { base: LcBase; settings: Record<string, unknown> } {
    const cls = jsClass(source, className)!;
    const where = (v: number, run: () => unknown): unknown => {
      const save = i;
      i = v;
      try {
        return run();
      } finally {
        i = save;
      }
    };
    let base: LcBase;
    let settings: Record<string, unknown> = {};
    if (LC_BASES.has(cls.parent)) base = cls.parent as LcBase;
    else if (!chain.has(cls.parent) && cls.parent !== className && jsClass(source, cls.parent)) ({ base, settings } = classSettings(cls.parent, at, new Set([...chain, className])));
    else if (importedFrom(cls.parent)?.startsWith(".")) return fail(cls.at, `${className} extends ${cls.parent}, which is imported from another file`);
    else return fail(cls.at, `${className} extends ${cls.parent}, which isn't a LangChain tool class regressly reads`);
    for (const g of cls.getters) fail(cls.at, `a ${g} getter in ${className}, which runs code`);
    if ((base === "DynamicStructuredTool" || base === "DynamicTool") && cls.parent === base) {
      if (cls.superArg === undefined) fail(cls.at, `${className} extends ${base} without a constructor that calls super({...})`);
      where(cls.superArg!, () => {
        if (source[i] !== "{") fail(i, `${className} passes its settings to super() from code`);
        settings = { ...settings, ...map(TOOL_KEYS) };
      });
    }
    for (const f of cls.fields) settings = { ...settings, [f.key]: where(f.value, value) };
    for (const f of cls.assigned) {
      // this.name = params.name ?? this.name: what the tool is called depends on how it's made
      try {
        settings = { ...settings, [f.key]: where(f.value, value) };
      } catch (error) {
        if (error instanceof CodeError) fail(f.value, `${className}'s constructor sets this.${f.key} from code`);
        throw error;
      }
    }
    return { base, settings };
  }

  /**
   * A LangChain JS tool, as convertToOpenAITool() (what bindTools() calls) sends it. tool(fn, { ... }) and
   * new DynamicTool / DynamicStructuredTool({ ... }) share it:
   *   - no schema, a z.string() or a JSON Schema of type string: a DynamicTool, which takes one text field, `input`
   *   - zod: zod's output schema made strict (langchainSchema); a JSON Schema written out: sent as written
   *   - tool() with no description uses the schema's description, then "<name> tool"; the classes keep none.
   */
  function langchainTool(
    at: number,
    settings: Record<string, unknown>,
    schema: unknown,
    kind: "tool" | "DynamicTool" | "DynamicStructuredTool" | "StructuredTool" = "tool",
    label?: string,
  ): Record<string | symbol, unknown> {
    const what = label ?? (kind === "tool" ? "a LangChain tool()" : `a ${kind}`);
    if (typeof settings.name !== "string") fail(at, settings.name === undefined ? `${what} with no name` : `${what} whose name isn't text`);
    if (settings.description !== undefined && typeof settings.description !== "string") fail(at, `${what} whose description isn't text`);
    const zod = schema instanceof ZodSchema && !schema.plain;
    if (schema !== undefined && !zod && !isPlainJson(schema)) fail(at, `${what} whose schema isn't zod or a JSON Schema written out`);
    if (kind === "DynamicStructuredTool" && schema === undefined) fail(at, `${label ?? "a DynamicStructuredTool"} with no schema`);
    if (kind === "StructuredTool" && schema === undefined) fail(at, `${what}, a StructuredTool with no schema (LangChain sends it with no parameters)`);
    const json = (zod ? (schema as ZodSchema).schema : schema) as Record<string, unknown> | undefined;
    if (kind === "StructuredTool" && json!.type !== "object") fail(at, `${what}, whose schema isn't an object (LangChain sends it as it is, and models take an object)`);
    const textInput = kind === "DynamicTool" || json === undefined || (kind === "tool" && json.type === "string");
    const description =
      (settings.description as string | undefined) ?? (kind === "tool" ? ((typeof json?.description === "string" ? json.description : undefined) ?? `${settings.name} tool`) : undefined);
    const tool: Record<string | symbol, unknown> = {
      name: settings.name,
      ...(description !== undefined ? { description } : {}),
      input_schema: textInput
        ? { type: "object", properties: { input: { type: "string" } }, additionalProperties: false }
        : zod
          ? plainJson(langchainSchema(json!))
          : plainJson(json!),
    };
    tool[AI_TOOL] = true;
    return tool;
  }

  /**
   * A zod schema as the library sends it: the AI SDK (a tool() with no name of its own) closes every object; the
   * OpenAI Agents SDK (a tool() with a name) makes it strict its own way. jsonSchema() is sent as written.
   */
  function sentSchema(schema: ZodSchema, library: "ai-sdk" | "agents"): Record<string, unknown> {
    if (schema.plain) return schema.schema;
    if (library === "ai-sdk") return plainJson(closeObjects(schema.schema));
    return plainJson(agentsSchema(schema.schema));
  }

  /** The module a name is imported from with import { name } or import name, if it is. */
  function importedFrom(name: string): string | undefined {
    for (const m of source.matchAll(/^\s*import\s+(?:type\s+)?([^;]*?)\s+from\s*["']([^"']+)["']/gm)) {
      if (new RegExp(`(?:^|[\\s,{])${name.replace(/\$/g, "\\$")}(?:$|[\\s,}])`).test(m[1])) return m[2];
    }
    return undefined;
  }

  /** Whether this file imports tool from a package whose name matches. */
  function importsTool(pkg: RegExp): boolean {
    for (const m of source.matchAll(/^\s*import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm)) if (/(?:^|[\s,])tool(?:$|[\s,])/.test(m[1]) && pkg.test(m[2])) return true;
    return false;
  }

  /** A JSON Schema written out in full: plain objects, lists, text, numbers, true/false and null, nothing made by code. */
  function isPlainJson(value: unknown): value is Record<string, unknown> {
    const plain = (v: unknown): boolean =>
      v === null || ["string", "number", "boolean"].includes(typeof v) || (Array.isArray(v) ? v.every(plain) : !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype && Object.values(v).every(plain));
    return !!value && typeof value === "object" && !Array.isArray(value) && plain(value);
  }

  /** A function that returns a value directly: `({ session }) => tool({...})`, `async x => (...)`. */
  function arrowBody(): unknown {
    const from = i;
    let j = i;
    if (source.startsWith("async", j) && /\s/.test(source[j + 5] ?? "")) j = j + 5 + /^\s*/.exec(source.slice(j + 5))![0].length;
    if (source[j] === "(") {
      i = j + 1;
      skipCode();
      j = i + 1;
    } else {
      const param = /^[A-Za-z_$][\w$]*/.exec(source.slice(j, j + 100))?.[0];
      if (!param) return undefined;
      j += param.length;
    }
    const m = /^\s*(?::[^=;{]+?)?\s*=>\s*/.exec(source.slice(j, j + 300));
    if (!m) {
      i = from;
      return undefined;
    }
    i = j + m[0].length;
    if (source[i] === "{") fail(from, "a function with a body; point at the tool() it returns, or copy it into the test file");
    return value();
  }

  /**
   * Skip code up to the , or closing bracket that ends it (not taken), for the parts of a tool() call that are code.
   * Knows strings, templates with ${...}, comments and regexes, so brackets inside them don't count.
   */
  function skipCode(): void {
    let depth = 0;
    let last = "(";
    while (i < source.length) {
      const c = source[i];
      if (source.startsWith("//", i)) {
        i = lineEnd();
        continue;
      }
      if (source.startsWith("/*", i)) {
        const close = source.indexOf("*/", i + 2);
        i = close < 0 ? source.length : close + 2;
        continue;
      }
      if (/\s/.test(c)) {
        i++;
        continue;
      }
      if (c === "'" || c === '"') {
        let j = i + 1;
        while (j < source.length && source[j] !== c) j += source[j] === "\\" ? 2 : 1;
        i = j + 1;
      } else if (c === "`") {
        i++;
        while (i < source.length && source[i] !== "`") {
          if (source[i] === "\\") i += 2;
          else if (source.startsWith("${", i)) {
            i += 2;
            skipCode();
            i++;
          } else i++;
        }
        i++;
      } else if (c === "/" && /[(,=:[!&|?{};+\-*%<>~^]/.test(last)) regex();
      else if ("([{".includes(c)) {
        depth++;
        i++;
      } else if (")]}".includes(c)) {
        if (!depth) return;
        depth--;
        i++;
      } else if (c === "," && !depth) return;
      else i++;
      last = c;
    }
  }

  /**
   * The constant spread in at i, `...SHARED` in JS or `*SHARED` / `**SHARED` in Python: a list in a list, a map in a
   * map. Undefined when nothing is spread here; anything but a constant's name is refused.
   */
  function spread(into: "list" | "map", keep?: Set<string>): unknown {
    const mark = language === "js" ? "..." : into === "list" ? "*" : "**";
    if (!source.startsWith(mark, i)) return undefined;
    const at = i;
    i += mark.length;
    skip();
    const word = /^[A-Za-z_$][\w$]*/.exec(source.slice(i, i + 100))?.[0];
    const rest = source.slice(i + (word?.length ?? 0));
    if (into === "map" && word && /^\s*\.\s*shape\s*[,}]/.test(rest)) return value();
    if (!word || !/^\s*(?:[,\]})]|\/\/|\/\*|#)/.test(rest)) fail(at, "items spread in from elsewhere");
    // tool({ ...config, execute }): of the constant too, only the keys that are kept are read
    const from = keep && language === "js" ? valueStart(source, word!, "js") : undefined;
    if (from !== undefined && source[from] === "{") {
      const after = i + word!.length;
      i = from;
      const kept = map(keep);
      i = after;
      return kept;
    }
    const found = constant(word!, at);
    if (!found) fail(at, `"${word}" is spread in, but isn't a constant of this file`);
    const isList = Array.isArray(found!.value);
    if (isList !== (into === "list") || !found!.value || typeof found!.value !== "object" || found!.value instanceof ZodSchema) fail(at, `"${word}" is spread into a ${into} but isn't one`);
    i += word!.length;
    return found!.value;
  }

  function list(close: string): unknown[] {
    i++;
    const out: unknown[] = [];
    for (;;) {
      skip();
      if (source[i] === close) {
        i++;
        return out;
      }
      const more = spread("list");
      if (more) out.push(...(more as unknown[]));
      else out.push(value());
      skip();
      if (source[i] === ",") i++;
      else if (source[i] !== close) fail(i, expected(close));
    }
  }

  /** With `keep`, only those keys are read; the values of the others are code, skipped. */
  function map(keep?: Set<string>): Record<string, unknown> {
    i++;
    const out: Record<string, unknown> = {};
    for (;;) {
      skip();
      if (source[i] === "}") {
        i++;
        return out;
      }
      const at = i;
      const more = spread("map", keep);
      if (more) {
        for (const [k, v] of Object.entries(more)) if (!keep || keep.has(k)) out[k] = v;
        skip();
        if (source[i] === ",") i++;
        else if (source[i] !== "}") fail(i, expected("}"));
        continue;
      }
      let key = joinedString();
      if (key === undefined && language === "js") {
        const word = /^[A-Za-z_$][\w$]*|^\d+/.exec(source.slice(i, i + 100))?.[0];
        if (word) {
          i += word.length;
          key = word;
        }
      }
      if (key === undefined) fail(at, "a key that isn't plain text");
      skip();
      const skipped = keep && !keep.has(key as string);
      // code in a tool() call: execute: async (input) => {...}, a method execute(input) {...}, async execute() {...}
      if (skipped) {
        if (source[i] === ":") i++;
        skipCode();
      } else if (language === "js" && key === "get" && /^[A-Za-z_$][\w$]*\s*\(\s*\)/.test(source.slice(i, i + 200))) {
        // zod 4 writes a schema that holds itself with a getter: get replies() { return z.array(Comment); }
        const field = /^[\w$]+/.exec(source.slice(i))![0];
        const body = /^[\w$]+\s*\(\s*\)\s*(?::[^{};]*)?\{\s*return\b/.exec(source.slice(i));
        if (!body) fail(at, "a getter that does more than return a value");
        i += body![0].length;
        out[field] = value();
        skip();
        if (source[i] === ";") i++;
        skip();
        if (source[i] !== "}") fail(at, "a getter that does more than return a value");
        i++;
      } else if (language === "js" && /[,}]/.test(source[i])) {
        // shorthand { getWeather }: the constant of that name
        const found = constant(key as string, at);
        if (!found) fail(at, "a shorthand key that names a variable");
        out[key as string] = found!.value;
      } else if (language === "js" && HANDLER_KEYS.has(key as string) && source[i] === "(") {
        skipCode(); // a method: handler(input) { ... }
      } else if (language === "js" && key === "async" && HANDLER_KEYS.has(/^[\w$]+/.exec(source.slice(i, i + 50))?.[0] ?? "")) {
        skipCode(); // async handler(input) { ... }
      } else {
        if (source[i] !== ":") fail(i, "expected :");
        i++;
        if (language === "js" && HANDLER_KEYS.has(key as string)) skipCode();
        else out[key as string] = value();
      }
      skip();
      if (source[i] === ",") i++;
      else if (source[i] !== "}") fail(i, expected("}"));
    }
  }

  const result = ownClass ? classTool(name, ownClass.at) : mcp.length ? mcpTool() : value();
  return { value: result, line: lineOf(source, i0) };
}

import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { CodeError, dedent, unescape } from "./code.js";

/**
 * Read the tools a Python app defines with code, rather than as plain dicts:
 *
 *   @tool                                   # LangChain (also @tool("name"), @tool(parse_docstring=True))
 *   def get_weather(city: str, units: Literal["c", "f"] = "c") -> str:
 *       """Get the weather for a city."""
 *
 *   @function_tool                          # OpenAI Agents SDK
 *   def get_weather(city: str) -> str: ...
 *
 *   class GetWeather(BaseModel):            # Pydantic, as given to bind_tools() or pydantic_function_tool()
 *       """Get the weather for a city."""
 *       city: str = Field(description="The city")
 *
 * The type hints become the JSON Schema the model sees: str, int, float, bool, list[...], dict[...], Optional and
 * unions, Literal, Annotated, datetime/date/UUID, Enum classes and other models in the same file. Field(...) and
 * Annotated[...] give descriptions, defaults and limits. Anything else (a type imported from another file, a default
 * made by calling code) is refused by name rather than guessed, so a test never offers the model a different tool
 * than the app does. Like the JS side, nested models are written in place (pydantic uses $defs/$ref; the meaning is
 * the same) and the `title` labels pydantic adds are left out.
 */

type Expr =
  | { k: "name"; name: string; at: number }
  | { k: "str"; value: string; at: number }
  | { k: "num"; value: number; at: number }
  | { k: "const"; value: null | boolean | "..."; at: number }
  | { k: "sub"; base: Expr; args: Expr[]; at: number }
  | {
      k: "call";
      fn: Expr;
      args: Expr[];
      kwargs: Record<string, Expr>;
      at: number;
    }
  | { k: "or"; items: Expr[]; at: number }
  | { k: "list"; items: Expr[]; at: number }
  | { k: "dict"; entries: [Expr, Expr][]; at: number };

type Fail = (at: number, what: string) => never;
/** Reads another top-level constant of the same file (src/literal.ts does), or undefined when there is none. */
export type Constant = (name: string) => { value: unknown } | undefined;
type Schema = Record<string, unknown>;

/**
 * Other files of the app, for a Pydantic model or Enum the tool's file imports (from .schemas import SearchInput).
 * `path` is this file's path (relative to the folder regressly runs in, or absolute); `read` returns another file's
 * text, or undefined when it can't be read. Files outside the folder regressly runs in are never read.
 */
export interface AppFiles {
  path: string;
  read: (path: string) => string | undefined;
  /** Files already on the way here, so two files that import each other don't loop. */
  chain?: string[];
  /** Read a model that holds itself, with "$ref". Tools are sent in other ways, so there it is refused. */
  trees?: boolean;
  /** The same for zod schemas: those found so far that hold themselves, by their place in the answer's "$defs". */
  zodTrees?: ZodTrees;
}

export interface ZodTrees {
  /** The "$defs" name of a constant that was met again inside itself, by file and name. */
  names: Map<string, string>;
  defs: Record<string, Record<string, unknown>>;
}

/** The module and the name it has there, when `name` comes from a `from module import ...` line. */
export function importOf(source: string, name: string): { module: string; name: string } | undefined {
  const line = /^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n]*(?:\\\n[^\n]*)*)/gm;
  for (const m of source.matchAll(line)) {
    const list = m[2].replace(/#[^\n]*/g, "").replace(/[()\\]/g, " ");
    for (const item of list.split(",")) {
      const words = item.trim().split(/\s+/);
      const [orig, as, local] = words;
      if (!orig || orig === "*") continue;
      if ((as === "as" ? local : orig) === name) return { module: m[1], name: orig };
    }
  }
  return undefined;
}

export function insideProject(path: string): boolean {
  const rel = relative(process.cwd(), resolve(path));
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + "/") && !rel.startsWith("..\\") && !isAbsolute(rel);
}

/**
 * Where Python would find `module` for code in `file`: a relative import (.schemas, ..models) from the file's folder;
 * an absolute one (app.schemas) from the file's folder and each folder above it inside the project, which covers
 * both app/ and src/app/ layouts. Each place is tried as module.py, then module/__init__.py.
 */
export function modulePaths(module: string, file: string): string[] {
  const dots = /^\.*/.exec(module)![0].length;
  const parts = module.slice(dots).split(".").filter(Boolean);
  const tries = (dir: string) => (parts.length ? [join(dir, ...parts) + ".py", join(dir, ...parts, "__init__.py")] : [join(dir, "__init__.py")]);
  let dir = dirname(file);
  if (dots) {
    for (let n = 1; n < dots; n++) dir = join(dir, "..");
    return tries(dir).filter(insideProject);
  }
  const out: string[] = [];
  for (let n = 0; n < 20; n++) {
    out.push(...tries(dir));
    const up = dirname(dir);
    if (up === dir || !insideProject(join(up, "x"))) break;
    dir = up;
  }
  return out.filter(insideProject);
}

function codeFail(source: string, label: string, path: string): Fail {
  return (where, what) => {
    const snippet = source.slice(where, where + 40).split("\n")[0];
    throw new CodeError(
      `${label} in ${path} is built with code at line ${lineOf(source, where)} (${what}: \`${snippet}\`), so regressly can't read it. Point at a tool written out in full, or copy it into the test file`,
    );
  };
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

/** Pydantic's ready-made types and those of Python's own modules, as pydantic writes them (test/fixtures/pydantic/types.json). */
const READY_MADE: Record<string, Record<string, unknown>> = {
  JsonValue: {},
  Json: {contentMediaType: "application/json", contentSchema: {}, type: "string"},
  PositiveInt: {exclusiveMinimum: 0, type: "integer"},
  NegativeInt: {exclusiveMaximum: 0, type: "integer"},
  NonNegativeInt: {minimum: 0, type: "integer"},
  NonPositiveInt: {maximum: 0, type: "integer"},
  PositiveFloat: {exclusiveMinimum: 0, type: "number"},
  NegativeFloat: {exclusiveMaximum: 0, type: "number"},
  NonNegativeFloat: {minimum: 0, type: "number"},
  NonPositiveFloat: {maximum: 0, type: "number"},
  FiniteFloat: {type: "number"},
  StrictStr: {type: "string"},
  StrictInt: {type: "integer"},
  StrictFloat: {type: "number"},
  StrictBool: {type: "boolean"},
  SecretStr: {format: "password", type: "string", writeOnly: true},
  SecretBytes: {format: "password", type: "string", writeOnly: true},
  Base64Str: {format: "base64", type: "string"},
  Base64Bytes: {format: "base64", type: "string"},
  AwareDatetime: {format: "date-time", type: "string"},
  NaiveDatetime: {format: "date-time", type: "string"},
  PastDate: {format: "date", type: "string"},
  FutureDate: {format: "date", type: "string"},
  PastDatetime: {format: "date-time", type: "string"},
  FutureDatetime: {format: "date-time", type: "string"},
  FilePath: {format: "file-path", type: "string"},
  DirectoryPath: {format: "directory-path", type: "string"},
  NewPath: {format: "path", type: "string"},
  UUID1: {format: "uuid1", type: "string"},
  UUID3: {format: "uuid3", type: "string"},
  UUID4: {format: "uuid4", type: "string"},
  UUID5: {format: "uuid5", type: "string"},
  AnyHttpUrl: {format: "uri", minLength: 1, type: "string"},
  FileUrl: {format: "uri", minLength: 1, type: "string"},
  WebsocketUrl: {format: "uri", maxLength: 2083, minLength: 1, type: "string"},
  IPvAnyAddress: {format: "ipvanyaddress", type: "string"},
  ByteSize: {anyOf: [{pattern: "^\\s*(\\d*\\.?\\d+)\\s*(\\w+)?", type: "string"}, {minimum: 0, type: "integer"}]},
  Decimal: {anyOf: [{type: "number"}, {type: "string"}]},
  Path: {format: "path", type: "string"},
  timedelta: {format: "duration", type: "string"},
  bytes: {format: "binary", type: "string"},
  IPv4Address: {format: "ipv4", type: "string"},
  IPv6Address: {format: "ipv6", type: "string"},
  frozenset: {items: {}, type: "array", uniqueItems: true},
  deque: {items: {}, type: "array"},
};

/** Pydantic's functions for a type with limits, and the type each one is about. */
const CONSTRAINED: Record<string, Schema> = {
  constr: { type: "string" },
  conint: { type: "integer" },
  confloat: { type: "number" },
  conlist: { type: "array", items: {} },
};

/** What is only about checking or cleaning the answer in the app, and never in the schema. */
function withoutChecks(kwargs: Record<string, Expr>): Record<string, Expr> {
  const checks = ["strict", "strip_whitespace", "to_lower", "to_upper", "ascii_only", "allow_inf_nan"];
  return Object.fromEntries(Object.entries(kwargs).filter(([key]) => !checks.includes(key)));
}

/** The limits in an Annotated[...] note, as Field() names them: StringConstraints(max_length=5), and Ge(0) or Len(1, 3) of annotated_types. */
function limitsOf(meta: Expr & { k: "call" }): Record<string, Expr> | undefined {
  const name = short(meta.fn) ?? "";
  const [first, second] = meta.args;
  const { min_length, max_length } = meta.kwargs;
  const given = (o: Record<string, Expr | undefined>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v)) as Record<string, Expr>;
  if (name === "StringConstraints" && !first) return withoutChecks(meta.kwargs);
  if (name === "Len") return given({ min_length: first ?? min_length, max_length: second ?? max_length });
  if (name === "MinLen") return given({ min_length: first ?? min_length });
  if (name === "MaxLen") return given({ max_length: first ?? max_length });
  if (name === "Interval" && !first) return meta.kwargs;
  if (/^(?:Gt|Ge|Lt|Le)$/.test(name)) return given({ [name.toLowerCase()]: first ?? meta.kwargs[name.toLowerCase()] });
  if (name === "MultipleOf") return given({ multiple_of: first ?? meta.kwargs.multiple_of });
  return undefined;
}

/** Reads one Python expression: names, strings, numbers, subscripts, calls, `|`, lists and tuples. */
class Reader {
  depth = 0;
  constructor(
    private src: string,
    public i: number,
    private fail: Fail,
    /** The text of a constant, for an f-string that fills it in. */
    private filled?: (word: string) => string | undefined,
  ) {}

  /** Spaces and comments; newlines only inside brackets, where Python ignores them. */
  ws(): void {
    for (;;) {
      const c = this.src[this.i];
      if (c === " " || c === "\t" || c === "\r" || (c === "\n" && this.depth > 0)) this.i++;
      else if (c === "\\" && this.src[this.i + 1] === "\n") this.i += 2;
      else if (c === "#" && this.depth > 0) {
        const nl = this.src.indexOf("\n", this.i);
        this.i = nl < 0 ? this.src.length : nl;
      } else return;
    }
  }

  peek(): string {
    this.ws();
    return this.src[this.i] ?? "";
  }

  expr(): Expr {
    const at = this.i;
    const first = this.primary();
    if (this.peek() !== "|") return first;
    const items = [first];
    while (this.peek() === "|") {
      this.i++;
      items.push(this.primary());
    }
    return { k: "or", items, at };
  }

  string(): string | undefined {
    const m = /^([rRbBuUfF]{0,2})(['"])/.exec(this.src.slice(this.i, this.i + 3));
    if (!m) return undefined;
    const from = this.i;
    const prefix = m[1].toLowerCase();
    this.i += m[1].length;
    const quote = this.src.startsWith(m[2].repeat(3), this.i) ? m[2].repeat(3) : m[2];
    let j = this.i + quote.length;
    while (j < this.src.length && !this.src.startsWith(quote, j)) {
      if (this.src[j] === "\\") j++;
      else if (quote.length === 1 && this.src[j] === "\n") this.fail(from, "a string that doesn't end on its line");
      j++;
    }
    if (j >= this.src.length) this.fail(from, "a string that never ends");
    const body = this.src.slice(this.i + quote.length, j);
    if (prefix.includes("f")) {
      const raw = prefix.includes("r");
      let out = "";
      let last = 0;
      for (const m of body.matchAll(/\{\{|\}\}|\{([^{}]*)\}?/g)) {
        const word = /^\s*([A-Za-z_]\w*)\s*$/.exec(m[1] ?? "")?.[1];
        const text = m[1] === undefined && m[0].length === 2 ? m[0][0] : word && m[0].endsWith("}") ? this.filled?.(word) : undefined;
        if (text === undefined) this.fail(from, "an f-string that fills in code");
        out += unescape(body.slice(last, m.index), raw) + text;
        last = m.index + m[0].length;
      }
      this.i = j + quote.length;
      return out + unescape(body.slice(last), raw);
    }
    this.i = j + quote.length;
    const text = unescape(body, prefix.includes("r"));
    return prefix.includes("f") ? text.replace(/\{\{/g, "{").replace(/\}\}/g, "}") : text;
  }

  primary(): Expr {
    this.ws();
    const at = this.i;
    const c = this.src[this.i];
    let text = this.string();
    if (text !== undefined) {
      // "a" "b" is one string
      for (;;) {
        const before = this.i;
        this.ws();
        const more = this.string();
        if (more === undefined) {
          this.i = before;
          break;
        }
        text += more;
      }
      return { k: "str", value: text, at };
    }
    const num = /^-?\s*(?:\d[\d_]*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(this.src.slice(this.i, this.i + 40));
    if (num) {
      this.i += num[0].length;
      return { k: "num", value: Number(num[0].replace(/[\s_]/g, "")), at };
    }
    if (this.src.startsWith("...", this.i)) {
      this.i += 3;
      return { k: "const", value: "...", at };
    }
    if (c === "[" || c === "(") {
      const items = this.items(c === "[" ? "]" : ")").args;
      // (str | None) is the type in brackets, not a tuple
      if (c === "(" && items.length === 1 && !/,\s*\)$/.test(this.src.slice(at, this.i))) return items[0];
      return { k: "list", items, at };
    }
    if (c === "{") {
      this.i++;
      this.depth++;
      const entries: [Expr, Expr][] = [];
      while (this.peek() !== "}") {
        const key = this.expr();
        if (this.peek() !== ":") this.fail(this.i, "expected :");
        this.i++;
        entries.push([key, this.expr()]);
        const sep = this.peek();
        if (sep === ",") this.i++;
        else if (sep !== "}") this.fail(this.i, "expected , or }");
      }
      this.i++;
      this.depth--;
      return { k: "dict", entries, at };
    }
    const word = /^[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*/.exec(this.src.slice(this.i, this.i + 200))?.[0];
    if (!word) return this.fail(at, "not a value regressly can read");
    this.i += word.length;
    // default_factory=lambda: [1, 2]: what it makes is only known when the app runs
    if (word === "lambda") {
      this.skipLambda();
      return { k: "name", name: word, at };
    }
    const name = word.replace(/\s/g, "");
    if (name === "None" || name === "True" || name === "False")
      return {
        k: "const",
        value: name === "None" ? null : name === "True",
        at,
      };
    let out: Expr = { k: "name", name, at };
    for (;;) {
      const before = this.i;
      const next = this.peek();
      if (next === "[") out = { k: "sub", base: out, args: this.items("]").args, at };
      else if (next === "(") {
        const { args, kwargs } = this.items(")");
        out = { k: "call", fn: out, args, kwargs, at };
      } else {
        this.i = before;
        return out;
      }
    }
  }

  /** To the end of a lambda's body: the comma or bracket after it, or the end of the line. */
  private skipLambda(): void {
    let depth = 0;
    let body = false;
    for (; this.i < this.src.length; this.i++) {
      const text = /^(?:"""[\s\S]*?"""|\'\'\'[\s\S]*?\'\'\'|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|#[^\n]*)/.exec(this.src.slice(this.i));
      if (text) {
        this.i += text[0].length - 1;
        continue;
      }
      const c = this.src[this.i];
      if ("([{".includes(c)) depth++;
      else if (depth && ")]}".includes(c)) depth--;
      else if (depth) continue;
      else if (!body) body = c === ":";
      else if (",)]}".includes(c) || (c === "\n" && this.depth === 0)) return;
    }
  }

  /** `[a, b]`, `(a, b)` or call arguments `(a, key=b)`; the opening bracket is at i. */
  items(close: string): { args: Expr[]; kwargs: Record<string, Expr> } {
    this.i++;
    this.depth++;
    const args: Expr[] = [];
    const kwargs: Record<string, Expr> = {};
    for (;;) {
      if (this.peek() === close) {
        this.i++;
        this.depth--;
        return { args, kwargs };
      }
      if (this.src[this.i] === "*") this.fail(this.i, "items spread in from elsewhere");
      const key = /^([A-Za-z_]\w*)\s*=(?!=)/.exec(this.src.slice(this.i, this.i + 100));
      if (key && close === ")") {
        this.i += key[0].length;
        kwargs[key[1]] = this.expr();
      } else args.push(this.expr());
      const sep = this.peek();
      if (sep === ",") this.i++;
      else if (sep !== close) this.fail(this.i, `expected , or ${close}`);
    }
  }
}

/** The last part of a dotted name: pydantic.BaseModel -> BaseModel. */
function short(e: Expr): string | undefined {
  return e.k === "name" ? e.name.split(".").pop() : undefined;
}

/** inspect.cleandoc: the first line as is, the rest dedented, blank lines at either end dropped. */
function cleandoc(text: string): string {
  const [first, ...rest] = text.split("\n");
  return [first.trim(), dedent(rest.join("\n"))].join("\n").trim();
}

const SECTIONS = /^(Args|Arguments|Parameters|Params|Returns?|Raises|Yields?|Examples?|Notes?|Attributes|See Also):\s*$/;

/** A Google-style docstring: the text before its first section, and the descriptions under Args:. */
function parseDocstring(doc: string): {
  summary: string;
  args: Record<string, string>;
} {
  const lines = doc.split("\n");
  const first = lines.findIndex((l) => SECTIONS.test(l.trim()));
  const summary = (first < 0 ? lines : lines.slice(0, first)).join("\n").trim();
  const args: Record<string, string> = {};
  const start = lines.findIndex((l) => /^(Args|Arguments|Parameters|Params):\s*$/.test(l.trim()));
  if (start >= 0) {
    let current: string | undefined;
    let indent = -1;
    for (const line of lines.slice(start + 1)) {
      if (!line.trim()) continue;
      const lead = /^\s*/.exec(line)![0].length;
      if (indent < 0) indent = lead;
      if (lead < indent || SECTIONS.test(line.trim())) break;
      const m = /^\s*\*{0,2}(\w+)\s*(?:\([^)]*\))?\s*:\s*(.*)$/.exec(line);
      if (lead === indent && m) {
        current = m[1];
        args[current] = m[2].trim();
      } else if (current) args[current] = `${args[current]} ${line.trim()}`.trim();
    }
  }
  return { summary, args };
}

/** Where a top-level `def name(` or `class name` starts, if the file has one. */
function definition(source: string, name: string): { kind: "def" | "class"; index: number; header: number } | undefined {
  const def = new RegExp(`^(?:async[ \\t]+)?def[ \\t]+${name}[ \\t]*(?=\\()`, "m").exec(source);
  if (def) return { kind: "def", index: def.index, header: def.index + def[0].length };
  const cls = new RegExp(`^class[ \\t]+${name}\\b[ \\t]*`, "m").exec(source);
  if (cls)
    return {
      kind: "class",
      index: cls.index,
      header: cls.index + cls[0].length,
    };
  return undefined;
}

/** The decorators right above a top-level definition, read as expressions. */
function decorators(source: string, index: number, reader: (at: number) => Reader): Expr[] {
  const lines = source.slice(0, index).split("\n");
  lines.pop();
  let start = index;
  let top = -1;
  for (let n = lines.length - 1; n >= 0; n--) {
    const line = lines[n];
    if (!/^(@|[ \t]+\S|\)|#)/.test(line)) break;
    start -= line.length + 1;
    if (line.startsWith("@")) top = start;
  }
  if (top < 0) return [];
  const out: Expr[] = [];
  for (const m of source.slice(top, index).matchAll(/^@/gm)) {
    const r = reader(top + m.index! + 1);
    out.push(r.expr());
  }
  return out;
}

const lifted = { source: "", tools: new Map<string, { from: number; to: number; indent: string }[]>() };

/** The @tool functions a file makes inside its functions or classes, by name, with the lines each one takes. */
function innerTools(source: string): typeof lifted.tools {
  if (lifted.source === source) return lifted.tools;
  const tools: typeof lifted.tools = new Map();
  const starts = /^([ \t]+)@(?:[A-Za-z_]\w*\.)*(?:tool|function_tool)\b/gm;
  for (const m of source.matchAll(starts)) {
    const def = new RegExp(`^${m[1]}(?:async[ \\t]+)?def[ \\t]+([A-Za-z_]\\w*)`, "gm");
    def.lastIndex = m.index;
    const found = def.exec(source);
    // only its other decorators and their settings stand between the two
    if (!found || new RegExp(`^${m[1]}(?![@ \\t)#\\n])`, "m").test(source.slice(m.index, found.index))) continue;
    // it goes on while the lines are indented deeper; the ) of a long parameter list stands at its own indent
    const rest = source.slice(found.index + found[0].length);
    const end = new RegExp(`\\n(?!${m[1]}[ \\t)]|[ \\t]*\\r?(?:\\n|$))`).exec(rest);
    const to = found.index + found[0].length + (end ? end.index : rest.length);
    tools.set(found[1], [...(tools.get(found[1]) ?? []), { from: m.index, to, indent: m[1] }]);
  }
  Object.assign(lifted, { source, tools });
  return tools;
}

/**
 * The file with a tool made inside a function moved out to the left margin, on the same lines, so it reads as a
 * top-level one. As it was when `name` is defined at the top level, or isn't a tool.
 */
function liftTool(source: string, name: string, path = "the file"): string {
  if (!/^[ \t]+@/m.test(source) || definition(source, name)) return source;
  const found = innerTools(source).get(name);
  if (!found) return source;
  if (found.length > 1) throw new CodeError(`${path} makes ${found.length} tools called ${name} inside its functions, so regressly can't tell which one to read. Copy the one you need into the test file`);
  const { from, to, indent } = found[0];
  const own = source.slice(from, to).split("\n").map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line));
  return source.slice(0, from) + own.join("\n") + source.slice(to);
}

/** The line a tool, class or function called `name` is defined on. */
export function pythonLine(source: string, name: string): number {
  const at = definition(source, name)?.index ?? innerTools(source).get(name)?.[0].from ?? 0;
  const def = new RegExp(`^[ \\t]*(?:async[ \\t]+)?(?:def|class)[ \\t]+${name}\\b`, "m").exec(source.slice(at));
  return lineOf(source, at + (def?.index ?? 0));
}

/** Is `name` a top-level function marked @tool / @function_tool or a LangChain tool class ("tool"), or another class? Used by scan to decide what to list. */
export function pythonDefinition(source: string, name: string): "tool" | "class" | "function" | undefined {
  if (!definition(source, name)) {
    const inner = innerTools(source).get(name)?.length ?? 0;
    if (inner !== 1) return inner ? "tool" : undefined;
    source = liftTool(source, name);
  }
  const found = definition(source, name);
  if (!found) return undefined;
  if (found.kind === "class") {
    // a LangChain tool class is a tool wherever it's used; a Pydantic model only when it's given to the model
    const fail: Fail = () => {
      throw new CodeError("x");
    };
    try {
      if (new Types(source, (at) => new Reader(source, at, fail), fail).isToolClass(name)) return "tool";
    } catch {
      // not readable as a tool class
    }
    return "class";
  }
  try {
    const decs = decorators(
      source,
      found.index,
      (at) =>
        new Reader(source, at, () => {
          throw new CodeError("x");
        }),
    );
    return decs.some((d) => isToolDecorator(d)) ? "tool" : "function";
  } catch {
    return "function";
  }
}

function isToolDecorator(e: Expr): boolean {
  const fn = e.k === "call" ? e.fn : e;
  return ["tool", "function_tool"].includes(short(fn) ?? "");
}

/**
 * The tool a top-level `@tool` function or Pydantic class called `name` defines: { name, description, input_schema },
 * or undefined when the file has no top-level def or class of that name.
 */
export function pythonTool(source: string, name: string, path: string, constant?: Constant, files?: AppFiles): Schema | undefined {
  source = liftTool(source, name, path);
  const found = definition(source, name);
  if (!found) return undefined;
  const fail: Fail = (at, what) => {
    const snippet = source.slice(at, at + 40).split("\n")[0];
    throw new CodeError(
      `${name} in ${path} is built with code at line ${lineOf(source, at)} (${what}: \`${snippet}\`), so regressly can't read it. Point at a tool written out in full, or copy it into the test file`,
    );
  };
  const filled = (word: string) => {
    const value = constant?.(word)?.value;
    if (typeof value === "string") return value;
    // Python writes 1.0 as "1.0": only whole numbers written as such are sure
    return typeof value === "number" && new RegExp(`^${word}[ \\t]*(?::[^=\\n]+)?=[ \\t]*-?[\\d_]+[ \\t]*(?:#.*)?$`, "m").test(source) ? String(value) : undefined;
  };
  const reader = (at: number) => new Reader(source, at, fail, filled);
  const types = new Types(source, reader, fail, constant, files);
  if (found.kind === "class") {
    if (types.isToolClass(name)) return types.toolClass(name, found.index);
    // LangChain takes a TypedDict as a tool too, but reads it by its own rules
    const model = types.recordKind(name) === "model" ? types.model(name, found.index) : undefined;
    if (!model) throw new CodeError(`${name} in ${path} is a class but neither a Pydantic model (class ${name}(BaseModel)) nor a LangChain tool (class ${name}(BaseTool)), so regressly can't read it`);
    return {
      name,
      ...(model.doc ? { description: model.doc } : {}),
      input_schema: types.whole(model.schema),
    };
  }
  const decs = decorators(source, found.index, reader);
  const dec = decs.find(isToolDecorator);
  if (!dec) throw new CodeError(`${name} in ${path} is a function without @tool or @function_tool, so it isn't a tool regressly can read`);
  return types.functionTool(name, found.header, dec);
}

/**
 * The schema of a TypedDict or dataclass called `name`, as pydantic's TypeAdapter makes it (the OpenAI Agents SDK takes
 * both as an answer's type). Undefined when the file has no such class.
 */
export function pythonRecord(source: string, name: string, path: string, files?: AppFiles): { kind: "dataclass" | "typeddict"; schema: Schema } | undefined {
  const fail = codeFail(source, name, path);
  const types = new Types(source, (at) => new Reader(source, at, fail), fail, undefined, files);
  const kind = types.recordKind(name);
  if (!kind || kind === "model") return undefined;
  const { schema, doc } = types.model(name, 0)!;
  return { kind, schema: types.whole({ ...(doc ? { description: doc } : {}), ...schema }) };
}

/** Settings of StructuredTool.from_function() / Tool() that change how the tool runs, not what the model sees. */
const RUN_ONLY = new Set(["return_direct", "handle_tool_error", "handle_validation_error", "response_format", "metadata", "tags", "verbose", "callbacks", "error_on_invalid_docstring", "infer_schema"]);

/** `Tool(...)`'s one input, as LangChain sends it (pydantic's title label is kept here: LangChain writes it itself). */
const TOOL_INPUT: Schema = { type: "object", properties: { __arg1: { title: "__arg1", type: "string" } }, required: ["__arg1"] };

/**
 * A LangChain tool made by a call at `at`, as convert_to_openai_tool() (what bind_tools() calls) sends it:
 *
 *   lookup = StructuredTool.from_function(func=lookup_stock, name="stock", args_schema=StockInput)
 *   calc = Tool(name="calculator", func=calculate, description="Do math")   # or Tool.from_function(...)
 *
 * from_function() reads its function as @tool does (the name, the docstring, the parameters or args_schema), with
 * name=, description= and parse_docstring= on top. Tool() always takes one text input, `__arg1`. Returns undefined
 * when the call isn't one of these, and where the call ends.
 */
export function pythonToolCall(source: string, at: number, path: string, label: string, constant?: Constant, files?: AppFiles): { tool: Schema; end: number } | undefined {
  const head = /^(?:[A-Za-z_]\w*\.)*?(StructuredTool\.from_function|Tool\.from_function|Tool)\s*\(/.exec(source.slice(at, at + 200));
  const instance = !head && /^([A-Za-z_]\w*)\s*\(/.exec(source.slice(at, at + 200));
  if (instance) return toolInstance(source, at, instance[1], path, label, constant, files);
  if (!head) return undefined;
  const fail: Fail = (where, what) => {
    const snippet = source.slice(where, where + 40).split("\n")[0];
    throw new CodeError(
      `${label} in ${path} is built with code at line ${lineOf(source, where)} (${what}: \`${snippet}\`), so regressly can't read it. Point at a tool written out in full, or copy it into the test file`,
    );
  };
  const reader = (where: number) => new Reader(source, where, fail);
  const r = reader(at);
  const call = r.expr();
  if (call.k !== "call") return fail(at, "not a call");
  const types = new Types(source, reader, fail, constant, files);
  const structured = head[1] === "StructuredTool.from_function";
  const tool = structured ? "StructuredTool.from_function()" : `${head[1]}()`;
  // positional arguments, in LangChain's order
  const order = {
    "StructuredTool.from_function": ["func", "coroutine", "name", "description", "return_direct", "args_schema", "infer_schema"],
    "Tool.from_function": ["func", "name", "description", "return_direct", "args_schema", "coroutine"],
    Tool: ["name", "func", "description"],
  }[head[1]]!;
  const kwargs: Record<string, Expr> = { ...call.kwargs };
  call.args.forEach((arg, n) => {
    if (n >= order.length || order[n] in kwargs) fail(arg.at, `${tool} with arguments regressly doesn't read`);
    kwargs[order[n]] = arg;
  });
  for (const key of ["func", "coroutine", "args_schema"]) if (kwargs[key]?.k === "const" && (kwargs[key] as { value: unknown }).value === null) delete kwargs[key];
  const known = structured ? ["func", "coroutine", "name", "description", "args_schema", "parse_docstring"] : ["func", "coroutine", "name", "description"];
  for (const [key, v] of Object.entries(kwargs)) {
    if (key === "infer_schema" && types.plain(v, "infer_schema=") !== true) fail(v.at, "infer_schema=False, which regressly doesn't read");
    if (!known.includes(key) && !RUN_ONLY.has(key)) fail(v.at, `${tool} with ${key}=, which regressly doesn't read`);
  }
  const text = (key: string) => {
    const v = kwargs[key];
    if (!v) return undefined;
    const s = types.plain(v, `${key}=`);
    if (typeof s !== "string") fail(v.at, `${key}= that isn't text`);
    return s as string;
  };
  if (!structured) {
    const name = text("name") ?? fail(at, `${tool} with no name`);
    const description = text("description") ?? fail(at, `${tool} with no description`);
    return { tool: { name, description, input_schema: TOOL_INPUT }, end: r.i };
  }
  const fn = kwargs.func ?? kwargs.coroutine;
  if (!fn) return fail(at, `${tool} with no func=`);
  if (fn.k !== "name") return fail(fn.at, "a func= that isn't a function of this file");
  const found = definition(source, fn.name);
  if (!found || found.kind !== "def") {
    if (new RegExp(`^\\s*(?:from\\s+\\S+\\s+)?import\\b.*\\b${fn.name}\\b`, "m").test(source)) fail(fn.at, `"${fn.name}" is imported from another file`);
    fail(fn.at, `"${fn.name}" isn't a function defined at the top of this file`);
  }
  // the same as @tool(name=..., description=..., args_schema=..., parse_docstring=...) on the function
  const settings: Record<string, Expr> = {};
  for (const key of ["name", "description", "args_schema", "parse_docstring"]) if (kwargs[key]) settings[key] = kwargs[key];
  const made = types.functionTool(fn.name, found!.header, { k: "call", fn: { k: "name", name: "tool", at }, args: [], kwargs: settings, at });
  if (made.description === undefined) fail(at, `${tool} of a function with no docstring and no description= (LangChain refuses it)`);
  return { tool: made, end: r.i };
}

/**
 * An instance of one of the file's own LangChain tool classes, `SearchTool()` or `SearchTool(name="docs")`, as it is
 * sent: the class's fields with the settings given here on top. Undefined when `cls` isn't such a class.
 */
function toolInstance(source: string, at: number, cls: string, path: string, label: string, constant?: Constant, files?: AppFiles): { tool: Schema; end: number } | undefined {
  const fail: Fail = (where, what) => {
    const snippet = source.slice(where, where + 40).split("\n")[0];
    throw new CodeError(
      `${label} in ${path} is built with code at line ${lineOf(source, where)} (${what}: \`${snippet}\`), so regressly can't read it. Point at a tool written out in full, or copy it into the test file`,
    );
  };
  const reader = (where: number) => new Reader(source, where, fail);
  const types = new Types(source, reader, fail, constant, files);
  if (!types.isToolClass(cls)) return undefined;
  const r = reader(at);
  const call = r.expr();
  if (call.k !== "call") return fail(at, "not a call");
  if (call.args.length) fail(call.args[0].at, `${cls}() with positional arguments, which regressly doesn't read`);
  // other settings (an API client, return_direct=) change how the tool runs, not what the model sees
  const given = Object.fromEntries(Object.entries(call.kwargs).filter(([key]) => ["name", "description", "args_schema"].includes(key)));
  return { tool: types.toolClass(cls, at, given), end: r.i };
}

interface Model {
  schema: Schema;
  doc?: string;
}

interface Field {
  schema: Schema;
  required: boolean;
  alias?: string;
}

/** LangChain's tool classes an app's own tool class can extend. */
const TOOL_BASES = new Set(["BaseTool", "StructuredTool"]);

/** Names that hold a run's context, not something the model fills in. */
const INJECTED = new Set([
  "RunnableConfig",
  "InjectedToolArg",
  "InjectedState",
  "InjectedStore",
  "InjectedToolCallId",
  "ToolRuntime",
  "RunContextWrapper",
  "ToolContext",
  "CallbackManagerForToolRun",
  "AsyncCallbackManagerForToolRun",
]);

/** A TypedDict key's type without its Required[...] or NotRequired[...], and whether the key is always there. */
function presence(annotation: Expr, there: boolean): [Expr, boolean] {
  if (annotation.k !== "sub") return [annotation, there];
  const name = short(annotation.base);
  if (name === "Required" || name === "NotRequired") return [annotation.args[0], name === "Required"];
  if (name !== "Annotated") return [annotation, there];
  const [inner, inside] = presence(annotation.args[0], there);
  return [{ ...annotation, args: [inner, ...annotation.args.slice(1)] }, inside];
}

class Types {
  private seen = new Set<string>();
  /** The models found inside themselves while they were read, e.g. a comment with replies. */
  private looped = new Set<string>();
  private imports = new Map<string, { types: Types; name: string; at: number } | undefined>();
  /** Above 0 while the fields of a class are read. */
  private inClass = 0;
  constructor(
    private source: string,
    private reader: (at: number) => Reader,
    private fail: Fail,
    private constant?: Constant,
    private files?: AppFiles,
    /** Those models' schemas, for the "$defs" their "$ref"s point to, and the reader each came from. */
    private defs = new Map<string, { schema: Schema; from: Types }>(),
  ) {}

  /** A finished schema, with the "$defs" it needs. */
  whole(schema: Schema): Schema {
    return this.defs.size ? { $defs: Object.fromEntries([...this.defs].map(([name, d]) => [name, d.schema])), ...schema } : schema;
  }

  /**
   * The class `name` in another file of the app, when this file has no class of that name and imports it with
   * `from module import name` (or `... import Other as name`). Undefined when the file isn't found in the project.
   */
  private imported(name: string): { types: Types; name: string; at: number } | undefined {
    if (!this.files || this.imports.has(name)) return this.imports.get(name);
    let out: { types: Types; name: string; at: number } | undefined;
    const from = importOf(this.source, name);
    const chain = [...(this.files.chain ?? []), this.files.path];
    for (const path of from ? modulePaths(from.module, this.files.path) : []) {
      if (chain.includes(path)) continue;
      const text = this.files.read(path);
      if (text === undefined) continue;
      const fail = codeFail(text, from!.name, path);
      const types = new Types(text, (at) => new Reader(text, at, fail), fail, undefined, { ...this.files, path, chain }, this.defs);
      const found = definition(text, from!.name);
      // a package's __init__.py often only imports the class from the file that defines it
      if (!found && !importOf(text, from!.name)) continue;
      out = { types, name: from!.name, at: found?.index ?? 0 };
      break;
    }
    this.imports.set(name, out);
    return out;
  }

  /** The body of a class: the lines indented under its header. Returns [start, end) and the indent. */
  private block(header: number): { start: number; end: number; indent: string } | undefined {
    const r = this.reader(header);
    // class X(Base): or def f(...) -> T: ... the header ends at the first : outside brackets
    let i = header;
    let depth = 0;
    for (; i < this.source.length; i++) {
      const c = this.source[i];
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) depth--;
      else if (c === ":" && !depth) break;
      else if ((c === "'" || c === '"') && depth) {
        r.i = i;
        r.string();
        i = r.i - 1;
      }
    }
    const nl = this.source.indexOf("\n", i);
    if (nl < 0) return undefined;
    const rest = this.source.slice(nl + 1);
    const indent = /^([ \t]+)\S/m.exec(rest)?.[1];
    if (!indent) return undefined;
    const end = /^[^\s#]/m.exec(rest);
    return {
      start: nl + 1,
      end: end ? nl + 1 + end.index : this.source.length,
      indent,
    };
  }

  /** Statements at the block's own indent, as [index, text-from-there]. */
  private *statements(block: { start: number; end: number; indent: string }): Generator<number> {
    let i = block.start;
    while (i < block.end) {
      const nl = this.source.indexOf("\n", i);
      const lineEnd = nl < 0 ? this.source.length : nl;
      const line = this.source.slice(i, lineEnd);
      if (line.startsWith(block.indent) && /\S/.test(line[block.indent.length] ?? "") && !line.trimStart().startsWith("#")) {
        const next = yield i + block.indent.length;
        if (typeof next === "number" && next > lineEnd) {
          // the statement ran over several lines; go on after it
          const after = this.source.indexOf("\n", next);
          i = after < 0 ? this.source.length : after + 1;
          continue;
        }
      }
      i = lineEnd + 1;
    }
  }

  private docstring(at: number): string | undefined {
    const r = this.reader(at);
    const e = r.primary();
    return e.k === "str" ? cleandoc(e.value) : undefined;
  }

  private bases(name: string): { bases: Expr[]; kwargs: Record<string, Expr>; header: number; index: number } | undefined {
    const found = definition(this.source, name);
    if (!found || found.kind !== "class") return undefined;
    const r = this.reader(found.header);
    const { args: bases, kwargs } = r.peek() === "(" ? r.items(")") : { args: [], kwargs: {} };
    return { bases, kwargs, header: found.header, index: found.index };
  }

  private isEnum(name: string): boolean {
    if (!this.bases(name)) {
      const other = this.imported(name);
      return !!other && other.types.isEnum(other.name);
    }
    return !!this.bases(name)?.bases.some((b) => /Enum$/.test(short(b) ?? ""));
  }

  private isModel(name: string, depth = 0): boolean {
    if (depth > 10) return false;
    if (!this.bases(name)) {
      const other = this.imported(name);
      return !!other && other.types.isModel(other.name, depth + 1);
    }
    return !!this.bases(name)?.bases.some((b) => short(b) === "BaseModel" || (b.k === "name" && !b.name.includes(".") && this.isModel(b.name, depth + 1)));
  }

  /** What a class with typed fields is: a Pydantic model, a @dataclass, or a TypedDict. */
  recordKind(name: string, depth = 0): "model" | "dataclass" | "typeddict" | undefined {
    if (depth > 10) return undefined;
    const found = this.bases(name);
    if (!found) {
      const other = this.imported(name);
      return other?.types.recordKind(other.name, depth + 1);
    }
    if (this.isModel(name)) return "model";
    if (found.bases.some((b) => short(b) === "TypedDict" || (b.k === "name" && !b.name.includes(".") && this.recordKind(b.name, depth + 1) === "typeddict"))) return "typeddict";
    return this.dataclassDecorator(found.index) ? "dataclass" : undefined;
  }

  private dataclassDecorator(index: number): Expr | undefined {
    return decorators(this.source, index, this.reader).find((d) => short(d.k === "call" ? d.fn : d) === "dataclass");
  }

  /**
   * The fields of a Pydantic model, dataclass or TypedDict as an object schema, with fields from parents of the same
   * kind first. A model that holds itself is a "$ref" to its place in `defs`, as pydantic writes it, unless `fields` asks
   * for the object itself.
   */
  model(name: string, at: number, fields = false): Model | undefined {
    const found = this.bases(name);
    if (!found) {
      const other = this.imported(name);
      return other && other.types.model(other.name, other.at, fields);
    }
    const kind = this.recordKind(name);
    if (!kind) return undefined;
    if (this.seen.has(name)) {
      if (!this.files?.trees) this.fail(at, `"${name}" contains itself, which regressly reads in an answer's schema but not in a tool`);
      if (fields) this.fail(at, `"${name}" contains a class that extends it`);
      this.looped.add(name);
      return { schema: { $ref: `#/$defs/${name}` } };
    }
    this.seen.add(name);
    this.inClass++;
    const properties: Schema = {};
    let required: string[] = [];
    let extraForbid = false;
    for (const base of found.bases) {
      if (base.k === "name" && short(base) !== "BaseModel" && !base.name.includes(".") && this.recordKind(base.name) === kind) {
        const parent = this.model(base.name, base.at, true)!;
        Object.assign(properties, parent.schema.properties);
        required.push(...((parent.schema.required as string[] | undefined) ?? []));
        if (parent.schema.additionalProperties === false) extraForbid = true;
      } else if (kind === "dataclass" && !["object", "ABC", "Generic", "Protocol"].includes(short(base.k === "sub" ? base.base : base) ?? "")) {
        // a plain class in between adds no fields of its own, but may pass on those of a dataclass above it
        this.fail(base.at, "a parent class that isn't a dataclass");
      }
    }
    const decorator = kind === "dataclass" ? this.dataclassDecorator(found.index) : undefined;
    if (decorator?.k === "call" && decorator.kwargs.config) this.fail(decorator.kwargs.config.at, "@dataclass(config=...)");
    const total = found.kwargs.total;
    // in TypedDict(total=False) a key is there only sometimes, unless it is marked Required[...]
    const partial = total?.k === "const" && total.value === false;
    const block = this.block(found.header);
    let doc: string | undefined;
    if (block) {
      const it = this.statements(block);
      let first = true;
      for (let step = it.next(); !step.done;) {
        const i = step.value;
        let end: number | undefined;
        if (first && /^[rRuU]?['"]/.test(this.source.slice(i, i + 2))) {
          doc = this.docstring(i);
        } else {
          const field = /^([A-Za-z_]\w*)[ \t]*:(?!=)/.exec(this.source.slice(i, i + 200));
          const config = /^model_config[ \t]*=/.exec(this.source.slice(i, i + 50));
          if (kind !== "model" && /^__pydantic_config__\b/.test(this.source.slice(i, i + 50))) this.fail(i, "__pydantic_config__");
          // pydantic leaves private names out of a model, but not out of the other two
          if (field && (kind !== "model" || !field[1].startsWith("_"))) {
            const r = this.reader(i + field[0].length);
            let annotation = r.expr();
            // a ClassVar is no field, so its value may be anything: frozenset({"a", "b"}), a compiled pattern
            const shared = short(annotation.k === "sub" ? annotation.base : annotation) === "ClassVar";
            let value: Expr | undefined;
            if (!shared && r.peek() === "=") {
              r.i++;
              value = r.expr();
            }
            if (!shared) end = r.i;
            // _: KW_ONLY in a dataclass is a mark, not a field
            if (!shared && !(kind === "dataclass" && short(annotation) === "KW_ONLY")) {
              let there = !partial;
              if (kind === "typeddict") [annotation, there] = presence(annotation, there);
              const f = this.field(annotation, value);
              if (kind === "typeddict") f.required = there;
              const key = f.alias ?? field[1];
              properties[key] = f.schema;
              // a field written again in a child class can gain a default, or lose it
              if (!f.required) required = required.filter((k) => k !== key);
              else if (!required.includes(key)) required.push(key);
            }
          } else if (config && kind === "model") {
            const r = this.reader(i + config[0].length);
            const e = r.expr();
            end = r.i;
            // model_config = ConfigDict(extra="forbid") or {"extra": "forbid"}
            const extra = e.k === "call" ? e.kwargs.extra : e.k === "dict" ? e.entries.find(([k]) => k.k === "str" && k.value === "extra")?.[1] : undefined;
            if (extra?.k === "str" && extra.value === "forbid") extraForbid = true;
          }
        }
        first = false;
        step = it.next(end);
      }
    }
    this.seen.delete(name);
    this.inClass--;
    const schema: Schema = {
      type: "object",
      properties,
      ...(required.length ? { required } : {}),
      ...(extraForbid ? { additionalProperties: false } : {}),
    };
    if (this.looped.has(name)) {
      const other = this.defs.get(name);
      if (other && other.from !== this) this.fail(at, `two classes called "${name}" that contain themselves`);
      this.defs.set(name, { schema: { ...(doc ? { description: doc } : {}), ...schema }, from: this });
      if (!fields) return { schema: { $ref: `#/$defs/${name}` } };
    }
    return { schema, ...(doc ? { doc } : {}) };
  }

  /** The docstring of a class in this file, if its body starts with one. */
  private classDoc(name: string): string | undefined {
    if (!this.bases(name)) {
      const other = this.imported(name);
      return other?.types.classDoc(other.name);
    }
    const block = this.block(this.bases(name)!.header);
    if (!block) return undefined;
    const first = this.statements(block).next();
    return !first.done && /^[rRuU]?['"]/.test(this.source.slice(first.value, first.value + 2)) ? this.docstring(first.value) : undefined;
  }

  private enumValues(name: string, at: number): unknown[] {
    if (!this.bases(name)) {
      const other = this.imported(name)!;
      return other.types.enumValues(other.name, other.at);
    }
    const found = this.bases(name)!;
    const block = this.block(found.header);
    const values: unknown[] = [];
    if (block) {
      const it = this.statements(block);
      for (let step = it.next(); !step.done;) {
        const i = step.value;
        const m = /^([A-Za-z_]\w*)[ \t]*=(?!=)/.exec(this.source.slice(i, i + 100));
        let end: number | undefined;
        if (m) {
          const r = this.reader(i + m[0].length);
          const e = r.expr();
          end = r.i;
          values.push(this.plain(e, `a value of ${name}`));
        }
        step = it.next(end);
      }
    }
    if (!values.length) this.fail(at, `"${name}" is an Enum without plain values`);
    return values;
  }

  /** A value written out in full: text, numbers, True/False/None, lists, or a member of an Enum in this file. */
  plain(e: Expr, what: string): unknown {
    if (e.k === "str" || e.k === "num") return e.value;
    if (e.k === "const" && e.value !== "...") return e.value;
    if (e.k === "list") return e.items.map((x) => this.plain(x, what));
    if (e.k === "dict") {
      return Object.fromEntries(
        e.entries.map(([k, v]) => {
          const key = this.plain(k, what);
          if (typeof key !== "string") this.fail(k.at, `${what} with a key that isn't text`);
          return [key, this.plain(v, what)];
        }),
      );
    }
    if (e.k === "name") {
      const [cls, member] = e.name.split(".");
      if (member && this.isEnum(cls) && !this.bases(cls)) {
        // a value of an Enum imported from another file: Level.LOW
        const other = this.imported(cls)!;
        return other.types.plain({ k: "name", name: `${other.name}.${member}`, at: other.at }, what);
      }
      if (member && this.isEnum(cls)) {
        const found = this.bases(cls)!;
        const block = this.block(found.header);
        const m = block && new RegExp(`^${block.indent}${member}[ \\t]*=(?!=)`, "m").exec(this.source.slice(block.start, block.end));
        if (m) return this.plain(this.reader(block.start + m.index + m[0].length).expr(), what);
      }
      // a top-level constant of this file: @tool(description=SEARCH_DESCRIPTION)
      if (!member) {
        const found = this.constant?.(e.name);
        if (found) return found.value;
      }
    }
    return this.fail(e.at, `${what} that is code`);
  }

  /** A field or parameter: its type, and what `= value` (a default, or Field(...)) adds. */
  field(annotation: Expr | undefined, value: Expr | undefined): Field {
    let schema = annotation ? this.schema(annotation) : {};
    let required = true;
    let alias: string | undefined;
    const apply = (call: Expr & { k: "call" }) => {
      const r = this.fieldCall(call, schema);
      schema = r.schema;
      if (r.hasDefault) required = false;
      alias = r.alias ?? alias;
    };
    // Annotated[str, Field(description=...)]
    if (annotation?.k === "sub" && short(annotation.base) === "Annotated") {
      for (const meta of annotation.args.slice(1)) if (meta.k === "call" && short(meta.fn) === "Field") apply(meta);
    }
    if (value?.k === "call" && short(value.fn) === "Field") apply(value);
    else if (value?.k === "call" && short(value.fn) === "field" && this.inClass) {
      // dataclasses.field(default=..., default_factory=...); the rest is about the Python class, not the JSON
      for (const [key, v] of Object.entries(value.kwargs)) {
        if (key === "default") schema = { ...schema, default: this.plain(v, "a default") };
        else if (key === "metadata") this.fail(v.at, "field(metadata=...)");
        else if (!["default_factory", "init", "repr", "hash", "compare", "kw_only"].includes(key)) this.fail(v.at, `field(${key}=...), which regressly doesn't know`);
        if (key.startsWith("default")) required = false;
      }
    }
    else if (value) {
      schema = { ...schema, default: this.plain(value, "a default") };
      required = false;
    }
    return { schema, required, ...(alias ? { alias } : {}) };
  }

  private fieldCall(call: Expr & { k: "call" }, schema: Schema): { schema: Schema; hasDefault: boolean; alias?: string } {
    const out: Schema = { ...schema };
    let hasDefault = false;
    const def = call.args[0] ?? call.kwargs.default;
    if (def && !(def.k === "const" && def.value === "...")) {
      out.default = this.plain(def, "a default");
      hasDefault = true;
    }
    if (call.kwargs.default_factory) hasDefault = true;
    let alias: string | undefined;
    // limits go with the part that isn't null, and with the number of a Decimal; pydantic leaves them as they are
    // written, "ge": 0, beside a choice of several other types (its lengths get their usual names, its pattern is left out)
    let target = out;
    let several = false;
    if (Array.isArray(out.anyOf)) {
      const parts = (out.anyOf as Schema[]).map((p) => ({ ...p }));
      const real = parts.filter((p) => p.type !== "null");
      const decimal = JSON.stringify(real) === JSON.stringify(READY_MADE.Decimal.anyOf);
      if (real.length === 1 || decimal) {
        out.anyOf = parts;
        target = real[0];
      } else several = true;
    }
    // the model says which of several types an item is: pydantic writes oneOf and the field's name. Its mapping to $defs is left
    // out, as the types are written in place here
    const tag = call.kwargs.discriminator && this.plain(call.kwargs.discriminator, "Field(discriminator=...)");
    if (typeof tag === "string" && Array.isArray(out.anyOf)) {
      const parts = out.anyOf as Schema[];
      const choice = { discriminator: { propertyName: tag }, oneOf: parts.filter((p) => p.type !== "null") };
      delete out.anyOf;
      if (choice.oneOf.length < parts.length) out.anyOf = [choice, { type: "null" }];
      else Object.assign(out, choice);
    }
    const kind = target.type === "array" ? "Items" : target.type === "object" ? "Properties" : "Length";
    const keys: Record<string, string> = {
      description: "description",
      title: "title",
      ge: "minimum",
      le: "maximum",
      gt: "exclusiveMinimum",
      lt: "exclusiveMaximum",
      min_length: `min${kind}`,
      max_length: `max${kind}`,
      pattern: "pattern",
      examples: "examples",
      multiple_of: "multipleOf",
    };
    for (const [key, v] of Object.entries(call.kwargs)) {
      if (key === "default" || key === "default_factory" || key === "discriminator") continue;
      if (key === "alias" || key === "serialization_alias") {
        const a = this.plain(v, "an alias");
        if (typeof a !== "string") this.fail(v.at, "an alias that isn't text");
        alias = a as string;
      } else if (key === "deprecated") {
        if (v.k === "const" && v.value === false) continue;
        out.deprecated = true;
      } else if (key === "json_schema_extra") {
        // a function there changes the schema in ways only the app knows
        if (v.k !== "dict") this.fail(v.at, "json_schema_extra that isn't written out");
        Object.assign(out, this.plain(v, "json_schema_extra"));
      } else if (several && key === "pattern") continue;
      else if (/^(?:ge|le|gt|lt|multiple_of|min_length|max_length|pattern)$/.test(key)) target[several && !/length/.test(key) ? key : keys[key]] = this.plain(v, `Field(${key}=...)`);
      else if (key in keys) out[keys[key]] = this.plain(v, `Field(${key}=...)`);
      else if (!["validation_alias", "frozen", "repr", "exclude", "exclude_if", "init", "kw_only", "strict", "coerce_numbers_to_str", "validate_default", "max_digits", "decimal_places"].includes(key)) {
        this.fail(v.at, `Field(${key}=...), which regressly doesn't know`);
      }
    }
    return { schema: out, hasDefault, ...(alias ? { alias } : {}) };
  }

  /** The JSON Schema a type hint stands for. */
  schema(e: Expr): Schema {
    if (e.k === "const" && e.value === null) return { type: "null" };
    if (e.k === "str") return this.schema(this.reader(e.at + 1).expr()); // "Model" as a forward reference
    if (e.k === "or") return union(e.items.map((x) => this.schema(x)));
    if (e.k === "name") {
      const name = short(e)!;
      const simple: Record<string, Schema> = {
        str: { type: "string" },
        int: { type: "integer" },
        float: { type: "number" },
        bool: { type: "boolean" },
        dict: { type: "object", additionalProperties: true },
        Dict: { type: "object", additionalProperties: true },
        Mapping: { type: "object", additionalProperties: true },
        list: { type: "array", items: {} },
        List: { type: "array", items: {} },
        Sequence: { type: "array", items: {} },
        set: { type: "array", items: {}, uniqueItems: true },
        Set: { type: "array", items: {}, uniqueItems: true },
        tuple: { type: "array", items: {} },
        Any: {},
        object: {},
        datetime: { type: "string", format: "date-time" },
        date: { type: "string", format: "date" },
        time: { type: "string", format: "time" },
        UUID: { type: "string", format: "uuid" },
        EmailStr: { type: "string", format: "email" },
        HttpUrl: {
          type: "string",
          format: "uri",
          minLength: 1,
          maxLength: 2083,
        },
        AnyUrl: { type: "string", format: "uri", minLength: 1 },
      };
      if (name in simple) return { ...simple[name] };
      // like pydantic, a model or Enum used as a type carries its docstring as the description
      if (!e.name.includes(".") && this.recordKind(e.name)) {
        const model = this.model(e.name, e.at)!;
        return model.doc ? { ...model.schema, description: model.doc } : model.schema;
      }
      if (!e.name.includes(".") && this.isEnum(e.name)) {
        const values = this.enumValues(e.name, e.at);
        const type = values.every((v) => typeof v === "string") ? "string" : values.every((v) => Number.isInteger(v)) ? "integer" : undefined;
        const doc = this.classDoc(e.name);
        return { ...(doc ? { description: doc } : {}), ...(type ? { type } : {}), enum: values };
      }
      if (!e.name.includes(".")) {
        const alias = this.alias(e.name);
        if (alias) return alias;
      }
      // after the app's own classes: a model of the app may be called Path
      if (name in READY_MADE && /^(?:pydantic|decimal|pathlib|datetime|ipaddress|collections|typing)?$/.test(importOf(this.source, name)?.module.split(".")[0] ?? "")) return structuredClone(READY_MADE[name]);
      const from = this.files ? importOf(this.source, name) : undefined;
      if (from && this.imported(name)) this.fail(e.at, `"${name}" (from ${from.module}) isn't a Pydantic model, dataclass, TypedDict or Enum regressly can read`);
      if (from) this.fail(e.at, `"${name}" is imported from ${from.module}, which regressly didn't find in this project`);
      if (new RegExp(`^\\s*(?:from\\s+\\S+\\s+)?import\\b.*\\b${name}\\b`, "m").test(this.source)) this.fail(e.at, `"${name}" is imported from another file`);
      return this.fail(e.at, `"${e.name}" is a type regressly can't read`);
    }
    if (e.k === "sub") {
      const name = short(e.base);
      const args = e.args.length === 1 && e.args[0].k === "list" && name !== "Literal" ? e.args[0].items : e.args;
      switch (name) {
        case "Optional":
          return union([this.schema(args[0]), { type: "null" }]);
        case "Union":
          return union(args.map((x) => this.schema(x)));
        case "list":
        case "List":
        case "Sequence":
        case "Iterable":
        case "deque":
        case "Deque":
          return { type: "array", items: this.schema(args[0]) };
        case "set":
        case "Set":
        case "frozenset":
        case "FrozenSet":
        case "AbstractSet":
          return {
            type: "array",
            items: this.schema(args[0]),
            uniqueItems: true,
          };
        case "tuple":
        case "Tuple":
          if (args.length === 2 && args[1].k === "const" && args[1].value === "...") return { type: "array", items: this.schema(args[0]) };
          return {
            type: "array",
            prefixItems: args.map((x) => this.schema(x)),
            minItems: args.length,
            maxItems: args.length,
          };
        case "dict":
        case "Dict":
        case "Mapping":
        case "MutableMapping":
        case "defaultdict":
        case "DefaultDict":
        case "OrderedDict": {
          // dict[Literal["a", "b"], int] says which keys there can be
          const keys = args[0]?.k === "sub" && short(args[0].base) === "Literal" ? this.schema(args[0]) : undefined;
          return { type: "object", ...(keys ? { propertyNames: "const" in keys ? { const: keys.const } : { enum: keys.enum } } : {}), additionalProperties: args[1]?.k === "name" && short(args[1]) === "Any" ? true : this.schema(args[1]) };
        }
        case "Literal": {
          const values = e.args.map((x) => this.plain(x, "a Literal value"));
          const type = values.every((v) => typeof v === "string")
            ? "string"
            : values.every((v) => typeof v === "boolean")
              ? "boolean"
              : values.every((v) => Number.isInteger(v))
                ? "integer"
                : undefined;
          return values.length === 1 ? { const: values[0], ...(type ? { type } : {}) } : { enum: values, ...(type ? { type } : {}) };
        }
        case "Annotated": {
          let schema = this.schema(args[0]);
          for (const meta of args.slice(1)) {
            // the tool decorators read Annotated[str, "The city"] as a description; pydantic itself, in a class, does not
            if (meta.k === "str") schema = this.inClass ? schema : { ...schema, description: meta.value };
            else if (meta.k === "call" && short(meta.fn) === "Field") schema = this.fieldCall(meta, schema).schema;
            else if (meta.k === "call" && limitsOf(meta)) schema = this.fieldCall({ ...meta, args: [], kwargs: limitsOf(meta)! }, schema).schema;
            else if (meta.k === "call" && short(meta.fn) === "WithJsonSchema" && meta.args[0]?.k === "dict") schema = this.plain(meta.args[0], "WithJsonSchema(...)") as Schema;
            // these change or check the answer in the app: the model is told nothing of them
            else if (meta.k === "call" && /^(?:(?:Before|After|Wrap)Validator|(?:Plain|Wrap)Serializer)$/.test(short(meta.fn) ?? "")) continue;
            else if (!(meta.k === "name" || meta.k === "call") || !INJECTED.has(short(meta.k === "call" ? meta.fn : meta) ?? ""))
              this.fail(meta.at, "Annotated[...] details regressly doesn't know");
          }
          // a default from Field() belongs to the field, not the type
          delete schema.default;
          return schema;
        }
      }
      return this.fail(e.at, `"${name}[...]" is a type regressly can't read`);
    }
    // conint(ge=1), constr(max_length=5), conlist(str, min_length=1): pydantic's older way to write a type with limits
    if (e.k === "call" && CONSTRAINED[short(e.fn) ?? ""] && !(e.args.length > (short(e.fn) === "conlist" ? 1 : 0))) {
      const { item_type, ...kwargs } = e.kwargs;
      const of = e.args[0] ?? item_type;
      return this.fieldCall({ ...e, args: [], kwargs: withoutChecks(kwargs) }, { ...CONSTRAINED[short(e.fn)!], ...(of ? { items: this.schema(of) } : {}) }).schema;
    }
    return this.fail(e.at, "a type regressly can't read");
  }

  /** A type alias in this file: `Sku = Literal["lamp", "dock"]`, `Sku: TypeAlias = ...` or `type Sku = ...`. */
  private alias(name: string): Schema | undefined {
    const m = new RegExp(`^(?:type[ \\t]+)?${name}[ \\t]*(?::[ \\t]*(?:typing\\.)?TypeAlias[ \\t]*)?=(?!=)[ \\t]*`, "m").exec(this.source);
    if (!m) return undefined;
    const key = `alias ${name}`;
    if (this.seen.has(key)) return undefined;
    this.seen.add(key);
    try {
      return this.schema(this.reader(m.index + m[0].length).expr());
    } finally {
      this.seen.delete(key);
    }
  }

  /** Is this parameter filled in by the framework (config, state, run context) rather than by the model? */
  private injected(annotation: Expr | undefined): boolean {
    if (!annotation) return false;
    if (annotation.k === "name") return INJECTED.has(short(annotation)!);
    if (annotation.k === "sub") {
      if (INJECTED.has(short(annotation.base) ?? "")) return true;
      if (short(annotation.base) === "Annotated") return annotation.args.slice(1).some((m) => INJECTED.has(short(m.k === "call" ? m.fn : m) ?? ""));
      if (short(annotation.base) === "Optional") return this.injected(annotation.args[0]);
    }
    if (annotation.k === "or") return annotation.items.some((x) => this.injected(x));
    return false;
  }

  /** A parameter an MCP server fills in itself, which the model never sees: `ctx: Context`, or one with Resolve() or Depends(). */
  private givenByServer(annotation: Expr | undefined, value: Expr | undefined): boolean {
    const own = (e: Expr | undefined): boolean => {
      if (!e) return false;
      if (e.k === "call") return ["Resolve", "Depends", "CurrentContext"].includes(short(e.fn) ?? "");
      if (e.k === "or") return e.items.some(own);
      if (e.k === "sub") return short(e.base) === "Context" || (["Annotated", "Optional"].includes(short(e.base) ?? "") && e.args.some(own));
      return short(e) === "Context";
    };
    return own(annotation) || (value?.k === "call" && own(value));
  }

  /** A def's parameters, from the ( at `header` (self and cls left out), and where the ) ends. */
  private signature(header: number): { params: { name: string; annotation?: Expr; value?: Expr; star?: "*" | "**"; at: number }[]; end: number } {
    const r = this.reader(header);
    r.i++;
    r.depth++;
    const params: { name: string; annotation?: Expr; value?: Expr; star?: "*" | "**"; at: number }[] = [];
    for (;;) {
      if (r.peek() === ")") break;
      const at = r.i;
      const star = /^\*{1,2}|^\//.exec(this.source.slice(r.i, r.i + 2));
      if (star) r.i += star[0].length;
      const p = /^[A-Za-z_]\w*/.exec(this.source.slice(r.i, r.i + 100))?.[0];
      let annotation: Expr | undefined;
      let value: Expr | undefined;
      if (p) {
        r.i += p.length;
        if (r.peek() === ":") {
          r.i++;
          annotation = r.expr();
        }
        if (r.peek() === "=") {
          r.i++;
          value = r.expr();
        }
        if (!["self", "cls"].includes(p)) params.push({ name: p, annotation, value, at, ...(star && star[0] !== "/" ? { star: star[0] as "*" | "**" } : {}) });
      }
      const sep = r.peek();
      if (sep === ",") r.i++;
      else if (sep !== ")") this.fail(r.i, "expected , or )");
    }
    return { params, end: r.i + 1 };
  }

  /** Is `name` a class of this file that extends LangChain's BaseTool or StructuredTool, directly or through another class here? */
  isToolClass(name: string, depth = 0): boolean {
    if (depth > 10) return false;
    return !!this.bases(name)?.bases.some((b) => TOOL_BASES.has(short(b) ?? "") || (b.k === "name" && !b.name.includes(".") && this.isToolClass(b.name, depth + 1)));
  }

  /**
   * A LangChain tool written as a class, as convert_to_openai_tool() sends it:
   *
   *   class SearchTool(BaseTool):
   *       name: str = "search"
   *       description: str = "Search the docs"
   *       args_schema: Type[BaseModel] = SearchInput   # left out: _run's parameters are the input
   *
   *       def _run(self, query: str, run_manager: Optional[CallbackManagerForToolRun] = None) -> str: ...
   *
   * Fields come from parent tool classes in this file first. `given` holds the settings an instance is made with,
   * SearchTool(name="docs"). The class's and _run's docstrings are not sent (LangChain doesn't send them).
   */
  toolClass(name: string, at: number, given: Record<string, Expr> = {}): Schema {
    const fields: Record<string, Expr | undefined> = {};
    let run: number | undefined;
    const chain: string[] = [];
    for (let cls: string | undefined = name; cls && chain.length < 10; ) {
      chain.unshift(cls);
      const parent: Expr | undefined = this.bases(cls)!.bases.find((b) => b.k === "name" && !b.name.includes(".") && this.isToolClass(b.name));
      cls = parent?.k === "name" ? parent.name : undefined;
    }
    for (const cls of chain) {
      const block = this.block(this.bases(cls)!.header);
      if (!block) continue;
      const it = this.statements(block);
      for (let step = it.next(); !step.done;) {
        const i = step.value;
        const head = this.source.slice(i, i + 200);
        let end: number | undefined;
        const field = /^(name|description|args_schema)[ \t]*(:(?!=)|=(?!=))/.exec(head);
        const def = /^(?:async[ \t]+)?def[ \t]+(_run)[ \t]*(?=\()/.exec(head);
        if (field) {
          // pydantic refuses `name = "x"` with no type on a field BaseTool already has
          if (field[2] === "=") this.fail(i, `${field[1]} = with no type (pydantic refuses it; LangChain tools write ${field[1]}: str = ...)`);
          const r = this.reader(i + field[0].length);
          r.expr();
          fields[field[1]] = undefined;
          if (r.peek() === "=") {
            r.i++;
            fields[field[1]] = r.expr();
          }
          end = r.i;
        } else if (def) {
          run = i + def[0].length;
        }
        step = it.next(end);
      }
    }
    Object.assign(fields, given);
    const text = (key: string) => {
      const v = fields[key];
      if (!v) return this.fail(at, `a LangChain tool class with no ${key} (LangChain refuses it)`);
      const s = this.plain(v, `a ${key}`);
      if (typeof s !== "string") this.fail(v.at, `a ${key} that isn't text`);
      return s as string;
    };
    const toolName = text("name");
    const description = text("description");
    const schema = fields.args_schema;
    let input: Schema;
    if (schema && !(schema.k === "const" && schema.value === null)) {
      if (schema.k === "name" && this.isModel(schema.name)) input = this.model(schema.name, schema.at)!.schema;
      else if (schema.k === "dict") input = this.plain(schema, "args_schema") as Schema;
      else return this.fail(schema.at, "an args_schema that isn't a Pydantic model (in this file or one it imports) or a JSON Schema written out");
    } else {
      if (run === undefined) return this.fail(at, "a LangChain tool class with no _run method and no args_schema");
      // with no args_schema, LangChain builds the input from _run's parameters
      const properties: Schema = {};
      const required: string[] = [];
      for (const p of this.signature(run).params) {
        if (p.name === "run_manager" || p.name === "callbacks") continue;
        if (p.star) {
          properties[p.name] = this.starParam(p, "_run");
          continue;
        }
        const config = (e?: Expr): boolean =>
          !!e && (short(e) === "RunnableConfig" || (e.k === "sub" && short(e.base) === "Optional" && config(e.args[0])) || (e.k === "or" && e.items.some(config)));
        if (config(p.annotation)) this.fail(p.at, "a RunnableConfig parameter in _run with no args_schema (LangChain sends the whole RunnableConfig to the model as a field); give the tool an args_schema");
        if (this.injected(p.annotation)) continue;
        const f = this.field(p.annotation, p.value);
        properties[f.alias ?? p.name] = f.schema;
        if (f.required) required.push(f.alias ?? p.name);
      }
      input = { type: "object", properties, ...(required.length ? { required } : {}) };
    }
    return { name: toolName, description, input_schema: input };
  }

  /**
   * The OpenAI Agents SDK sends *args as a list field (of the annotated type) and **kwargs as an object field whose
   * values have the annotated type; in strict mode (its default) it refuses **kwargs when the tool is made.
   */
  private agentsStarParam(p: { name: string; annotation?: Expr; star?: "*" | "**"; at: number }, where: string, strict: boolean): Schema {
    if (p.star === "**" && strict) this.fail(p.at, `**${p.name} in ${where}, which the OpenAI Agents SDK refuses in strict mode (the app would fail when it makes the tool); give it strict_mode=False or name the parameters`);
    const typed = p.annotation && short(p.annotation) !== "Any" ? this.field(p.annotation, undefined).schema : undefined;
    return p.star === "*" ? { type: "array", items: typed ?? {} } : { type: "object", additionalProperties: typed ?? true };
  }

  /** LangChain sends *args and **kwargs as an optional list and object. */
  private starParam(p: { name: string; annotation?: Expr; star?: "*" | "**"; at: number }, where: string): Schema {
    if (p.annotation && short(p.annotation) !== "Any") this.fail(p.at, `a typed ${p.star}${p.name} in ${where}`);
    return p.star === "*" ? { type: "array", items: {}, default: null } : { type: "object", additionalProperties: true, default: null };
  }

  /** A function marked @tool / @function_tool: its parameters become the input schema. */
  functionTool(name: string, header: number, dec: Expr): Schema {
    const settings = dec.k === "call" ? dec : undefined;
    // the OpenAI Agents SDK: @function_tool, or @tool imported from agents (agents.decorators)
    const agents = short(settings ? settings.fn : dec) === "function_tool" || fromAgents(this.source);
    // a tool of an MCP server, @mcp.tool(): its description is the docstring, as in LangChain, but the parameters differ
    const mcp = fromMcp(this.source) && this.source[(settings ? settings.fn : dec).at + /^\w*/.exec(this.source.slice((settings ? settings.fn : dec).at))![0].length] === ".";
    const text = (key: string) => {
      const v = settings?.kwargs[key];
      if (!v) return undefined;
      const s = this.plain(v, `${key}=`);
      if (typeof s !== "string") this.fail(v.at, `${key}= that isn't text`);
      return s as string;
    };
    const flag = (key: string, fallback: boolean) => {
      const v = settings?.kwargs[key];
      return v ? this.plain(v, `${key}=`) === true : fallback;
    };
    const first = settings?.args[0];
    const toolName = (first?.k === "str" ? first.value : undefined) ?? text("name_override") ?? text("name") ?? name;

    const sig = this.signature(header);
    const strict = agents && flag("strict_mode", true);
    const params = sig.params;
    const body = this.block(sig.end);
    const doc =
      body && /^[rRuU]?['"]/.test(this.source.slice(body.start + body.indent.length, body.start + body.indent.length + 2))
        ? this.docstring(body.start + body.indent.length)
        : undefined;
    // LangChain uses the whole docstring unless parse_docstring=True; the Agents SDK always reads Args:
    const parse = agents || flag("parse_docstring", false);
    const parsed = doc ? parseDocstring(doc) : undefined;
    const description = text("description_override") ?? text("description") ?? (parse ? parsed?.summary : doc);

    let input: Schema;
    const argsSchema = settings?.kwargs.args_schema;
    if (argsSchema) {
      if (argsSchema.k !== "name" || !this.isModel(argsSchema.name)) this.fail(argsSchema.at, "an args_schema that isn't a Pydantic model (in this file or one it imports)");
      input = this.model((argsSchema as { name: string }).name, argsSchema.at)!.schema;
    } else {
      const properties: Schema = {};
      const required: string[] = [];
      params.forEach((p, n) => {
        if (p.star && agents) {
          properties[p.name] = this.agentsStarParam(p, name, strict);
          return;
        }
        if (p.star) {
          properties[p.name] = this.starParam(p, name);
          return;
        }
        if (this.injected(p.annotation)) return;
        if (mcp && this.givenByServer(p.annotation, p.value)) return;
        if (mcp && !p.annotation) {
          properties[p.name] = { type: "string", ...(p.value ? { default: this.plain(p.value, `the default of ${p.name}`) } : {}) };
          if (!p.value) required.push(p.name);
          return;
        }
        // the Agents SDK passes a run context first when the function takes one
        if (agents && n === 0 && p.annotation && /Context/.test(short(p.annotation.k === "sub" ? p.annotation.base : p.annotation) ?? "")) return;
        const f = this.field(p.annotation, p.value);
        const described = parse && parsed?.args[p.name] && !f.schema.description ? { ...f.schema, description: parsed.args[p.name] } : f.schema;
        properties[f.alias ?? p.name] = described;
        if (f.required) required.push(f.alias ?? p.name);
      });
      input = {
        type: "object",
        properties,
        ...(required.length ? { required } : {}),
        // the Agents SDK closes the input when the function takes **kwargs (they go in their own field)
        ...(agents && params.some((p) => p.star === "**") ? { additionalProperties: false } : {}),
      };
    }
    // the Agents SDK makes strict schemas by default: every property required, nothing else allowed
    if (strict) input = strictSchema(input);
    return {
      name: toolName,
      ...(description ? { description } : {}),
      input_schema: input,
    };
  }
}

/** Does the file import `tool` from the OpenAI Agents SDK (`from agents import tool`, `from agents.decorators import tool`)? */
function fromAgents(source: string): boolean {
  for (const m of source.matchAll(/^from[ \t]+agents(?:\.\w+)*[ \t]+import[ \t]+(?:\(([^)]*)\)|([^\n]*))/gm)) {
    if (/(?:^|[\s,])tool(?:\s*(?:,|$))/m.test(m[1] ?? m[2])) return true;
  }
  return false;
}

/** Does the file make an MCP server's tools (the official SDK's FastMCP / MCPServer, or the fastmcp package)? */
function fromMcp(source: string): boolean {
  return /^(?:from|import)[ \t]+(?:mcp|fastmcp)\b/m.test(source);
}

/** anyOf, with a nested anyOf flattened, as pydantic writes Optional[...] and unions. */
function union(schemas: Schema[]): Schema {
  const flat = schemas.flatMap((s) => (Array.isArray(s.anyOf) && Object.keys(s).length === 1 ? (s.anyOf as Schema[]) : [s]));
  // Union[None, int] and None | int: pydantic writes null last
  const types = [...flat.filter((s) => s.type !== "null"), ...flat.filter((s) => s.type === "null").slice(0, 1)];
  return types.length === 1 ? types[0] : { anyOf: types };
}

/**
 * OpenAI's strict mode, as openai-python's to_strict_json_schema() makes it for pydantic_function_tool() (the Agents
 * SDK uses the same rules): every object, nested ones too, allows no other keys and requires all its properties, and
 * `default: None` is dropped (the field stays nullable).
 */
export function strictSchema(schema: Schema, root = schema, inlined: string[] = []): Schema {
  const isMap = (v: unknown): v is Schema => !!v && typeof v === "object" && !Array.isArray(v);
  // OpenAI refuses a "$ref" with anything next to it, so there what it points to is written in place
  if (typeof schema.$ref === "string" && Object.keys(schema).length > 1 && !inlined.includes(schema.$ref)) {
    const { $ref, ...rest } = schema;
    const target = isMap(root.$defs) ? root.$defs[($ref as string).replace("#/$defs/", "")] : undefined;
    if (isMap(target)) return strictSchema({ ...target, ...rest }, root, [...inlined, $ref as string]);
  }
  const strict = (v: unknown) => (isMap(v) ? strictSchema(v, root, inlined) : v);
  const out: Schema = { ...schema };
  if (isMap(out.$defs)) out.$defs = Object.fromEntries(Object.entries(out.$defs).map(([k, v]) => [k, isMap(v) ? strictSchema(v, root) : v]));
  if (out.type === "object" && !("additionalProperties" in out)) out.additionalProperties = false;
  if (isMap(out.properties)) {
    out.required = Object.keys(out.properties);
    out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, strict(v)]));
  }
  if (isMap(out.items)) out.items = strict(out.items);
  for (const key of ["anyOf", "allOf"]) if (Array.isArray(out[key])) out[key] = (out[key] as unknown[]).map(strict);
  // OpenAI's strict mode has no oneOf: the Agents SDK writes anyOf instead
  if (Array.isArray(out.oneOf)) {
    out.anyOf = [...((out.anyOf as unknown[]) ?? []), ...(out.oneOf as unknown[]).map(strict)];
    delete out.oneOf;
  }
  if (out.default === null) delete out.default;
  return out;
}

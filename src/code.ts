import { extname } from "node:path";
import { fromFormat } from "./format.js";
import { inlinePlaces } from "./inline.js";

/**
 * Read prompts that live in an app's code, so a test uses the real prompt instead of a copy that drifts:
 *
 *   prompt: { file: ../app/prompts.py, name: generate_summary_prompt }
 *
 * Python and JavaScript/TypeScript are supported. `name` is a function that returns the prompt, or a variable,
 * constant or field it is assigned to. The prompt's own placeholders become regressly vars: `{query}` in Python
 * (f-strings and .format/LangChain templates), `${query}` in JS/TS template literals.
 */

export type Language = "python" | "js";

export class CodeError extends Error {
  /** The string the code starts from, when a method is called on it: "\\n" in "\\n".join(parts). */
  text?: string;
  /** The variable of the function that holds the text, for `return prompt`, and where it is set. */
  local?: { name: string; index: number; more: number[] };
}

const LANGUAGES: Record<string, Language> = {
  ".py": "python",
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".jsx": "js",
  ".ts": "js",
  ".mts": "js",
  ".cts": "js",
  ".tsx": "js",
};

export function languageOf(path: string): Language | undefined {
  return LANGUAGES[extname(path).toLowerCase()];
}

interface Literal {
  kind: "string";
  start: number;
  end: number;
  /** The text with escapes resolved, and placeholders already turned into {{name}}. */
  template: string;
  /** Placeholder names, in order of first use. */
  vars: string[];
  /** Placeholders that are code, not plain names: the var each became, and the placeholder as written, e.g. {date.today()}. */
  filled: Record<string, string>;
  /** A Python text with {{ or {% in it, as written: a Jinja template says {{name}} where .format() says {name}. */
  plain?: string;
}

interface Other {
  kind: "word" | "punct";
  start: number;
  end: number;
  text: string;
}

export type Token = Literal | Other;

const IDENT = /^[A-Za-z_$][\w$]*$/;

/**
 * The var a code placeholder becomes, named after its code: {date.today()} -> date_today,
 * ${user.name} -> user_name, {", ".join(tools)} -> join_tools. Strings inside the code are left out.
 */
export function exprVar(code: string, withStrings = false): string {
  // ${tweets\n  .map((t) => ...)} -> tweets: the first line says what it is, and the rest makes a name nobody can type
  const first = code.split("\n")[0];
  const short = /[A-Za-z]/.test(first) ? first : code;
  const name = (withStrings ? short : short.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, " "))
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^[_0-9]+|_+$/g, "")
    .replace(/_+/g, "_")
    .slice(0, 60)
    .replace(/_$/, "");
  return name || "value";
}

/** Python's display settings at the end of a placeholder: !r, :.2f. The same value shown another way is one var. */
const withoutFormat = (inside: string) => inside.replace(/(![rsa])?(:[^\]\)}'"]*)?$/, "").trim();

/** Do two placeholders, as written, hold the same code? */
function sameCode(a: string | undefined, b: string | undefined): boolean {
  const code = (shown: string) => (shown.startsWith("$") ? shown : withoutFormat(shown.slice(1, -1)));
  return a === b || (a !== undefined && b !== undefined && code(a) === code(b));
}

/** A name for a code placeholder that isn't `taken`: {task['title']} is task, or else task_title, or else task_title_2. */
function freeName(code: string, taken: (name: string) => boolean): string {
  const long = exprVar(code, true);
  for (let n = 1; ; n++) {
    const name = n === 1 ? exprVar(code) : n === 2 ? long : `${long}_${n - 1}`;
    if (!taken(name)) return name;
  }
}

type Template = Pick<Literal, "template" | "vars" | "filled">;

/** Give a code placeholder of `t` another name. */
function rename(t: Template, from: string, to: string): void {
  t.template = t.template.split(`{{${from}}}`).join(`{{${to}}}`);
  t.vars[t.vars.indexOf(from)] = to;
  t.filled[to] = t.filled[from];
  delete t.filled[from];
}

/**
 * Before two templates become one: a name that stands for different things in them, {user['name']} in one and {user} in
 * the other, would give both the same value. The one that stands for code gets another name.
 */
function keepApart(a: Template, b: Template): void {
  const taken = (name: string) => a.vars.includes(name) || b.vars.includes(name);
  for (const name of [...b.vars]) {
    if (!a.vars.includes(name) || sameCode(a.filled[name], b.filled[name])) continue;
    const t = name in b.filled ? b : a;
    rename(t, name, freeName(t.filled[name], taken));
  }
}

/** Record a code placeholder as a var and return its {{name}}. `shown` is the placeholder as written in the code. */
function fillWithVar(code: string, shown: string, vars: string[], filled: Record<string, string>): string {
  const name = freeName(code, (n) => vars.includes(n) && !sameCode(filled[n], shown));
  if (!vars.includes(name)) vars.push(name);
  filled[name] ??= shown;
  return `{{${name}}}`;
}

/** The {{name}} for a placeholder that is a plain name. Code that was given that name before it gets another one. */
function plainVar(name: string, so: Template): string {
  if (name in so.filled) rename(so, name, freeName(so.filled[name], (n) => so.vars.includes(n)));
  if (!so.vars.includes(name)) so.vars.push(name);
  return `{{${name}}}`;
}

/** The signs people write by name in Python, "\N{BULLET}". The full list has 150,000. */
const NAMED: Record<string, string> = { BULLET: "•", "EM DASH": "—", "EN DASH": "–", "HORIZONTAL ELLIPSIS": "…", "NO-BREAK SPACE": "\u00a0", "ZERO WIDTH SPACE": "\u200b", "LEFT SINGLE QUOTATION MARK": "‘", "RIGHT SINGLE QUOTATION MARK": "’", "LEFT DOUBLE QUOTATION MARK": "“", "RIGHT DOUBLE QUOTATION MARK": "”", "RIGHTWARDS ARROW": "→", "DEGREE SIGN": "°", "CHECK MARK": "✓", "EURO SIGN": "€" };

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v" };

/** What an escape in a string stands for: \n, \u2019, \x41, and \101 in Python. An unknown one keeps its backslash in Python, and loses it in JS. */
export function unescape(body: string, raw: boolean, language: Language = "python"): string {
  if (raw) return body;
  const python = language === "python";
  const code = python ? /\\(?:(\r?\n)|x([\da-fA-F]{2})|u([\da-fA-F]{4})|U([\da-fA-F]{8})|N\{([^{}]+)\}|([0-7]{1,3})|(.))/g : /\\(?:(\r?\n)|x([\da-fA-F]{2})|u([\da-fA-F]{4})|u\{([\da-fA-F]{1,6})\}|(?!)()|(0)(?!\d)|(.))/g;
  return body.replace(code, (whole, line?: string, x?: string, u?: string, long?: string, named?: string, octal?: string, c?: string) => {
    // a backslash at the end of a line continues the string
    if (line) return "";
    const hex = x ?? u ?? long;
    if (hex !== undefined) return parseInt(hex, 16) > 0x10ffff ? whole : String.fromCodePoint(parseInt(hex, 16));
    if (named !== undefined) return NAMED[named.toUpperCase()] ?? whole;
    if (octal !== undefined) return String.fromCharCode(parseInt(octal, 8));
    if (Object.hasOwn(ESCAPES, c!)) return ESCAPES[c!]!;
    if (!python) return c!;
    return c === "a" ? "\x07" : /[\\'"]/.test(c!) ? c! : whole;
  });
}

/** Turn a Python string body into a regressly template. Format-style strings use {name} and {{ for a literal brace. */
/** Where the placeholder of an f-string that starts at `open` ends: {x:{width}}, {", ".join(f"- {r}" for r in rules)}. */
function pythonExprEnd(text: string, open: number): number | undefined {
  let depth = 0;
  // after the ":" of {x:>{width}} quotes are text, not strings
  let inFormat = false;
  for (let j = open + 1; j < text.length; j++) {
    const c = text[j];
    if (!inFormat && (c === '"' || c === "'")) {
      const quote = text.startsWith(c.repeat(3), j) ? c.repeat(3) : c;
      const end = text.indexOf(quote, j + quote.length);
      if (end < 0) return undefined;
      j = end + quote.length - 1;
    } else if (c === "}" && depth === 0) return j;
    else if (inFormat ? c === "{" : "([{".includes(c)) depth++;
    else if (inFormat ? c === "}" : ")]}".includes(c)) depth--;
    else if (c === ":" && depth === 0 && !/\blambda\b/.test(text.slice(open, j))) inFormat = true;
  }
  return undefined;
}

/**
 * The index after an f-string that starts with `quote` at `i`. Since Python 3.12 the code in it may use the same quotes:
 * f"Order {order["id"]}". Undefined when it has no placeholder that matters for it.
 */
function fStringEnd(source: string, i: number, quote: string): number | undefined {
  for (let j = i + quote.length; j < source.length; j++) {
    const c = source[j];
    if (source.startsWith(quote, j)) return j + quote.length;
    if (c === "\\") j++;
    else if (c === "\n" && quote.length === 1) return undefined;
    else if (c === "{" && source[j + 1] === "{") j++;
    else if (c === "{") {
      const close = pythonExprEnd(source, j);
      // in older code a { may be closed nowhere: then the string ends at its quote, as before
      if (close === undefined || (quote.length === 1 && source.slice(j, close).includes("\n"))) return undefined;
      j = close;
    }
  }
  return undefined;
}

/** The text of a placeholder that only holds a text or a number: ${"```"} in JS, where a template can't have ``` itself. */
function constantIn(inside: string): string | undefined {
  if (/^\d+$/.test(inside)) return inside;
  const quote = inside[0];
  return /^["'`]$/.test(quote ?? "") && inside.length > 1 && inside.indexOf(quote, 1) === inside.length - 1 && !inside.includes("\\") && !(quote === "`" && inside.includes("${")) ? inside.slice(1, -1) : undefined;
}

function pythonTemplate(body: string, raw: boolean, fString: boolean): Pick<Literal, "template" | "vars" | "filled" | "plain"> {
  const vars: string[] = [];
  const filled: Record<string, string> = {};
  let out = "";
  const text = unescape(body, raw);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if ((c === "{" || c === "}") && text[i + 1] === c) {
      out += c;
      i++;
      continue;
    }
    if (c === "{") {
      const close = (fString ? pythonExprEnd(text, i) : undefined) ?? text.indexOf("}", i);
      if (close < 0) {
        out += c;
        continue;
      }
      const inside = text.slice(i + 1, close);
      // {name}, {name:.2f}, {name!r}, {name=}
      const name = inside.split(/[!:=]/)[0].trim();
      if (IDENT.test(name)) {
        const so = { template: out, vars, filled };
        const placeholder = plainVar(name, so);
        out = so.template + placeholder;
        i = close;
        continue;
      }
      if (fString) {
        // {date.today()} and other code: the test sets the value, so the run doesn't depend on today's date
        out += constantIn(inside.trim()) ?? fillWithVar(withoutFormat(inside), `{${inside}}`, vars, filled);
        i = close;
        continue;
      }
      // a plain string with a brace that isn't a placeholder, e.g. an inline JSON example
      out += c;
      continue;
    }
    out += c;
  }
  return { template: out, vars, filled, ...(!fString && /\{\{|\{%/.test(text) ? { plain: text } : {}) };
}

/** Turn a JS template literal body into a regressly template: ${name} is a placeholder. */
function jsTemplate(body: string, backtick: boolean, raw: boolean): Pick<Literal, "template" | "vars" | "filled"> {
  const vars: string[] = [];
  const filled: Record<string, string> = {};
  if (!backtick) return { template: unescape(body, raw, "js"), vars, filled };
  let out = "";
  let last = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\") {
      i++;
      continue;
    }
    if (body[i] === "$" && body[i + 1] === "{") {
      const j = jsExprEnd(body, i + 2);
      const inside = body.slice(i + 2, j - 1).trim();
      out += unescape(body.slice(last, i), raw, "js");
      if (IDENT.test(inside)) {
        const so = { template: out, vars, filled };
        const placeholder = plainVar(inside, so);
        out = so.template + placeholder;
      } else {
        out += constantIn(inside) ?? fillWithVar(inside, "${" + inside + "}", vars, filled);
      }
      last = j;
      i = j - 1;
    }
  }
  out += unescape(body.slice(last), raw, "js");
  return { template: out, vars, filled };
}

/** The index after the } that closes a ${...} whose code starts at `j`. It may hold strings, templates and braces of its own. */
function jsExprEnd(source: string, j: number): number {
  let depth = 1;
  while (j < source.length && depth) {
    const d = source[j];
    // text.replace(/"/g, "'"): the quote in the regular expression opens nothing
    const regex = d === "/" && /[(,=:[!&|?{;]\s*$/.test(source.slice(Math.max(0, j - 20), j)) ? regexEnd(source, j, undefined) : undefined;
    if (regex) j = regex;
    else if (d === "'" || d === '"' || d === "`") j = endOf(source, j, d, "js");
    else {
      if (d === "{") depth++;
      else if (d === "}") depth--;
      j++;
    }
  }
  return j;
}

/** Find where a string literal starting at `i` with `quote` ends (the index after the closing quote). */
function endOf(source: string, i: number, quote: string, language: Language): number {
  let j = i + quote.length;
  while (j < source.length) {
    const c = source[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (language === "js" && quote === "`" && c === "$" && source[j + 1] === "{") {
      j = jsExprEnd(source, j + 2);
      continue;
    }
    if (source.startsWith(quote, j)) return j + quote.length;
    // a one-line string can't cross a line
    if (quote.length === 1 && quote !== "`" && c === "\n") return j;
    j++;
  }
  return j;
}

/**
 * Where the regular expression at `i` ends, or undefined when this / divides or closes a tag. Quotes inside one, as in
 * /^[`'"]/, open no string.
 */
function regexEnd(source: string, i: number, before: Token | undefined): number | undefined {
  // a / after a value divides; after < it is </div>
  if (before && (before.kind === "string" || (before.kind === "word" ? !/^(?:return|typeof|case|in|of|do|else|void|delete|await|yield)$/.test(before.text) : /^[)\]}<]$/.test(before.text) || (before.text.length > 1 && before.text !== "=>")))) return undefined;
  let inClass = false;
  for (let j = i + 1; j < source.length && source[j] !== "\n"; j++) {
    if (source[j] === "\\") j++;
    else if (source[j] === "[") inClass = true;
    else if (source[j] === "]") inClass = false;
    else if (source[j] === "/" && !inClass) return j + 1 + /^[a-z]*/.exec(source.slice(j + 1, j + 10))![0].length;
  }
  return undefined;
}

/** Python's inspect.cleandoc, which DSPy reads a docstring with: no indent, also when the text starts on the line of the quotes. */
function cleandoc(text: string): string {
  const [first, ...rest] = text.replace(/\t/g, "        ").split("\n");
  return [first.trimStart(), ...(rest.length ? dedent(rest.join("\n")).split("\n") : [])].join("\n").replace(/^\n+|\n+$/g, "");
}

/** Is there a new line between two places of the code? One after a backslash goes on with the same line, in Python. */
const newLine = (source: string, from: number, to: number) => source.slice(from, to).replace(/\\\r?\n/g, "").includes("\n");

/** Split code into string literals, words and punctuation, skipping comments. Good enough to find prompts, not a full parser. */
export function tokenize(source: string, language: Language, from = 0, to = source.length): Token[] {
  const tokens: Token[] = [];
  let i = from;
  while (i < to) {
    const c = source[i];
    // a backslash at the end of a line says that the next one belongs to it
    if (/\s/.test(c) || (language === "python" && c === "\\" && /^\r?\n/.test(source.slice(i + 1, i + 3)))) {
      i++;
      continue;
    }
    if ((language === "python" && c === "#") || (language === "js" && source.startsWith("//", i))) {
      const nl = source.indexOf("\n", i);
      i = nl < 0 ? source.length : nl;
      continue;
    }
    if (language === "js" && source.startsWith("/*", i)) {
      const close = source.indexOf("*/", i + 2);
      i = close < 0 ? source.length : close + 2;
      continue;
    }
    if (language === "python") {
      const m = /^([rRbBuUfFtT]{0,2})('''|"""|'|")/.exec(source.slice(i, i + 5));
      if (m && (m[1] === "" || !/[\w]/.test(source[i - 1] ?? ""))) {
        const prefix = m[1].toLowerCase();
        const quote = m[2];
        const start = i;
        const bodyStart = i + m[0].length;
        const end = (/[ft]/.test(prefix) ? fStringEnd(source, i + m[1].length, quote) : undefined) ?? endOf(source, i + m[1].length, quote, language);
        const body = source.slice(bodyStart, end - quote.length);
        tokens.push({ kind: "string", start, end, ...pythonTemplate(body, prefix.includes("r"), /[ft]/.test(prefix)) });
        i = end;
        continue;
      }
    } else if (c === "'" || c === '"' || c === "`") {
      const end = endOf(source, i, c, language);
      tokens.push({ kind: "string", start: i, end, ...jsTemplate(source.slice(i + 1, end - 1), c === "`", c === "`" && /\bString\s*\.\s*raw\s*$/.test(source.slice(Math.max(0, i - 20), i))) });
      i = end;
      continue;
    }
    if (c === "/" && language === "js") {
      const end = regexEnd(source, i, tokens.at(-1));
      if (end) {
        tokens.push({ kind: "punct", start: i, end, text: source.slice(i, end) });
        i = end;
        continue;
      }
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(source.slice(i, i + 200));
    if (word) {
      tokens.push({ kind: "word", start: i, end: i + word[0].length, text: word[0] });
      i += word[0].length;
      continue;
    }
    const punct = source.startsWith("=>", i) ? "=>" : c;
    tokens.push({ kind: "punct", start: i, end: i + punct.length, text: punct });
    i += punct.length;
  }
  return tokens;
}

export interface CodePrompt {
  name: string;
  /** 1-based line where the prompt's text starts. */
  line: number;
  template: string;
  vars: string[];
  /** Vars that stand for code in the prompt, e.g. { date_today: "{date.today()}" }. A test sets their values. */
  filled: Record<string, string>;
  /** Other prompts, of this file or imported from another one, that this one uses by name and that were filled in, e.g. ["BASE_RULES"]. */
  inlined: string[];
  /** Set when the function puts its text in a variable first: that variable's name. */
  local?: string;
  /** Set when the function returns a string in more than one place (if/else): how many. The first is read unless asked otherwise. */
  returns?: number;
}

/** The `name` of an import that brings in all of a file: import * as prompts from "./prompts", from app import prompts. */
export const WHOLE_FILE = "*";

/** The places in the app's other files that a file imports `name` from, best guess first. See importsOf in literal.ts. */
export type Imports = (source: string, name: string) => { source: string; name: string; path: string; imports: Imports }[];

const words = { source: "", places: new Map<string, number[]>() };

/** The places `name` stands in the text as a word of its own. */
export function placesOfWord(source: string, name: string): number[] {
  // a scan asks this for every name in a file, so the words of the last file are kept
  if (words.source !== source) {
    const places = new Map<string, number[]>();
    for (const m of source.matchAll(/[\w$]+/g)) {
      const at = places.get(m[0]);
      if (at) at.push(m.index);
      else places.set(m[0], [m.index]);
    }
    Object.assign(words, { source, places });
  }
  return words.places.get(name) ?? [];
}

/** What stands before the name and after it, where it is defined; true for a function. The first one found wins. */
const DEFINITIONS: Record<Language, [before: string, after: string, isFunction: boolean][]> = {
  python: [
    ["^[ \\t]*(?:async[ \\t]+)?def[ \\t]+", "[ \\t]*\\(", true],
    ["^[ \\t]*(?:self\\.)?", "[ \\t]*(?::[^=\\n]+)?=(?!=)", false],
  ],
  js: [
    ["(?:^|[\\s;])(?:async[ \\t]+)?function\\*?[ \\t]+", "[ \\t]*[(<]", true],
    ["(?:^|[\\s;(])(?:export[ \\t]+)?(?:const|let|var)[ \\t]+", "\\b[^=\\n]*=(?!=)", false],
    ["^[ \\t]*(?:(?:public|private|protected|static|readonly|async|override|get)[ \\t]+)*", "[ \\t]*\\([^)]*\\)[^{\\n]*\\{", true],
    ["^[ \\t]*(?:(?:public|private|protected|static|readonly|override)[ \\t]+)*[\"']?", "[\"']?[ \\t]*[:=](?!=)", false],
  ],
};
const DEFINED = Object.fromEntries(
  Object.entries(DEFINITIONS).map(([language, all]) => [language, all.map(([before, after, isFunction]) => ({ before: new RegExp(`(?<=${before})`, "my"), after: new RegExp(after, "my"), isFunction }))]),
) as Record<Language, { before: RegExp; after: RegExp; isFunction: boolean }[]>;

const blocks = { source: "", ranges: [] as [start: number, end: number][] };

/** Where a Python file's strings of several lines are; kept for the last file, since a scan asks for each name. */
function blockStrings(source: string): [start: number, end: number][] {
  if (blocks.source === source) return blocks.ranges;
  const ranges: [number, number][] = [];
  const next = /#[^\n]*|'''|"""|'|"/g;
  for (let m = next.exec(source); m; m = next.exec(source)) {
    if (m[0][0] === "#") continue;
    const end = endOf(source, m.index, m[0], "python");
    if (m[0].length === 3) ranges.push([m.index, end]);
    next.lastIndex = end;
  }
  Object.assign(blocks, { source, ranges });
  return ranges;
}

/** Is this place inside a text? A line of SQL, `total = excluded.total"""`, looks like an assignment and defines nothing. */
const inText = (source: string, at: number, language: Language) => language === "python" && blockStrings(source).some(([start, end]) => at > start && at < end);

/** Where `name` is defined: as a function (its prompt is what it returns) or as an assignment. */
function anchorOf(source: string, name: string, language: Language, from = 0, end = source.length): { index: number; isFunction: boolean } | undefined {
  const places = placesOfWord(source, name).filter((at) => at >= from && at < end);
  for (const { before, after, isFunction } of DEFINED[language]) {
    for (const at of places) {
      before.lastIndex = at;
      after.lastIndex = at + name.length;
      const m = after.exec(source);
      // a function's tokens start after its name, so its parameters and body can be told apart
      if (m && before.test(source) && !inText(source, at, language)) return { index: isFunction ? at + name.length : at + name.length + m[0].length, isFunction };
    }
  }
  return undefined;
}

/** Join a literal with the ones right after it: adjacent (Python) or with + (JS and Python). */
function joinLiterals(source: string, tokens: Token[], at: number, where: string, language: Language, inParens: boolean): { literal: Literal; next: number } {
  const copy = (l: Literal): Literal => ({ ...l, vars: [...l.vars], filled: { ...l.filled } });
  const literal = copy(tokens[at] as Literal);
  const add = (more: Literal) => {
    keepApart(literal, more);
    if (literal.plain !== undefined || more.plain !== undefined) literal.plain = (literal.plain ?? literal.template) + (more.plain ?? more.template);
    literal.template += more.template;
    for (const v of more.vars) if (!literal.vars.includes(v)) literal.vars.push(v);
    literal.filled = { ...more.filled, ...literal.filled };
  };
  let i = at + 1;
  for (;;) {
    const t = tokens[i];
    let next: Token | undefined;
    // Python joins strings written next to each other, across lines only inside parentheses
    if (t?.kind === "string") {
      if (language !== "python" || (!inParens && newLine(source, tokens[i - 1].end, t.start))) break;
      next = t;
    }
    else if (t?.kind === "punct" && t.text === "+") {
      next = tokens[i + 1];
      if (next?.kind === "word") {
        // "Rules: " + rules: a value the test sets, like {rules} inside the string would be
        const end = valueEnd(source, tokens, i + 1, language);
        const code = source.slice(next.start, tokens[end - 1].end);
        const more: Literal = { kind: "string", start: next.start, end: tokens[end - 1].end, template: "", vars: [], filled: {} };
        more.template = IDENT.test(code) ? plainVar(code, more) : fillWithVar(code, language === "js" ? "${" + code + "}" : `{${code}}`, more.vars, more.filled);
        add(more);
        i = end;
        continue;
      }
      if (next?.kind !== "string") throw new CodeError(`${where}: the prompt is built with code (joined to "${tokenText(next)}"). regressly can read a prompt written as one string.`);
      i++;
    }
    if (next?.kind !== "string") break;
    add(copy(next));
    i++;
  }
  return { literal, next: i };
}

/**
 * A prompt written as a list of lines: ["You are a baker.", `Today is ${day}.`, RULES].join("\n") in JS, and
 * "\n".join(["You are a baker.", RULES]) in Python. Undefined when the list isn't written out item by item, since then
 * only the running app knows what is in it.
 */
function joinedLines(source: string, tokens: Token[], at: number, where: string, language: Language, filledIn?: (item: Token[]) => Literal | undefined): { literal: Literal; next: number } | undefined {
  const is = (n: number, text: string) => (tokens[n] as Other | undefined)?.text === text;
  let open = at;
  let between = "\n";
  if (language === "python") {
    const t = tokens[at];
    if (t?.kind !== "string" || t.vars.length || !is(at + 1, ".") || !is(at + 2, "join") || !is(at + 3, "(")) return undefined;
    between = t.template;
    open = at + 4;
  }
  if (!is(open, "[") && !(language === "python" && is(open, "("))) return undefined;
  const items: Literal[] = [];
  let names = false;
  let i = open + 1;
  while (!is(i, "]") && !is(i, ")")) {
    const t = tokens[i];
    const end = itemEnd(tokens, i);
    if (end === undefined || end === i) return undefined;
    // ...rules and *rules are any number of lines, and so is f(x) for x in xs
    if (is(i, ".") || is(i, "*") || (language === "python" && hasLoop(tokens, i, end))) return undefined;
    const item = t.kind === "string" ? wholeItem(() => joinLiterals(source, tokens, i, where, language, true), end) : undefined;
    // RULES.format(topic=topic) or "About {topic}.".format(...): the text is known, so the line is not one value
    const filled = !item && isFilledIn(tokens, i, end) ? filledIn?.(tokens.slice(i, end)) : undefined;
    if (filled) items.push(filled);
    else if (item) items.push(item);
    else {
      // a name, a call or a choice is one line whatever it holds: a value the test sets, or another prompt that is filled in
      const more: Literal = { kind: "string", start: t.start, end: tokens[end - 1].end, template: "", vars: [], filled: {} };
      const code = source.slice(t.start, more.end);
      if (/^(?:None|null|undefined|true|false|True|False)$/.test(code)) return undefined;
      more.template = IDENT.test(code) ? plainVar(code, more) : fillWithVar(code, language === "js" ? "${" + code + "}" : `{${code}}`, more.vars, more.filled);
      items.push(more);
      names = true;
    }
    i = is(end, ",") ? end + 1 : end;
  }
  let next = i + 1;
  let lines = items;
  if (language === "js") {
    if (is(next, ".") && is(next + 1, "filter")) {
      // [..].filter(Boolean) drops the empty lines, and a name may turn out to be one
      if (names || !is(next + 2, "(") || !is(next + 3, "Boolean") || !is(next + 4, ")")) return undefined;
      lines = items.filter((l) => l.template);
      next += 5;
    }
    if (!is(next, ".") || !is(next + 1, "join") || !is(next + 2, "(")) return undefined;
    const by = tokens[next + 3];
    if (by?.kind === "string" && !by.vars.length) between = by.template;
    else if (is(next + 3, ")")) between = ",";
    else return undefined;
    next += by.kind === "string" ? 5 : 4;
  } else if (!is(next++, ")")) return undefined;
  if (!lines.some((l) => l.template.trim() && l.vars.length === 0) && !lines.some((l) => /\s/.test(l.template))) return undefined;
  const literal: Literal = { ...lines[0], vars: [...lines[0].vars], filled: { ...lines[0].filled } };
  for (const line of lines.slice(1)) {
    const more: Literal = { ...line, vars: [...line.vars], filled: { ...line.filled } };
    keepApart(literal, more);
    literal.template += between + more.template;
    for (const v of more.vars) if (!literal.vars.includes(v)) literal.vars.push(v);
    literal.filled = { ...more.filled, ...literal.filled };
  }
  return { literal, next };
}

/**
 * return "\\n".join(parts) in Python and return parts.join("\\n") in JS, where the function fills the list line by line:
 * parts = [...], then parts.append(...) or parts.push(...). Gives the same return with the list written out in it. Undefined
 * when a line is added under a condition or in a loop, or the list is used for anything else, since it isn't always the same then.
 */
function grownList(source: string, body: Token[], at: number, language: Language, statement = at - 1): Token[] | undefined {
  const text = (n: number) => (body[n] as Other | undefined)?.text;
  const inPython = language === "python";
  let open = at;
  while (text(open) === "(") open++;
  const list = inPython ? open + 4 : open;
  const name = text(list);
  const joined = inPython ? body[open]?.kind === "string" && text(open + 1) === "." && text(open + 2) === "join" && text(open + 3) === "(" && text(list + 1) === ")" : text(list + 1) === "." && /^(?:join|filter)$/.test(text(list + 2) ?? "");
  if (!joined || !name || body[list].kind !== "word") return undefined;
  const items: Token[] = [];
  const places = [body[statement].start];
  const comma = (from: Token): Token => ({ kind: "punct", text: ",", start: from.end, end: from.end });
  const add = (from: number, to: number) => {
    const part = body.slice(from, to);
    if (!part.length) return;
    if (items.length && (items.at(-1) as Other).text !== ",") items.push(comma(items.at(-1)!));
    items.push(...part);
  };
  let created = false;
  for (let i = 0; i < statement; i++) {
    if (body[i].kind !== "word" || text(i) !== name || text(i - 1) === ".") continue;
    let value = i + 1;
    // parts: list[str] = [...] and const parts: string[] = [...]
    if (!created && text(value) === ":") while (value < at && text(value) !== "=" && !newLine(source, body[value - 1].end, body[value].start)) value++;
    if (!created && text(value) === "=" && text(value + 1) === "[") {
      const close = closeOf(body, value + 1) ?? body.length;
      // [...] + rules, [...].map(...)
      const after = body[close + 1];
      if (/^[.+*[(?|&]$/.test(text(close + 1) ?? "") && !(inPython && newLine(source, body[close].end, after.start))) return undefined;
      add(value + 2, close);
      created = true;
    } else if (created && text(i + 1) === "." && text(i + 2) === (inPython ? "append" : "push") && text(i + 3) === "(") {
      add(i + 4, closeOf(body, i + 3) ?? body.length);
    } else if (created && inPython && ((text(i + 1) === "." && text(i + 2) === "extend" && text(i + 3) === "(" && text(i + 4) === "[") || (text(i + 1) === "+" && text(i + 2) === "=" && text(i + 3) === "["))) {
      const from = text(i + 1) === "." ? i + 4 : i + 3;
      add(from + 1, closeOf(body, from) ?? body.length);
    } else return undefined;
    places.push(body[i].start);
  }
  if (!created || !inFirstBlock(source, body, places, language)) return undefined;
  const { start, end } = body[list];
  const bracket = (b: string): Token => ({ kind: "punct", text: b, start, end });
  return [...body.slice(at, list), bracket("["), ...items, bracket("]"), ...body.slice(list + 1)];
}

/** The same for a list joined into a variable that the function returns: its value, which starts at `index`, with the list written out. */
function grownBefore(source: string, name: string, local: string, index: number, value: Token[], language: Language): Token[] | undefined {
  const isName = (t: Token | undefined) => t?.kind === "word" && t.text !== local;
  // only values that start like parts.join( or "\n".join(parts)
  if (!(language === "python" ? value[0]?.kind === "string" && (value[2] as Other | undefined)?.text === "join" && isName(value[4]) : isName(value[0]) && /^(?:join|filter)$/.test((value[2] as Other | undefined)?.text ?? ""))) return undefined;
  const anchor = definitionOf(source, name, language);
  if (!anchor?.isFunction) return undefined;
  const above = tokenize(source, language, anchor.index, index);
  const statement = above.map((t) => t.kind === "word" && t.text === local).lastIndexOf(true);
  // a return further up would leave before the list is done
  if (statement < 0 || above.some((t) => t.kind === "word" && t.text === "return")) return undefined;
  // only the statement itself: what follows the function is no line of it
  let depth = 0;
  const end = value.findIndex((t, n) => {
    if (n && depth === 0 && newLine(source, value[n - 1].end, t.start)) return true;
    if (t.kind === "punct" && "([{".includes(t.text)) depth++;
    else if (t.kind === "punct" && ")]}".includes(t.text)) depth--;
    return false;
  });
  return grownList(source, [...above, ...value.slice(0, end < 0 ? undefined : end)], above.length, language, statement);
}

/** Is a text or constant filled in here, and nothing else done with it: RULES.format(topic=topic), not RULES.format() if x else y? */
function isFilledIn(tokens: Token[], from: number, to: number): boolean {
  let depth = 0;
  let calls = false;
  for (let i = from; i < to; i++) {
    const text = (tokens[i] as Other).text ?? "";
    if ("([{".includes(text || " ")) depth++;
    else if (")]}".includes(text || " ")) depth--;
    else if (depth === 0 && /^(?:if|or|and|[?&|+%])$/.test(text)) return false;
    else if (depth === 0 && /^(?:format|replace|replaceAll)$/.test(text) && (tokens[i - 1] as Other | undefined)?.text === ".") calls = true;
  }
  return calls;
}

/** Where the item of a list that starts at `at` ends: its comma, or the bracket that closes the list. */
function itemEnd(tokens: Token[], at: number): number | undefined {
  let depth = 0;
  for (let i = at; i < tokens.length; i++) {
    if (tokens[i].kind !== "punct") continue;
    const text = (tokens[i] as Other).text;
    if (depth === 0 && (text === "," || text === "]" || text === ")")) return i;
    if ("([{".includes(text)) depth++;
    else if (")]}".includes(text)) depth--;
  }
  return undefined;
}

/** Python: does the item itself loop, "- " + r for r in rules? Not a loop inside its brackets. */
function hasLoop(tokens: Token[], from: number, to: number): boolean {
  let depth = 0;
  for (let i = from; i < to; i++) {
    const { kind, text } = tokens[i] as Other;
    if (kind === "punct" && "([{".includes(text)) depth++;
    else if (kind === "punct" && ")]}".includes(text)) depth--;
    else if (kind === "word" && text === "for" && depth === 0) return true;
  }
  return false;
}

/** The text of an item, when the item is nothing but text: not "a" in ["a" if x else "b"] or ["- ".concat(x)]. */
function wholeItem(read: () => { literal: Literal; next: number }, end: number): Literal | undefined {
  try {
    const { literal, next } = read();
    return next === end ? literal : undefined;
  } catch (error) {
    if (error instanceof CodeError) return undefined;
    throw error;
  }
}

/** Is this [ the start of a list that is joined to a text: [...].join("\n"), [...].filter(Boolean).join("\n")? */
export function isJoined(tokens: Token[], open: number): boolean {
  let depth = 0;
  for (let j = open; j < tokens.length; j++) {
    const text = (tokens[j] as Other).text;
    if (text === "[" || text === "(" || text === "{") depth++;
    else if ((text === "]" || text === ")" || text === "}") && --depth === 0) {
      const name = (tokens[j + 2] as Other | undefined)?.text;
      return (tokens[j + 1] as Other | undefined)?.text === "." && (name === "join" || name === "filter");
    }
  }
  return false;
}

/**
 * Is `"..." if x else "..."` the whole prompt, so its first string is one the app sends? Not when more text is added to it:
 * ("..." if x else "") + rest. `open` is how many parentheses are open at the `if`.
 */
function wholeChoice(source: string, tokens: Token[], at: number, open: number): boolean {
  let depth = open;
  for (let i = at; i < tokens.length; i++) {
    const t = tokens[i];
    if (depth <= 0 && newLine(source, tokens[i - 1].end, t.start)) return true;
    if (t.kind !== "punct") continue;
    if ("([{".includes(t.text)) depth++;
    else if (")]}".includes(t.text)) depth--;
    else if (t.text === "+" && depth < open) return false;
  }
  return true;
}

/** The index after a value that starts at `at`: a name with its fields, keys and calls, such as user.name, texts[0] or load(x). */
function valueEnd(source: string, tokens: Token[], at: number, language: Language): number {
  let i = at + 1;
  for (;;) {
    const text = (tokens[i] as Other | undefined)?.text;
    if (text === "." && tokens[i + 1]?.kind === "word") i += 2;
    else if (text === "(" || text === "[") {
      // a list or call on the next line is a new statement in Python
      if (language === "python" && newLine(source, tokens[i - 1].end, tokens[i].start)) return i;
      let depth = 0;
      for (; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.kind === "punct" && "([{".includes(t.text)) depth++;
        else if (t.kind === "punct" && ")]}".includes(t.text) && --depth === 0) break;
      }
      i = Math.min(i + 1, tokens.length);
    } else return i;
  }
}

/** The index after the digits of a whole number, which are a token each. */
function numberEnd(tokens: Token[], at: number): number {
  while (/^\d$/.test((tokens[at] as Other | undefined)?.text ?? "")) at++;
  return at;
}

/** The bracket that closes the one at `open`, of any kind. */
function closeOf(tokens: Token[], open: number): number | undefined {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i].kind !== "punct") continue;
    const { text } = tokens[i] as Other;
    if ("([{".includes(text)) depth++;
    else if (")]}".includes(text) && --depth === 0) return i;
  }
  return undefined;
}

/**
 * "Write about %s in %(lang)s." % values, in Python: the text with its vars, and the index after the values. Undefined when
 * the values aren't written out one by one, so nobody can say which goes where.
 */
function percentFormat(source: string, tokens: Token[], literal: Literal, percent: number): { literal: Literal; next: number } | undefined {
  // in an f-string {x} was a value, in any other text with % it is only text
  if (/^[rb]*f/i.test(source.slice(literal.start, literal.start + 2))) return undefined;
  const text = literal.plain ?? literal.template.replace(/\{\{(\w+)\}\}/g, "{$1}");
  const first = tokens[percent + 1];
  const open = first?.kind === "punct" ? first.text : "";
  const next = first?.kind === "string" ? percent + 2 : open === "(" ? matching(tokens, percent + 1) + 1 : open === "{" ? (closeOf(tokens, percent + 1) ?? -1) + 1 : first?.kind === "word" ? valueEnd(source, tokens, percent + 1, "python") : numberEnd(tokens, percent + 1);
  if (next <= percent + 1) return undefined;
  const items: [from: number, to: number][] = [];
  if (open === "(") {
    for (let i = percent + 2; i < next - 1; ) {
      const end = itemEnd(tokens, i);
      if (end === undefined || end === i) return undefined;
      items.push([i, end]);
      i = (tokens[end] as Other).text === "," ? end + 1 : end;
    }
  } else if (open !== "{") items.push([percent + 1, next]);
  const so: Literal = { kind: "string", start: literal.start, end: tokens[next - 1].end, template: "", vars: [], filled: {} };
  let from = 0;
  let used = 0;
  for (const m of text.matchAll(/%(?:\((\w+)\))?[-+ #0]*\d*(?:\.\d+)?([a-zA-Z%])/g)) {
    so.template += text.slice(from, m.index);
    from = m.index + m[0].length;
    if (m[2] === "%") so.template += "%";
    else if (m[1]) {
      const placeholder = plainVar(m[1], so);
      so.template += placeholder;
    } else {
      const item = items[used++];
      if (!item) return undefined;
      const value = tokens[item[0]];
      const code = source.slice(value.start, tokens[item[1] - 1].end);
      if (/^\d+$/.test(code)) so.template += code;
      else if (value.kind === "string" && item[1] === item[0] + 1 && !value.vars.length) so.template += value.template;
      else {
        const placeholder = IDENT.test(code) ? plainVar(code, so) : fillWithVar(code, `{${code}}`, so.vars, so.filled);
        so.template += placeholder;
      }
    }
  }
  so.template += text.slice(from);
  // values for %s and none for it, or the other way round: an error in Python too
  return used && used !== items.length ? undefined : { literal: so, next };
}

/** {}, {0} and {:.2f} of a text with .format(): the value comes from its place in the call. */
const BY_PLACE = /\{(\d*)(?:![rsa])?(?::[^{}]*)?\}/;

/**
 * "You are a {}. Be {}.".format(role, tone): the values filled in by their place, as vars named after the code there. `open` is
 * the "(" of the call. Undefined when the call doesn't say what goes where: .format(*parts).
 */
function formatPlaces(source: string, tokens: Token[], literal: Literal, open: number): Literal | undefined {
  const close = matching(tokens, open);
  const items: [from: number, to: number][] = [];
  for (let i = open + 1; i < close; ) {
    const end = itemEnd(tokens, i);
    if (end === undefined || end === i) return undefined;
    const first = (tokens[i] as Other).text;
    if (first === "*") return undefined;
    // name=value comes after them
    if (tokens[i].kind === "word" && (tokens[i + 1] as Other | undefined)?.text === "=") break;
    items.push([i, end]);
    i = (tokens[end] as Other).text === "," ? end + 1 : end;
  }
  const so: Literal = { ...literal, plain: undefined, template: "", vars: literal.plain === undefined ? [...literal.vars] : [], filled: literal.plain === undefined ? { ...literal.filled } : {} };
  // without {{ in the text every brace in the template is still as it was written, but for the {{name}} of its vars
  const text = literal.plain ?? literal.template;
  const parts = literal.plain === undefined ? /\{\{\w+\}\}|\{(\d*)(?:![rsa])?(?::[^{}]*)?\}/g : /\{\{|\}\}|\{(?:(\d*)|([A-Za-z_]\w*)[^{}]*?)(?:![rsa])?(?::[^{}]*)?\}/g;
  let from = 0;
  let used = 0;
  for (const m of text.matchAll(parts)) {
    so.template += text.slice(from, m.index);
    from = m.index + m[0].length;
    if (literal.plain !== undefined && (m[0] === "{{" || m[0] === "}}")) so.template += m[0][0];
    else if (m[2]) {
      const placeholder = plainVar(m[2], so);
      so.template += placeholder;
    } else if (m[1] === undefined) so.template += m[0];
    else {
      const item = items[m[1] ? Number(m[1]) : used++];
      if (!item) return undefined;
      const value = tokens[item[0]];
      const code = source.slice(value.start, tokens[item[1] - 1].end);
      const known = constantIn(code);
      const placeholder = known ?? (IDENT.test(code) ? plainVar(code, so) : fillWithVar(code, `{${code}}`, so.vars, so.filled));
      so.template += placeholder;
    }
  }
  so.template += text.slice(from);
  return so;
}

function tokenText(t: Token | undefined): string {
  if (!t) return "the end of the file";
  return t.kind === "string" ? "a string" : t.text;
}

/** Do the statements at these places all stand in the outermost block of a function, where every call runs them? */
function inFirstBlock(source: string, body: Token[], places: number[], language: Language): boolean {
  let depth = 0;
  // the ":" or "{" that starts the body, after the parameters
  const first = body.findIndex((t) => {
    if (t.kind !== "punct") return false;
    if (depth === 0 && t.text === (language === "python" ? ":" : "{")) return true;
    if ("([{".includes(t.text)) depth++;
    else if (")]}".includes(t.text)) depth--;
    return false;
  });
  const indent = (at: number) => /^[ \t]*/.exec(source.slice(source.lastIndexOf("\n", at - 1) + 1, at))![0].length;
  const startsLine = (at: number) => !source.slice(source.lastIndexOf("\n", at - 1) + 1, at).trim();
  const lines = body.slice(first + 1).filter((t) => startsLine(t.start) && (t as Other).text !== "}");
  const outermost = Math.min(...lines.map((t) => indent(t.start)));
  // "if x: p += y" on one line isn't always run either
  const alone = (at: number) => /^\s*(?:(?:let|var|const|return)\s+)?$/.test(source.slice(source.lastIndexOf("\n", at - 1) + 1, at));
  return first >= 0 && places.every((at) => indent(at) === outermost && alone(at));
}

/**
 * The index of the first token after a function's body. Python: the first token that starts a line at or left of
 * the def's indent. JS: the brace that closes the body.
 */
function bodyEnd(source: string, tokens: Token[], defEnd: number, language: Language): number {
  if (language === "python") {
    const lineStart = source.lastIndexOf("\n", defEnd) + 1;
    const indent = /^[ \t]*/.exec(source.slice(lineStart))![0].length;
    // the body starts after the ":" that ends the (maybe multi-line) signature
    let parens = 0;
    let from = 0;
    for (; from < tokens.length; from++) {
      const text = (tokens[from] as Other).text;
      if (text === "(" || text === "[") parens++;
      else if (text === ")" || text === "]") parens--;
      else if (text === ":" && parens === 0) break;
    }
    for (let j = from + 1; j < tokens.length; j++) {
      const start = tokens[j].start;
      const before = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
      if (/^[ \t]*$/.test(before) && before.length <= indent && source.lastIndexOf("\n", start - 1) >= defEnd) {
        // decorators and the next def or class end it; so does any other statement at that level
        return j;
      }
    }
    return tokens.length;
  }
  // the body is the first { outside the parameters' parentheses
  let parens = 0;
  let depth = 0;
  for (let j = 0; j < tokens.length; j++) {
    const text = (tokens[j] as Other).text;
    if (text === "(") parens++;
    else if (text === ")") parens--;
    else if (text === "{" && (depth > 0 || parens === 0)) depth++;
    else if (text === "}" && depth > 0 && --depth === 0) return j + 1;
  }
  return tokens.length;
}

const TRIMS: Record<string, (text: string) => string> = {
  strip: (t) => t.trim(),
  trim: (t) => t.trim(),
  lstrip: (t) => t.trimStart(),
  trimStart: (t) => t.trimStart(),
  rstrip: (t) => t.trimEnd(),
  trimEnd: (t) => t.trimEnd(),
};

/** What takes the indent off a prompt written inside indented code, in Python and as template tags from npm, by name. */
const INDENTS: Record<Language, Record<string, (text: string) => string>> = {
  python: { dedent: (t) => dedent(t), cleandoc: (t) => cleandoc(t) },
  js: {
    dedent: (t) => dedent(t).trim(),
    stripIndent: (t) => dedent(t).trim(),
    outdent: (t) => dedent(t).replace(/^[ \t]*\n/, "").replace(/\n[ \t]*$/, ""),
    stripIndents: (t) => t.split("\n").map((line) => line.trim()).join("\n").trim(),
    oneLine: (t) => t.replace(/\s*\n\s*/g, " ").trim(),
  },
};

/** Calls that change a text in a way that isn't read here: the prompt sent is not the one written. */
const CHANGES = new Set(["indent", "fill", "shorten"]);

/** Calls that take the name or address of a text, not the text. */
const LOOKUPS = new Set("get getenv pop setdefault getItem getElementById querySelector querySelectorAll locator open read_text readFile readFileSync require import_module fetch".split(" "));

/** Python's textwrap.dedent: remove the indent every non-blank line shares. */
export function dedent(text: string): string {
  const lines = text.split("\n");
  const indents = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0]);
  if (!indents.length) return text;
  let common = indents[0];
  for (const indent of indents) while (!indent.startsWith(common)) common = common.slice(0, -1);
  return lines.map((l) => (l.trim() ? l.slice(common.length) : l.replace(/^[ \t]+$/, ""))).join("\n");
}

/** The index of the ")" that closes the "(" at `open`. */
function matching(tokens: Token[], open: number): number {
  let depth = 0;
  for (let j = open; j < tokens.length; j++) {
    const text = (tokens[j] as Other).text;
    if (text === "(") depth++;
    else if (text === ")" && --depth === 0) return j;
  }
  return tokens.length;
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

/**
 * Read the prompt called `name` from source code. Throws a CodeError that says what was found instead when the
 * prompt isn't a plain string, so the person knows to copy it into the test file.
 */
export function extractPrompt(source: string, name: string, path: string, which = 1, imports?: Imports): CodePrompt {
  const language = languageOf(path);
  // a file that only passes the prompt on: from .prompts import SYSTEM, export { system } from "./prompts"
  for (const from of language && !namedOf(source, name, language) ? (imports?.(source, name) ?? []) : []) {
    if (from.name === WHOLE_FILE) continue;
    if (anchorOf(from.source, from.name, languageOf(from.path)!) || from.imports(from.source, from.name).length) return extractPrompt(from.source, from.name, from.path, which, from.imports);
  }
  try {
    return read(source, name, path, new Set(), which, imports).prompt;
  } catch (error) {
    if (!(error instanceof CodeError) || !error.local || which > 1) throw error;
    try {
      const { name: local, index, more } = error.local;
      const language = languageOf(path)!;
      const textAt = (index: number, added = false): CodePrompt =>
        withTokens(source, language, index, (tokens) => {
          // p += RULES is read as "" + RULES: a name there is a value the test sets, or a constant to fill in
          const nothing: Token[] = [{ kind: "string", start: index, end: index, template: "", vars: [], filled: {} }, { kind: "punct", start: index, end: index, text: "+" }];
          const indented = (tokens[0] as Other | undefined)?.text === "dedent" || /^(?:dedent|cleandoc)$/.test((tokens[2] as Other | undefined)?.text ?? "");
          // parts = [...], parts.append(...), prompt = "\\n".join(parts), return prompt
          const grown = added ? undefined : grownBefore(source, name, local, index, tokens, language);
          if (grown) return readAt(source, `${name}.${local}`, path, language, `${path}, ${name}`, { index, isFunction: false }, grown, new Set([name]), 1, imports);
          const from = added && tokens[0]?.kind === "word" && !indented && !isFilledIn(tokens, 0, valueEnd(source, tokens, 0, language)) ? [...nothing, ...tokens] : tokens;
          return readAt(source, `${name}.${local}`, path, language, `${path}, ${name}`, { index, isFunction: false }, from, new Set([name]), 1, imports);
        }).prompt;
      const prompt = textAt(index);
      // p = "..." and then p += "..."
      for (const added of more.map((at) => textAt(at, true))) {
        keepApart(prompt, added);
        prompt.template += added.template;
        prompt.vars.push(...added.vars.filter((v) => !prompt.vars.includes(v)));
        prompt.filled = { ...added.filled, ...prompt.filled };
        prompt.inlined.push(...added.inlined.filter((n) => !prompt.inlined.includes(n)));
      }
      return { ...prompt, name, local };
    } catch (inner) {
      // the reason that text can't be read says more than "returns prompt, not a string"
      throw inner instanceof CodeError && inner.message.includes("built with code") ? inner : error;
    }
  }
}

/**
 * Run `use` on the tokens after `from`. Most definitions are short, and a long file has hundreds of them, so it gets a
 * part of the file first, and more only when it looked as far as the end of that part.
 */
function withTokens<T>(source: string, language: Language, from: number, use: (tokens: Token[]) => T): T {
  for (let size = 2_000; from + size < source.length; size *= 8) {
    const part = tokenize(source, language, from, from + size);
    let last = -1;
    const watched = new Proxy(part, {
      get(tokens, key) {
        if (typeof key === "string") {
          const n = Number(key);
          if (n > last) last = n;
        }
        return Reflect.get(tokens, key);
      },
    });
    let result: T | undefined;
    let error: unknown;
    try {
      result = use(watched);
    } catch (e) {
      error = e;
    }
    // the last token may be cut short, so it doesn't count as seen
    if (last >= part.length - 1) continue;
    if (error) throw error;
    return result as T;
  }
  return use(tokenize(source, language, from));
}

/** `which` picks the function's nth return of a string (1 = the first), for a function that returns several prompts. */
function read(source: string, name: string, path: string, seen: Set<string>, which = 1, imports?: Imports): { prompt: CodePrompt; isFunction: boolean } {
  const language = languageOf(path);
  if (!language) throw new CodeError(`${path}: "name" works for Python and JavaScript/TypeScript files. For other files, leave out "name" to use the whole file.`);
  const where = `${path}, ${name}`;
  let anchor = definitionOf(source, name, language);
  // a function may give the same key a text in several places: "return" picks one of them, as it does for returns
  const places = anchor && !namedOf(source, name, language) ? inlinePlaces(source, name, language) : [];
  if (places.length > 1) {
    if (which > places.length) throw new CodeError(`${where}: asked for return ${which}, but it has a text in ${places.length} places`);
    anchor = { index: places[which - 1], isFunction: false };
    which = 1;
  }
  // import prompt from "./system.md?raw"
  const imported = language === "js" && /^[\w$]+$/.test(name) ? new RegExp(`\\bimport\\s+(?:\\*\\s+as\\s+)?${name.replace(/\$/g, "\\$")}\\s+from\\s+["']([^"'?]+)(?:\\?\\w+)?["']`).exec(source)?.[1] : undefined;
  if (!anchor && imported && TEXT_FILE_NAME.test(imported)) throw new CodeError(`${where} is read from the file "${imported.replace(/^\.\//, "")}" when the app runs. Point the test at that file: { file: ... }`);
  if (!anchor) throw new CodeError(`${path}: no function, variable or field called "${name}"`);
  const found = withTokens(source, language, anchor.index, (tokens) => readAt(source, name, path, language, where, anchor, tokens, seen, which, imports));
  if (places.length > 1) found.prompt.returns = places.length;
  return found;
}

/**
 * A constant the app fills in here: RULES.format(topic=topic), RULES.replace("{topic}", topic), PROMPTS.rules.trim(). Its
 * text is the prompt. Undefined for a parameter or a local, which the caller sets.
 */
function filledConstant(source: string, tokens: Token[], from: number, start: number, path: string, seen: Set<string>, imports?: Imports): { literal: Literal; next: number; at: number; parens: number; inlined: string[] } | undefined {
  let at = from;
  while ((tokens[at] as Other | undefined)?.text === "(") at++;
  const word = tokens[at] as Other | undefined;
  if (word?.kind !== "word") return undefined;
  const text = (n: number) => (tokens[n] as Other | undefined)?.text;
  const isCall = (n: number) => text(n) === "." && text(n + 2) === "(" && (/^(?:format|replace|replaceAll|substitute|safe_substitute)$/.test(text(n + 1) ?? "") || Object.hasOwn(TRIMS, text(n + 1) ?? ""));
  let part: CodePrompt | undefined;
  let next = at + 1;
  let label = word.text;
  if (new RegExp(`(?<![\\w$.])${word.text.replace(/\$/g, "\\$")}(?![\\w$])`).test(source.slice(start, word.start))) return undefined;
  // text = text.strip() holds itself
  if (seen.has(label) || seen.has(`${label}.${text(next + 1)}`)) return undefined;
  if (isCall(next)) part = constantPrompt(source, word.text, path, seen, imports) ?? imported(source, word.text, seen, imports);
  else if (text(next) === "." && isCall(next + 2)) {
    label = `${word.text}.${text(next + 1)}`;
    next += 2;
    part = memberPrompt(source, { root: word.text, key: text(next - 1)! }, path, seen, imports);
  }
  if (!part) return undefined;
  const { template, vars, filled } = part;
  return { literal: { kind: "string", start: word.start, end: tokens[next - 1].end, template, vars: [...vars], filled: { ...filled } }, next, at, parens: at - from, inlined: [label, ...part.inlined] };
}

/** The name of a text file: prompts/system.md, triage.prompt, answer.md.jinja. A prompt has spaces in it. */
const TEXT_FILE_NAME = /^[^\s"'`]*\.(?:md|mdx|txt|prompt|jinja2?|j2|mustache|hbs|tmpl)$/i;

/**
 * The file an expression reads its text from: Path(__file__).with_name("system.md").read_text(), (HERE / "prompts" /
 * "system.md").read_text(), readFileSync(path.join(__dirname, "prompts", "system.md"), "utf8"), load_prompt("system.md").
 * The strings in it are parts of a path. A file name on its own, NOTES = "notes.md", is a text like any other.
 */
function fileRead(source: string, tokens: Token[], from: number): string | undefined {
  const parts: string[] = [];
  let depth = 0;
  for (let j = from; j < tokens.length; j++) {
    const t = tokens[j];
    if (j > from && depth === 0 && newLine(source, tokens[j - 1].end, t.start)) return undefined;
    if (t.kind === "string") {
      const text = /^[a-z]{0,2}(["'`])([^"'`]*)\1$/i.exec(source.slice(t.start, t.end))?.[2];
      if (j === from || text === undefined || /\s/.test(text)) return undefined;
      parts.push(text);
      if (TEXT_FILE_NAME.test(text)) return parts.map((p, n) => (n < parts.length - 1 && /^\w+(?:\.\w+)+$/.test(p) ? p.replaceAll(".", "/") : p)).join("/").replace(/^(?:\.?\/)+/, "").replace(/\/{2,}/g, "/");
    } else if (t.text === "(") depth++;
    else if (t.text === ")") depth--;
    else if (t.kind !== "word" && !/^[.,/]$/.test(t.text)) return undefined;
    if (depth < 0) return undefined;
  }
  return undefined;
}

/**
 * "...".replace("{topic}", topic): the replaced words become a var, {{topic}}, or the text they are replaced by when that
 * is written out. `args` is what stands between the parentheses. Undefined when the text doesn't hold the words, which
 * may stand in a part the app adds, or when they are a real pattern: /\\d+/g.
 */
function replaced(template: string, args: string, all: boolean, vars: string[], filled: Record<string, string>): string | undefined {
  const m = /^\s*(?:(["'`])((?:(?!\1)[^\\\n])+)\1|\/((?:[\w{}<>#@% -]|\\[^\w\s])+)\/(g?))\s*,\s*([\s\S]+?),?\s*$/.exec(args);
  if (!m) return undefined;
  const words = m[2] ?? m[3].replace(/\\(.)/g, "$1");
  if (m[3] !== undefined) all = m[4] === "g";
  const to = m[5];
  const quoted = (code: string) => /^(["'`])((?:(?!\1)[^\\\n])*)\1$/.exec(code)?.[2];
  const name = /^\W*([A-Za-z_]\w*)\W*$/.exec(words)?.[1];
  // a Python string's {topic} is a placeholder already, and its {{topic}} is written {topic} here
  const forms = name && /^\{\{?\s*\w+\s*\}\}?$/.test(words) ? [`{{${name}}}`, words, `{${name}}`] : [words];
  const form = forms.find((f) => template.includes(f));
  // {code} that isn't in the text: the app replaces nothing
  if (form === undefined) return forms.length > 1 ? template : undefined;
  const text = quoted(to);
  let put = text;
  if (text === undefined || text.includes("${")) {
    if (name && /^[^\w\s]/.test(words)) {
      if (!vars.includes(name)) vars.push(name);
      put = `{{${name}}}`;
    } else put = fillWithVar(to, to, vars, filled);
  } else if (name && form === `{{${name}}}`) vars.splice(vars.indexOf(name), vars.includes(name) ? 1 : 0);
  return all ? template.split(form).join(put) : template.replace(form, () => put!);
}

/**
 * The {{name}} placeholders written in the text itself, for the app's own template language: every one in JS, and in Python
 * those of a Jinja text, one with {{name}} and without {name}. With `format`, .format() reads the text, and {{ is a brace.
 */
function withTemplateVars(literal: Literal, language: Language, where: string, format: boolean): Literal {
  let { template } = literal;
  if (language === "python") {
    if (literal.plain === undefined || format || literal.vars.length || !/\{\{\s*[A-Za-z_][\w.]*\s*(?:\|[^{}]*)?\}\}|\{%-?\s*end\w+\s*-?%\}/.test(literal.plain)) return literal;
    template = literal.plain;
    const block = /\{%-?\s*(?:if|for|set|macro)\b[^%]*%\}/.exec(template)?.[0];
    if (block) throw new CodeError(`${where}: the prompt is built with code (a template with ${block}, which only the app fills in). Put the finished text in the test file.`);
  }
  const vars = [...literal.vars];
  // LangChain's PromptTemplate.fromTemplate("Hi {name}") in JS
  if (language === "js" && format) template = fromFormat(template, vars);
  template = template.replace(/\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g, (_, name: string) => {
    if (!vars.includes(name)) vars.push(name);
    return `{{${name}}}`;
  });
  return { ...literal, template, vars };
}

/** Is the Template of a Python file the one of the standard library, and not Jinja's? Its text has $name, and {name} is text. */
const stringTemplate = (source: string) => /^[ \t]*from[ \t]+string[ \t]+import\b[^\n]*\bTemplate\b/m.test(source);

/** The $name and ${name} of a string.Template as vars. $$ is a dollar sign, and "$5" is text. */
function withDollarVars(literal: Literal): Literal {
  const vars: string[] = [];
  const text = literal.plain ?? literal.template.replace(/\{\{(\w+)\}\}/g, "{$1}");
  const template = text.replace(/\$(?:(\$)|([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g, (_, dollar: string | undefined, bare: string, braced: string) => {
    if (dollar) return "$";
    const name = bare ?? braced;
    if (!vars.includes(name)) vars.push(name);
    return `{{${name}}}`;
  });
  return { ...literal, template, vars };
}

/** read(), for the definition whose tokens these are. */
function readAt(source: string, name: string, path: string, language: Language, where: string, anchor: { index: number; isFunction: boolean }, tokens: Token[], seen: Set<string>, which: number, imports?: Imports): { prompt: CodePrompt; isFunction: boolean } {
  let i = 0;
  let isFunction = anchor.isFunction;
  // an arrow function, even one that returns a string directly: its prompt depends on its arguments
  let arrow = false;
  let returns = 0;
  // the code above the return without the lines its text was gathered from: a constant named in one of those is no local
  let above: string | undefined;
  // calls the string is passed through, e.g. dedent
  const wrappers: string[] = [];
  // how many "(" are open where the string starts, e.g. PROMPT = ( "..." "..." )
  let parens = 0;
  if (!isFunction) {
    // NAME = "..." or NAME = Template.from_template("..."): skip a wrapping call to reach the string.
    // An arrow function with a body is read like a function: the prompt is what it returns.
    let depth = 0;
    for (let j = 0; j < tokens.length; j++) {
      const t = tokens[j];
      // a new line outside parentheses ends the statement, so a string further down is not this prompt
      if (j > 0 && depth === 0 && (tokens[j - 1] as Other).text !== "=>" && newLine(source, tokens[j - 1].end, t.start)) {
        i = -1;
        break;
      }
      i = j;
      if (t.kind === "string") {
        parens = depth;
        break;
      }
      if (t.text === "=>") {
        arrow = true;
        if ((tokens[j + 1] as Other | undefined)?.text === "{") isFunction = true;
        else i = j + 1;
        break;
      }
      // (params) of an arrow function: jump over them, they may hold types and default strings
      if (t.text === "(" && depth === 0) {
        const close = matching(tokens, j);
        if ((tokens[close + 1] as Other | undefined)?.text === "=>" || (tokens[close + 1] as Other | undefined)?.text === ":") {
          const arrow = tokens.findIndex((x, k) => k > close && (x as Other).text === "=>");
          if (arrow > 0) {
            j = arrow - 1;
            continue;
          }
        }
      }
      // the call's name and its opening parenthesis, e.g. PromptTemplate.from_template(
      if (t.kind === "word") wrappers.push(t.text);
      else if (t.text === "(") depth++;
      else if (t.text === ")") depth--;
      else if (t.text !== "." && t.text !== ",") break;
    }
  }
  if (isFunction) {
    const end = bodyEnd(source, tokens, anchor.index, language);
    i = tokens.slice(0, end).findIndex((t) => t.kind === "word" && t.text === "return");
    if (i < 0) throw new CodeError(`${where}: the function has no return`);
    // other branches may return other prompts; say how many there are, and read the one asked for
    const body = tokens.slice(0, end);
    const stringReturns = body.flatMap((t, k) => (t.kind === "word" && t.text === "return" && [body[k + 1], body[k + 2]].some((n, m) => (n?.kind === "string" || (n?.text === "[" && isJoined(body, k + 1 + m))) && (m === 0 || (body[k + 1] as Other).text === "(")) ? [k] : []));
    returns = stringReturns.length;
    if (which > 1) {
      if (which > returns) throw new CodeError(`${where}: asked for return ${which}, but the function returns a string in ${returns} place${returns === 1 ? "" : "s"}`);
      i = stringReturns[which - 1];
    }
    i++;
    // one return, so nothing is left out of the list before it
    const grown = body.filter((t) => t.kind === "word" && t.text === "return").length === 1 ? grownList(source, body, i, language) : undefined;
    if (grown) {
      above = tokens.slice(0, i).flatMap((t) => (t.kind === "string" || grown.includes(t) ? [] : [t.text])).join(" ");
      tokens = [...tokens.slice(0, i), ...grown, ...tokens.slice(end)];
    }
  } else if (which > 1) {
    throw new CodeError(`${where} is not a function, so "return" doesn't apply`);
  }
  if (i < 0) throw new CodeError(`${where} is not set to a string on the same line. regressly can read a prompt written as one string; copy this one into the test file.`);
  const start = isFunction || arrow ? i : 0;
  let read = fileRead(source, tokens, start);
  // with open("system.md") as f: return f.read()
  if (!read && isFunction && (tokens[i + 1] as Other | undefined)?.text === "." && (tokens[i + 2] as Other | undefined)?.text === "read") {
    const opened = tokens.slice(0, i).findIndex((t) => t.kind === "word" && t.text === "open");
    if (opened >= 0) read = fileRead(source, tokens, opened);
  }
  if (read) throw new CodeError(`${where} is read from the file "${read}" when the app runs. Point the test at that file: { file: ... }`);
  // skip wrapping parentheses and calls: return ( "..." "..." ), return dedent("""...""")
  const constant = filledConstant(source, tokens, start, anchor.index, path, new Set([...seen, name]), imports);
  if (constant) {
    i = constant.at;
    parens = constant.parens;
    wrappers.length = 0;
  }
  while (!constant) {
    const w = tokens[i] as Other | undefined;
    if (w?.kind === "punct" && w.text === "(") parens++;
    else if (w?.kind === "word" && (/^[.(]$/.test((tokens[i + 1] as Other | undefined)?.text ?? "") || (language === "js" && Object.hasOwn(INDENTS.js, w.text) && tokens[i + 1]?.kind === "string"))) wrappers.push(w.text);
    else if (!(w?.kind === "punct" && w.text === "." && wrappers.length)) break;
    i++;
  }
  const t = tokens[i];
  const usedInLines: string[] = [];
  const line = (item: Token[]): Literal | undefined => {
    try {
      const { prompt } = readAt(source, name, path, language, where, { index: item[0].start, isFunction: false }, item, seen, 1, imports);
      usedInLines.push(...prompt.inlined.filter((n) => !usedInLines.includes(n)));
      return { kind: "string", start: item[0].start, end: item.at(-1)!.end, template: prompt.template, vars: prompt.vars, filled: prompt.filled };
    } catch (error) {
      if (error instanceof CodeError) return undefined;
      throw error;
    }
  };
  const joined = constant ?? joinedLines(source, tokens, i, where, language, line);
  if (!joined && t?.kind !== "string") {
    if ((t as Other | undefined)?.text === "[" && isJoined(tokens, i)) throw new CodeError(`${where}: the prompt is built with code (a list with code in it, joined). regressly can read a prompt written as one string; copy this one into the test file.`);
    const what = isFunction ? "returns" : "is set to";
    const error = new CodeError(`${where} ${what} ${tokenText(t)}, not a string. regressly can read a prompt written as one string; copy this one into the test file.`);
    if (isFunction && t?.kind === "word") {
      const body = source.slice(anchor.index, tokens[bodyEnd(source, tokens, anchor.index, language) - 1]?.end ?? source.length);
      // return prompt: the text is where the function sets it, when it sets it once, and changes it nowhere
      const uses = body.match(new RegExp(`(?<![\\w.$])${t.text}(?![\\w$])[ \\t]*(?::[^=\\n]+)?(?:[-+*%|]|\\|\\||\\?\\?)?=(?![=>])`, "g")) ?? [];
      const returned = body.match(/(?<![\w.$])return(?![\w$])/g) ?? [];
      const first = uses[0];
      const plainReturn = returned.length === 1 && new RegExp(`return[ \\t]+${t.text}[ \\t]*(?:;|#|//|\\n|\\}|$)`).test(body);
      if (plainReturn && first && !/[-+*%|?]=$/.test(first) && uses.slice(1).every((u) => u.endsWith("+="))) {
        const places: number[] = [];
        for (const use of uses) places.push(body.indexOf(use, places.at(-1) ?? 0) + use.length);
        const [index, ...more] = places.map((at) => anchor.index + at) as [number, ...number[]];
        // what is added under a condition or in a loop isn't always there
        if (!more.length || inFirstBlock(source, tokens.slice(0, bodyEnd(source, tokens, anchor.index, language)), [...uses.map((u, n) => places[n]! - u.length + anchor.index), t.start], language)) error.local = { name: t.text, index, more };
      }
    }
    throw error;
  }
  // state.get("messages"), os.getenv("PROMPT"): the string says where the value is kept, it isn't the prompt
  const lookup = wrappers.at(-1);
  // parts.join("\\n"): the string goes between the lines
  if (language === "js" && !joined && lookup === "join" && t?.kind === "string" && (tokens[i - 1] as Other).text === "(") {
    throw new CodeError(`${where}: the prompt is built with code (a list with code in it, joined). regressly can read a prompt written as one string; copy this one into the test file.`);
  }
  if (t?.kind === "string" && lookup && LOOKUPS.has(lookup) && (tokens[i - 1] as Other).text === "(") {
    const text = source.slice(t.start, t.end);
    if (/^(?:open|read)/.test(lookup)) throw new CodeError(`${where} is read from the file ${text} when the app runs. Point the test at that file: { file: ... }`);
    throw new CodeError(`${where} is looked up when the app runs, with ${lookup}(${text}). Set it in the test instead`);
  }
  const { literal: first, next } = joined ?? joinLiterals(source, tokens, i, where, language, parens > 0);
  const dollars = !constant && language === "python" && wrappers.at(-1) === "Template" && (wrappers.at(-2) === "string" || stringTemplate(source));
  // ChatPromptTemplate.from_messages([("system", "You translate to {language}.")])
  const inChat = /\bfrom_?[mM]essages\b/.test(source) && /[([]\s*(["'])(?:system|human|user|ai|assistant)\1\s*,[\s(]*$/.test(source.slice(Math.max(0, first.start - 60), first.start));
  let literal = constant ? first : dollars ? withDollarVars(first) : withTemplateVars(first, language, where, inChat || wrappers.some((w) => language === "js" ? w === "fromTemplate" : /^from_template$|PromptTemplate$/.test(w)) || (language === "python" && (tokens[next + 1] as Other | undefined)?.text === "format"));
  const changes = language === "python" ? wrappers.find((w, n) => CHANGES.has(w) && (wrappers[n - 1] === "textwrap" || /^from[ \t]+textwrap[ \t]+import\b/m.test(source))) : undefined;
  if (changes) throw new CodeError(`${where}: the prompt is built with code (a string in ${changes}()). regressly can read a prompt written as one string; copy this one into the test file.`);
  const unindent = wrappers.find((w) => Object.hasOwn(INDENTS[language], w));
  // "...".format(...) fills the same {name} placeholders; any other method or % means code builds the prompt
  const isDoc = language === "python" && /\bclass[ \t]+\w+\([^()]*\)\s*:\s*$/.test(source.slice(Math.max(0, literal.start - 200), literal.start));
  let template = isDoc ? cleandoc(literal.template) : unindent ? INDENTS[language][unindent](literal.template) : literal.template;
  // step out of the wrapping parentheses: textwrap.dedent("""...""").strip()
  let k = next;
  let open = parens;
  for (; open > 0 && (tokens[k] as Other | undefined)?.text === ")"; open--) k++;
  // ("..." if formal else "...") + b, ("..." + a) + b, "..." || other: this string is only a part of the prompt
  const after = tokens[k] as Other | undefined;
  const sameStatement = after && (language === "js" || open > 0 || !newLine(source, tokens[k - 1].end, after.start));
  if (sameStatement && (language === "python" ? /^(?:if|or|and|[+*])$/ : /^[+*?|&]$/).test(after.text) && !(after.text === "if" && wholeChoice(source, tokens, k, open))) {
    throw new CodeError(`${where}: the prompt is built with code (a string, then "${after.text}"). regressly can read a prompt written as one string; copy this one into the test file.`);
  }
  // "..."[:500] is cut, and a list on the next line of Python is a statement of its own
  if (after?.text === "[" && sameStatement) throw new CodeError(`${where}: the prompt is built with code (a string, then [...]). regressly can read a prompt written as one string; copy this one into the test file.`);
  // true once more text was added after a call: "Hi {x}. ".format(x=1) + "Bye."
  let added = false;
  for (;;) {
    const at = tokens[k] as Other | undefined;
    if (at?.text === "+" && (language === "js" || open > 0 || !newLine(source, tokens[k - 1].end, at.start))) {
      const more = joinLiterals(source, [{ ...literal, template, end: tokens[k - 1].end }, ...tokens.slice(k)], 0, where, language, open > 0);
      literal = more.literal;
      template = literal.template;
      k += more.next - 1;
      added = true;
      for (; open > 0 && (tokens[k] as Other | undefined)?.text === ")"; open--, added = false) k++;
      continue;
    }
    const percent = language === "python" && at?.text === "%" && !added && (open > 0 || !newLine(source, tokens[k - 1].end, at.start)) ? percentFormat(source, tokens, { ...literal, template }, k) : undefined;
    if (percent) {
      ({ literal } = percent);
      template = literal.template;
      k = percent.next;
      added = true;
      for (; open > 0 && (tokens[k] as Other | undefined)?.text === ")"; open--, added = false) k++;
      continue;
    }
    if (at?.text !== ".") break;
    const method = (tokens[k + 1] as Other | undefined)?.text ?? "";
    const trim = TRIMS[method];
    // "a ".strip() + " b ".strip(): the second one is for its own text only
    const close = matching(tokens, k + 2);
    if (trim && !added) template = trim(template);
    else if ((method === "replace" || method === "replaceAll") && !added) {
      const vars = [...literal.vars];
      const filled = { ...literal.filled };
      const text = replaced(template, source.slice(tokens[k + 2].end, tokens[close]?.start ?? 0), language === "python" || method === "replaceAll", vars, filled);
      if (text === undefined) {
        const error = new CodeError(`${where}: the prompt is built with code (a string, then .${method}()). regressly can read a prompt written as one string; copy this one into the test file.`);
        error.text = literal.template;
        throw error;
      }
      template = text;
      literal = { ...literal, vars, filled };
    }
    else if (method === "format" && language === "python" && !added && BY_PLACE.test(literal.plain ?? template)) {
      const places = formatPlaces(source, tokens, { ...literal, template }, k + 2);
      if (!places) throw new CodeError(`${where}: the prompt is built with code (a string with {} in it, then .format()). regressly can read a prompt written as one string; copy this one into the test file.`);
      literal = places;
      template = places.template;
    } else if (method !== "format" && !((dollars || constant) && /^(?:safe_)?substitute$/.test(method))) {
      const error = new CodeError(`${where}: the prompt is built with code (a string, then .${method}()). regressly can read a prompt written as one string; copy this one into the test file.`);
      error.text = literal.template;
      throw error;
    }
    k = close + 1;
  }
  if ((tokens[k] as Other | undefined)?.text === "%") {
    throw new CodeError(`${where}: the prompt is built with code (a string, then %). regressly can read a prompt written as one string; copy this one into the test file.`);
  }
  const prompt: CodePrompt = { name, line: lineOf(source, literal.start), template, vars: literal.vars, filled: literal.filled, inlined: constant ? constant.inlined : usedInLines, ...(returns > 1 ? { returns } : {}) };
  // the code before the prompt, without its strings: a name used inside an earlier return's text is not a local
  let before = "";
  let at = anchor.index;
  for (const t of tokens) {
    if (t.start >= literal.start) break;
    if (t.kind === "string") {
      before += source.slice(at, t.start) + " ";
      at = t.end;
    }
  }
  before += source.slice(at, literal.start);
  inline(prompt, source, path, literal.start, above ?? before, new Set([...seen, name]), imports);
  return { prompt, isFunction: isFunction || arrow };
}

/**
 * Fill in placeholders that name another prompt in the same file, or one it imports from another file of the app, e.g.
 * `${BASE_RULES}\n\n${TASK}`, so a test of a prompt built from parts sends the real parts. Only top-level constants are
 * filled in: a function's prompt depends on its arguments, and a name that is a parameter or set earlier in the function
 * (`before`) is the caller's to give.
 */
function inline(prompt: CodePrompt, source: string, path: string, at: number, before: string, seen: Set<string>, imports?: Imports): void {
  for (const v of [...prompt.vars]) {
    // ${PROMPTS.rules} is code, but code that only names a text: the text can be read
    const named = v in prompt.filled ? memberOf(prompt.filled[v]) : undefined;
    const own = named && /^(?:self|cls|this)$/.test(named.root) ? ownClass(source, named.key, at, languageOf(path)!) : undefined;
    const member = own && named ? { root: own, key: named.key } : named;
    const root = member?.root ?? v;
    const label = member ? `${member.root}.${member.key}` : v;
    if ((v in prompt.filled && !member) || seen.has(label) || (!own && new RegExp(`(?<![\\w$])${root.replace(/\$/g, "\\$")}(?![\\w$])`).test(before))) continue;
    const part = member ? memberPrompt(source, member, path, seen, imports) : (constantPrompt(source, v, path, seen, imports) ?? imported(source, v, seen, imports));
    if (!part) continue;
    delete prompt.filled[v];
    keepApart(prompt, part);
    prompt.template = prompt.template.split(`{{${v}}}`).join(part.template);
    const added = part.vars.filter((x) => !prompt.vars.includes(x));
    prompt.vars.splice(prompt.vars.indexOf(v), 1, ...added);
    for (const [k, code] of Object.entries(part.filled)) prompt.filled[k] ??= code;
    for (const n of [label, ...part.inlined]) if (!prompt.inlined.includes(n)) prompt.inlined.push(n);
  }
}

/** The text a top-level constant of this file holds, or undefined when it has none by that name that can be read. */
function constantPrompt(source: string, name: string, path: string, seen: Set<string>, imports?: Imports): CodePrompt | undefined {
  const anchor = anchorOf(source, name, languageOf(path)!);
  if (!anchor) return undefined;
  try {
    const part = read(source, name, path, seen, 1, imports);
    // an indented `x = ...` may be a local in another function, or a keyword argument in a call, and isn't what a
    // placeholder of another prompt holds
    const at = anchor.index;
    return part.isFunction || /\s/.test(source[source.lastIndexOf("\n", at - 1) + 1] ?? "") ? undefined : part.prompt;
  } catch (error) {
    if (error instanceof CodeError) return undefined;
    throw error;
  }
}

/** The text of a constant this file imports, also through a file that only passes it on (an index.ts, an __init__.py). */
function imported(source: string, name: string, seen: Set<string>, imports?: Imports): CodePrompt | undefined {
  for (const from of imports?.(source, name) ?? []) {
    if (from.name === WHOLE_FILE) continue;
    // the names seen so far belong to the other file
    const found = constantPrompt(from.source, from.name, from.path, new Set(), from.imports) ?? imported(from.source, from.name, new Set(), from.imports);
    if (found) return found;
  }
  return undefined;
}

interface Member {
  root: string;
  key: string;
}

/** The name and the field, when a placeholder's code is only that: ${PROMPTS.rules}, {Prompts.RULES}, {Prompt.RULES.value}, {PROMPTS['rules']}. */
function memberOf(shown: string): Member | undefined {
  const m = /^\$?\{\s*([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*)(?:\.value)?|\[\s*(["'])([\w$ -]+)\3\s*\])\s*\}$/.exec(shown);
  return m ? { root: m[1], key: m[2] ?? m[4] } : undefined;
}

/**
 * The class around `at`, for {self.ROLE} and ${this.role} in one of its methods, when it gives that field a value and nothing in
 * the file gives it another: no self.ROLE = ..., and no other class with a ROLE of its own, which may be one built on this.
 */
function ownClass(source: string, key: string, at: number, language: Language): string | undefined {
  const k = key.replace(/\$/g, "\\$");
  const sets = source.match(new RegExp(`(?<=^[ \\t]+(?:(?:public|private|protected|static|readonly|override|declare)[ \\t]+)*)${k}[ \\t]*(?::[^=\\n]+)?=(?!=)|\\b(?:self|cls|this)\\.${k}[ \\t]*(?::[^=\\n]+)?[-+|?]*=(?![=>])`, "gm")) ?? [];
  if (sets.length !== 1 || /^(?:self|cls|this)\./.test(sets[0])) return undefined;
  const classes = source.slice(0, at).matchAll(language === "python" ? /^class[ \t]+(\w+)/gm : /^(?:export[ \t]+)?(?:default[ \t]+)?(?:abstract[ \t]+)?class[ \t]+([\w$]+)/gm);
  const name = [...classes].at(-1)?.[1];
  const inside = name ? insideOf(source, name, language) : undefined;
  return inside?.isClass && inside.from <= at && at < inside.end ? name : undefined;
}

/** The text of a field of a top-level object (JS/TS) or class (Python), or of a constant in a file imported whole. */
function memberPrompt(source: string, member: Member, path: string, seen: Set<string>, imports?: Imports): CodePrompt | undefined {
  const { root, key } = member;
  if (fieldStart(source, root, key, languageOf(path)!) !== undefined) {
    try {
      const part = read(source, `${root}.${key}`, path, seen, 1, imports);
      return part.isFunction ? undefined : part.prompt;
    } catch (error) {
      if (error instanceof CodeError) return undefined;
      throw error;
    }
  }
  for (const from of imports?.(source, root) ?? []) {
    const found =
      from.name === WHOLE_FILE
        ? (constantPrompt(from.source, key, from.path, new Set(), from.imports) ?? imported(from.source, key, new Set(), from.imports))
        : memberPrompt(from.source, { root: from.name, key }, from.path, new Set(), from.imports);
    if (found) return found;
  }
  return undefined;
}

/** Where the inside of a top-level class, or object of a constant, called `root` starts and ends. */
const insides = { source: "", found: new Map<string, ReturnType<typeof findInside>>() };
function insideOf(source: string, root: string, language: Language): ReturnType<typeof findInside> {
  // a scan asks for the same few classes and objects again and again
  if (insides.source !== source) Object.assign(insides, { source, found: new Map() });
  const key = `${language} ${root}`;
  if (!insides.found.has(key)) insides.found.set(key, findInside(source, root, language));
  return insides.found.get(key);
}

function findInside(source: string, root: string, language: Language): { from: number; end: number; tokens: Token[]; isClass: boolean } | undefined {
  const n = root.replace(/\$/g, "\\$");
  const start =
    language === "python"
      ? [`^class[ \\t]+${n}\\b[^\\n]*:[ \\t]*(?:#[^\\n]*)?$`, `^${n}[ \\t]*(?::[^=\\n]+)?=[ \\t]*\\{`]
      : [`^(?:export[ \\t]+)?(?:const|let|var)[ \\t]+${n}\\b[^=\\n]*=\\s*(?:Object\\.freeze\\(\\s*)?\\{`, `^(?:export[ \\t]+)?(?:default[ \\t]+)?(?:abstract[ \\t]+)?class[ \\t]+${n}\\b[^{]*\\{`];
  const m = start.map((pattern) => new RegExp(pattern, "m").exec(source)).find((found) => found);
  if (!m) return undefined;
  const from = m.index + m[0].length;
  return withTokens(source, language, from, (tokens) => insideAt(source, m[0], from, tokens));
}

function insideAt(source: string, start: string, from: number, tokens: Token[]): { from: number; end: number; tokens: Token[]; isClass: boolean } {
  const isClass = /^(?:export[ \t]+)?(?:default[ \t]+)?(?:abstract[ \t]+)?class\b/.test(start);
  let depth = 0;
  for (const [i, t] of tokens.entries()) {
    if (start.endsWith("{")) {
      if (t.kind === "punct" && "{[(".includes(t.text)) depth++;
      else if (t.kind === "punct" && "}])".includes(t.text) && --depth < 0) return { from, end: t.start, tokens: tokens.slice(0, i), isClass };
    } else if (source[t.start - 1] === "\n") return { from, end: t.start, tokens: tokens.slice(0, i), isClass };
  }
  return { from, end: source.length, tokens, isClass };
}

/** Where the value of `key` starts in the top-level `const root = { key: ... }`, `root = {"key": ...}` or `class root:`. */
export function fieldStart(source: string, root: string, key: string, language: Language): number | undefined {
  const inside = insideOf(source, root, language);
  if (!inside) return undefined;
  const { tokens } = inside;
  const set = new RegExp(`^${key.replace(/\$/g, "\\$")}[ \\t]*(?::[^=\\n]+)?=(?!=)`);
  let depth = 0;
  // a class's own fields share one indent; a deeper one is a local of a method
  let indent: string | undefined;
  for (const [i, t] of tokens.entries()) {
    const before = source.slice(source.lastIndexOf("\n", t.start - 1) + 1, t.start);
    const [prev, colon, value] = [tokens[i - 1], tokens[i + 1], tokens[i + 2]] as Other[];
    if (t.kind === "punct" && "{[(".includes(t.text)) depth++;
    else if (t.kind === "punct" && "}])".includes(t.text)) depth--;
    if (depth) continue;
    if (language === "python" && t.start > inside.from && !before.trim()) indent ??= before;
    if ((t.kind === "string" ? t.template : t.text) !== key) continue;
    if (inside.isClass) {
      const m = language === "js" || before === indent ? set.exec(source.slice(t.start)) : null;
      if (m && value) return t.start + m[0].length;
      continue;
    }
    if ((language === "python" && t.kind === "word") || (prev && prev.text !== ",") || colon?.text !== ":" || !value) continue;
    // rules: RULES, is another constant, not a text
    return value.kind === "word" && /^,?$/.test((tokens[i + 3] as Other | undefined)?.text ?? "") ? undefined : colon.end;
  }
  return undefined;
}

/** Where `name` is defined, also as Root.field or Root.method: the one in that object or class, not one of the same name elsewhere. */
function definitionOf(source: string, name: string, language: Language): { index: number; isFunction: boolean } | undefined {
  const defined = namedOf(source, name, language);
  if (defined) return defined;
  const [index] = inlinePlaces(source, name, language);
  return index === undefined ? undefined : { index, isFunction: false };
}

function namedOf(source: string, name: string, language: Language): { index: number; isFunction: boolean } | undefined {
  const dot = name.indexOf(".");
  if (dot < 0) return anchorOf(source, name, language);
  const [root, key] = [name.slice(0, dot), name.slice(dot + 1)];
  const field = fieldStart(source, root, key, language);
  if (field !== undefined) return { index: field, isFunction: false };
  const inside = insideOf(source, root, language);
  if (!inside) return undefined;
  const method = anchorOf(source, key, language, inside.from, inside.end);
  return method?.isFunction ? method : undefined;
}

const BEFORE_NAME = /(?<=^[ \t]*(?:(?:export|const|let|var|async|static|public|private|protected|readonly|override|get|def|function\*?)[ \t]+)*["']?)/my;
const AFTER_NAME = /["']?[ \t]*(?:[:(]|=(?!=))/my;

const holders = { source: "", names: [] as string[] };

/** The names of a file's top-level classes and objects, in order; kept for the last file, since a scan asks for each name. */
function holdersOf(source: string, language: Language): string[] {
  if (holders.source === source) return holders.names;
  const pattern = language === "python" ? /^(?:class[ \t]+(\w+)|(\w+)[ \t]*(?::[^=\n]+)?=[ \t]*\{)/gm : /^(?:export[ \t]+)?(?:default[ \t]+)?(?:abstract[ \t]+)?(?:class[ \t]+([\w$]+)|(?:const|let|var)[ \t]+([\w$]+)\b[^=\n]*=\s*(?:Object\.freeze\(\s*)?\{)/gm;
  Object.assign(holders, { source, names: [...new Set([...source.matchAll(pattern)].map((m) => m[1] ?? m[2]))] });
  return holders.names;
}

/**
 * The places of a file that define a prompt called `name`, when there are several: ["Base.ask", "Short.ask"], or
 * ["ask", "Short.ask"] when one of them is on its own. Just [name] when there is one.
 */
export function placesOf(source: string, name: string, path: string): string[] {
  const language = languageOf(path)!;
  const defined = placesOfWord(source, name).filter((at) => {
    BEFORE_NAME.lastIndex = at;
    AFTER_NAME.lastIndex = at + name.length;
    return AFTER_NAME.test(source) && BEFORE_NAME.test(source);
  });
  if (defined.length < 2) return [name];
  const roots = holdersOf(source, language).filter((root) => namedOf(source, `${root}.${name}`, language));
  const anchor = anchorOf(source, name, language);
  // the plain name finds the first one: keep it when that one is in none of the classes and objects
  const own = anchor && !roots.some((root) => namedOf(source, `${root}.${name}`, language)!.index === anchor.index);
  return roots.length + (own ? 1 : 0) < 2 ? [name] : [...(own ? [name] : []), ...roots.map((root) => `${root}.${name}`)];
}

/** The line where `name` (or Root.name) is defined, 1 when it can't be found. */
export function definitionLine(source: string, name: string, path: string): number {
  return lineOf(source, definitionOf(source, name, languageOf(path)!)?.index ?? 0);
}

/**
 * Where the tool starts that a top-level function makes and returns: `export function searchTool(db) { return tool({...}); }`,
 * also with an arrow and a body. Undefined when `name` isn't such a function; a CodeError when it returns one in several places.
 */
export function returnedTool(source: string, name: string, path: string): number | undefined {
  const at = placesOfWord(source, name).find((place) => {
    const line = source.slice(source.lastIndexOf("\n", place - 1) + 1, place);
    if (/^(?:export[ \t]+)?(?:default[ \t]+)?(?:async[ \t]+)?function[ \t]+$/.test(line)) return true;
    return /^(?:export[ \t]+)?(?:const|let|var)[ \t]+$/.test(line) && /^[^=\n]*=\s*(?:async\s*)?(?:\(|[\w$]+\s*=>)/.test(source.slice(place + name.length, place + name.length + 300));
  });
  if (at === undefined) return undefined;
  const isFunction = /function[ \t]+$/.test(source.slice(Math.max(0, at - 20), at));
  return withTokens(source, "js", at + name.length, (tokens) => {
    const text = (n: number) => (tokens[n]?.kind === "string" ? undefined : (tokens[n] as Other | undefined)?.text);
    // the body: the first { outside parentheses; of an arrow function, the one right after =>
    let depth = 0;
    let open = -1;
    for (let i = 0; i < tokens.length && open < 0; i++) {
      const t = text(i);
      if (t === "(") depth++;
      else if (t === ")") depth--;
      else if (depth === 0 && isFunction && t === "{") open = i;
      else if (depth === 0 && !isFunction && t === "=>") {
        if (text(i + 1) !== "{") return undefined;
        open = i + 1;
      }
    }
    if (open < 0) return undefined;
    const found: number[] = [];
    let braces = 0;
    for (let i = open; i < tokens.length; i++) {
      const t = text(i);
      if (t === "{") braces++;
      else if (t === "}" && --braces === 0) break;
      else if (t === "return" && ((/^(?:tool|createTool|betaZodTool|betaTool)$/.test(text(i + 1) ?? "") && text(i + 2) === "(") || (text(i + 1) === "new" && /^Dynamic(?:Structured)?Tool$/.test(text(i + 2) ?? "")))) found.push(tokens[i + 1].start);
    }
    if (found.length > 1) throw new CodeError(`${name} in ${path} is built with code at line ${lineOf(source, found[1])} (it returns a tool in ${found.length} places), so regressly can't tell which one to read. Copy the one you need into the test file`);
    return found[0];
  });
}

/**
 * A top-level JS/TS function that only returns a value, `function pathArg(what: string) { return z.string()... }` or
 * `const pathArg = (what) => z.string()...`: the names of its parameters and where the value starts. Undefined when it
 * does more than that, or takes its parameters apart.
 */
export function helperFunction(source: string, name: string): { params: string[]; at: number } | undefined {
  const at = placesOfWord(source, name).find((place) => {
    const line = source.slice(source.lastIndexOf("\n", place - 1) + 1, place);
    if (/^(?:export[ \t]+)?function[ \t]+$/.test(line)) return true;
    return /^(?:export[ \t]+)?const[ \t]+$/.test(line) && /^\s*=\s*(?:<[^=]*>\s*)?\(/.test(source.slice(place + name.length, place + name.length + 200));
  });
  if (at === undefined) return undefined;
  const isFunction = /function[ \t]+$/.test(source.slice(Math.max(0, at - 20), at));
  return withTokens(source, "js", at + name.length, (tokens) => {
    const text = (n: number) => (tokens[n]?.kind === "string" ? undefined : (tokens[n] as Other | undefined)?.text);
    let i = 0;
    while (i < tokens.length && text(i) !== "(") i++;
    const params: string[] = [];
    let depth = 0;
    for (; i < tokens.length; i++) {
      const t = text(i);
      if (t === "(" || t === "[" || t === "{" || t === "<") depth++;
      else if (t === ")" || t === "]" || t === "}" || t === ">") depth--;
      if (depth === 0) break;
      // a parameter's name stands after the ( or a comma
      if (depth === 1 && (t === "(" || t === ",") && text(i + 1) !== ")") {
        const param = text(i + 1);
        if (!param || !/^[A-Za-z_$][\w$]*$/.test(param)) return undefined;
        params.push(param);
      }
    }
    // what stands between the ) and the value: a return type, and { return or =>
    const mark = isFunction ? "{" : "=>";
    for (i++; i < tokens.length && text(i) !== mark; i++) if (text(i) === ";" || text(i) === undefined) return undefined;
    if (isFunction || text(i + 1) === "{") {
      if (!isFunction) i++;
      if (text(i + 1) !== "return") return undefined;
      i++;
    }
    return tokens[i + 1] && { params, at: tokens[i + 1].start };
  });
}

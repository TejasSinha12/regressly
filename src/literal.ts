import { CodeError, languageOf, unescape, type Language } from "./code.js";

/**
 * Read plain data that an app keeps in its code, such as the tools it gives the model:
 *
 *   tools: { file: ../app/tools.py, name: TOOLS }
 *
 * `name` is a top-level constant whose value is a list or map written out in full: strings, numbers, true/false/null
 * (True/False/None in Python), lists and maps, in Python or JS/TS. Strings next to each other (or joined with + in
 * JS) are joined. Anything that runs code (a function call, a variable, an f-string or ${...}) is refused with the
 * line it is on, rather than guessed.
 */

export interface CodeData {
  value: unknown;
  line: number;
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

/** Where the constant's value starts: `NAME = ...` in Python, `const NAME = ...` in JS/TS, at the start of a line. */
function valueStart(source: string, name: string, language: Language): number | undefined {
  const escaped = name.replace(/\$/g, "\\$");
  const pattern =
    language === "python"
      ? new RegExp(`^${escaped}[ \\t]*(?::[^=\\n]+)?=(?!=)[ \\t]*`, "m")
      : new RegExp(`^(?:export[ \\t]+)?(?:const|let|var)[ \\t]+${escaped}\\b[^=\\n]*=(?!=)[ \\t]*`, "m");
  const m = pattern.exec(source);
  return m ? m.index + m[0].length : undefined;
}

export function extractData(source: string, name: string, path: string): CodeData {
  const language = languageOf(path);
  if (!language) throw new CodeError(`${path} is not Python or JS/TS code`);
  const start = valueStart(source, name, language);
  if (start === undefined) throw new CodeError(`${path} has no top-level constant called ${name}`);
  let i = start;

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
    if (prefix.includes("f") && /\{(?!\{)/.test(body.replace(/\{\{|\}\}/g, ""))) fail(from, "an f-string that fills in code");
    if (quote === "`" && /(^|[^\\])\$\{/.test(body)) fail(from, "a template that fills in code");
    i = j + quote.length;
    let text = unescape(body, prefix.includes("r"));
    if (prefix.includes("f")) text = text.replace(/\{\{/g, "{").replace(/\}\}/g, "}");
    return text;
  }

  /** Strings next to each other ("a" "b", or "a" + "b" in JS) are one string. */
  function joinedString(): string | undefined {
    let text = stringAt();
    if (text === undefined) return undefined;
    for (;;) {
      const before = i;
      skip();
      if (language === "js" && source[i] === "+") {
        i++;
        skip();
      }
      const more = stringAt();
      if (more === undefined) {
        i = before;
        return text;
      }
      text += more;
    }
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
    if (c === "[" || (language === "python" && c === "(")) return list(c === "[" ? "]" : ")");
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
    if (source.startsWith("...", i) || (language === "python" && source[i] === "*")) return fail(at, "items spread in from elsewhere");
    return fail(at, word ? `"${word}" is a name, not a value` : "not a plain value");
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
      out.push(value());
      skip();
      if (source[i] === ",") i++;
      else if (source[i] !== close) fail(i, "expected , or " + close);
    }
  }

  function map(): Record<string, unknown> {
    i++;
    const out: Record<string, unknown> = {};
    for (;;) {
      skip();
      if (source[i] === "}") {
        i++;
        return out;
      }
      const at = i;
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
      if (source[i] !== ":") fail(i, language === "js" && /[,}]/.test(source[i]) ? "a shorthand key that names a variable" : "expected :");
      i++;
      out[key as string] = value();
      skip();
      if (source[i] === ",") i++;
      else if (source[i] !== "}") fail(i, "expected , or }");
    }
  }

  const result = value();
  return { value: result, line: lineOf(source, start) };
}

import { tokenize, type Language, type Token } from "./code.js";

/**
 * Prompts written where they are used, inside a function, and not kept in a constant of their own:
 *
 *   def plan(self, task):
 *       return client.chat.completions.create(messages=[{"role": "system", "content": "You are a planner."}])
 *
 *   export async function title(text) { return generateText({ model, system: `You write titles.`, prompt: text }); }
 *
 * They are called by the function and what they are given as: plan.system, title.system.
 */
export interface InlinePrompt {
  /** The function (or method) they stand in, undefined at the top level of the file. */
  root?: string;
  /** The key, keyword or variable, or the role of a message: system, user. */
  key: string;
  /** Where the value starts. */
  at: number;
}

type Other = Exclude<Token, { kind: "string" }>;
interface Body {
  name: string;
  from: number;
  to: number;
}

const text = (t: Token | undefined) => (t && t.kind !== "string" ? t.text : undefined);
const ROLES = new Set(["system", "user", "developer", "assistant"]);
const NOT_METHODS = new Set(["if", "for", "while", "switch", "catch", "function", "return", "await", "new", "typeof", "with", "super"]);

/** The functions and methods of a file, with the tokens of their bodies. */
function bodies(source: string, tokens: Token[], language: Language): Body[] {
  const found: Body[] = [];
  const close = (open: number) => {
    let depth = 0;
    for (let i = open; i < tokens.length; i++) {
      const t = text(tokens[i]);
      if (t === "(" || t === "[" || t === "{") depth++;
      else if ((t === ")" || t === "]" || t === "}") && --depth === 0) return i;
    }
    return tokens.length;
  };
  const column = (t: Token) => t.start - (source.lastIndexOf("\n", t.start - 1) + 1);
  const startsLine = (t: Token) => !source.slice(source.lastIndexOf("\n", t.start - 1) + 1, t.start).trim();
  for (let i = 0; i < tokens.length; i++) {
    const name = text(tokens[i + 1]);
    if (language === "python") {
      if (text(tokens[i]) !== "def" || !name || text(tokens[i + 2]) !== "(") continue;
      const line = text(tokens[i - 1]) === "async" ? tokens[i - 1] : tokens[i];
      const from = close(i + 2) + 1;
      let depth = 0;
      let to = from;
      for (; to < tokens.length; to++) {
        const t = tokens[to];
        // it ends at the first line that isn't indented deeper than its def
        if (depth === 0 && startsLine(t) && column(t) <= column(line)) break;
        if ("([{".includes(text(t) ?? "x")) depth++;
        else if (")]}".includes(text(t) ?? "x")) depth--;
      }
      found.push({ name, from, to });
      continue;
    }
    // function name(...) {, name(...) { of a class or object, const name = (...) => {
    const word = tokens[i].kind === "word" ? text(tokens[i])! : "";
    if (!word || NOT_METHODS.has(word) || text(tokens[i - 1]) === ".") continue;
    let open: number;
    if (text(tokens[i + 1]) === "(" || text(tokens[i + 1]) === "<") {
      if (text(tokens[i - 1]) !== "function" && text(tokens[i - 1]) !== "*" && !startsLine(tokens[i]) && !/^(?:async|static|public|private|protected)$/.test(text(tokens[i - 1]) ?? "")) continue;
      open = i + 1;
      while (open < tokens.length && text(tokens[open]) !== "(") open++;
    } else {
      if (!/^(?:const|let|var)$/.test(text(tokens[i - 1]) ?? "")) continue;
      let k = i + 1;
      while (k < tokens.length && k < i + 40 && text(tokens[k]) !== "=" && text(tokens[k]) !== ";") k++;
      if (text(tokens[k]) !== "=") continue;
      if (text(tokens[k + 1]) === "async") k++;
      if (text(tokens[k + 1]) !== "(") continue;
      open = k + 1;
      const after = close(open) + 1;
      if (text(tokens[after]) !== "=>" && text(tokens[after]) !== ":") continue;
    }
    let from = close(open) + 1;
    // a return type may stand before the body
    for (let n = 0; n < 40 && from < tokens.length && text(tokens[from]) !== "{"; n++, from++) if ([";", ",", ")"].includes(text(tokens[from]) ?? "")) break;
    if (text(tokens[from]) !== "{") continue;
    found.push({ name: word, from, to: close(from) });
  }
  return found;
}

const files = { source: "", found: [] as InlinePrompt[] };

/** Every place inside a file's functions (or calls at its top level) that gives a text to a key, a keyword or a message. */
export function inlinePrompts(source: string, language: Language): InlinePrompt[] {
  if (files.source === source) return files.found;
  const found: InlinePrompt[] = [];
  const tokens = tokenize(source, language);
  const functions = bodies(source, tokens, language);
  // the innermost function around a token: they are in the order they start in
  const around = (n: number) => functions.filter((f) => f.from <= n && n < f.to).at(-1)?.name;
  const word = (t: Token | undefined) => (t?.kind === "string" ? (t.vars.length ? undefined : t.template) : t?.kind === "word" ? t.text : undefined);
  // the text may stand in brackets: "content": ("You are " "a planner.")
  const isText = (n: number) => {
    while (text(tokens[n]) === "(") n++;
    return tokens[n]?.kind === "string";
  };
  for (let i = 0; i + 2 < tokens.length; i++) {
    const key = word(tokens[i]);
    const mark = text(tokens[i + 1]);
    if (!key || !/^[A-Za-z_$][\w$]*$/.test(key)) continue;
    let value = i + 2;
    if (mark === ":") {
      // prompt: str = "...", in Python and TypeScript
      if (tokens[i].kind === "word" && text(tokens[i + 3]) === "=") value = i + 4;
      // class Planner: """...""", and on ? prompt : "..." in JS, give nothing to a key
      else if (tokens[i].kind === "word" && (language === "python" || !/^[{,]$/.test(text(tokens[i - 1]) ?? ""))) continue;
    } else if (mark !== "=" || tokens[i].kind === "string") continue;
    if (!isText(value)) continue;
    const root = around(i);
    // { role: "system", content: "..." }, also with "as const" after the role
    if (key === "content") {
      let back = i - 1;
      while (back > i - 4 && /^(?:,|as|const)$/.test(text(tokens[back]) ?? "")) back--;
      const role = word(tokens[back]);
      if (role && ROLES.has(role) && word(tokens[back - 2]) === "role") {
        found.push({ root, key: role, at: tokens[value].start });
        continue;
      }
    }
    found.push({ root, key, at: tokens[value].start });
  }
  Object.assign(files, { source, found });
  return found;
}

/** Where the text called `name` stands: plan.system inside the function plan, or system at the top level of the file. */
export function inlinePrompt(source: string, name: string, language: Language): number | undefined {
  const dot = name.lastIndexOf(".");
  const [root, key] = dot < 0 ? [undefined, name] : [name.slice(0, dot), name.slice(dot + 1)];
  if (!new RegExp(`\\b${key.replace(/\$/g, "\\$")}\\b`).test(source)) return undefined;
  return inlinePrompts(source, language).find((p) => p.root === root && p.key === key)?.at;
}

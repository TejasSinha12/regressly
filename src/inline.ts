import { isJoined, tokenize, type Language, type Token } from "./code.js";

/**
 * Prompts written where they are used, inside a function, and not kept in a constant of their own:
 *
 *   def plan(self, task):
 *       return client.chat.completions.create(messages=[{"role": "system", "content": "You are a planner."}])
 *
 *   export async function title(text) { return generateText({ model, system: `You write titles.`, prompt: text }); }
 *
 *   triage = Agent(name="Triage", instructions="You send the customer to the right agent.")
 *
 *   class Polish(dspy.Signature):
 *       """You are an editor. Remove what the article says twice."""
 *
 * They are called by the function, or the constant they belong to, and what they are given as: plan.system,
 * title.system, triage.instructions. The docstring of a DSPy signature, its instructions, is called by the class.
 */
export interface InlinePrompt {
  /** The function, method or top-level constant they stand in; undefined in a call at the top level of the file. */
  root?: string;
  /** The key, keyword or variable, or the role of a message: system, user. */
  key: string;
  /** Where the value starts. */
  at: number;
  /** Where its text starts: after the brackets it may stand in. */
  text: number;
  /** The docstring of a DSPy signature. */
  doc?: true;
}

type Other = Exclude<Token, { kind: "string" }>;
interface Body {
  name: string;
  from: number;
  to: number;
}

const text = (t: Token | undefined) => (t && t.kind !== "string" ? t.text : undefined);
const ROLES = new Set(["system", "user", "developer", "assistant"]);
/** Who LangChain says a message is from, and the role that is. */
const SPEAKERS: Record<string, string> = { system: "system", human: "user", user: "user", ai: "assistant", assistant: "assistant" };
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

/** The top-level constants of a file, with the tokens of their values. */
function constants(source: string, tokens: Token[], language: Language): Body[] {
  const found: Body[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = text(tokens[i]);
    if (t === "(" || t === "[" || t === "{") depth++;
    else if (t === ")" || t === "]" || t === "}") depth--;
    const start = tokens[i].start;
    if (depth !== 0 || (start > 0 && source[start - 1] !== "\n")) continue;
    // a new statement ends the constant before it
    if (found.length && found.at(-1)!.to === tokens.length) found.at(-1)!.to = i;
    let k = i;
    if (language === "js") {
      if (text(tokens[k]) === "export") k++;
      if (!/^(?:const|let|var)$/.test(text(tokens[k]) ?? "")) continue;
      k++;
    }
    const name = text(tokens[k]);
    if (tokens[k]?.kind === "word" && /^[=:]$/.test(text(tokens[k + 1]) ?? "")) found.push({ name: name!, from: k + 2, to: tokens.length });
  }
  return found;
}

const files = { source: "", found: [] as InlinePrompt[] };

/** Every place inside a file's functions (or calls at its top level) that gives a text to a key, a keyword or a message. */
export function inlinePrompts(source: string, language: Language): InlinePrompt[] {
  if (files.source === source) return files.found;
  const found: InlinePrompt[] = [];
  const tokens = tokenize(source, language);
  const functions = [...constants(source, tokens, language), ...bodies(source, tokens, language)];
  // the innermost one around a token: functions come after constants, in the order they start in
  const around = (n: number) => functions.filter((f) => f.from <= n && n < f.to).at(-1)?.name;
  const word = (t: Token | undefined) => (t?.kind === "string" ? (t.vars.length ? undefined : t.template) : t?.kind === "word" ? t.text : undefined);
  // the text may stand in brackets: "content": ("You are " "a planner.")
  const textAt = (n: number) => {
    while (text(tokens[n]) === "(") n++;
    return tokens[n]?.kind === "string" || (language === "js" && text(tokens[n]) === "[" && isJoined(tokens, n)) ? tokens[n].start : undefined;
  };
  // the role of the message whose content starts at token `i`
  const roleBefore = (i: number) => {
    let back = i - 1;
    while (back > i - 4 && /^(?:,|as|const)$/.test(text(tokens[back]) ?? "")) back--;
    const role = word(tokens[back]);
    return role && ROLES.has(role) && word(tokens[back - 2]) === "role" ? role : undefined;
  };
  // the key of the list of blocks that the "text" at token `i` is in, or the role when that is the content of a message
  const blockOwner = (i: number) => {
    let at = i - 1;
    for (let depth = 0; at >= 0 && at > i - 2000; at--) {
      const t = text(tokens[at]);
      if (t === "[" && depth === -1) break;
      if (t === "}" || t === ")" || t === "]") depth++;
      else if (t === "{" || t === "(" || t === "[") depth--;
      // the block itself is open, and nothing around it but the list
      if (depth < -1) return undefined;
    }
    const block = tokens.slice(at + 1, i + 40).findIndex((t, n, all) => word(t) === "type" && text(all[n + 1]) === ":" && word(all[n + 2]) === "text");
    const named = word(tokens[at - 2]);
    if (text(tokens[at]) !== "[" || block < 0 || !/^[:=]$/.test(text(tokens[at - 1]) ?? "") || !named) return undefined;
    return named === "content" ? roleBefore(at - 2) : named === "system" ? named : undefined;
  };
  for (let i = 0; i + 2 < tokens.length; i++) {
    if (text(tokens[i - 1]) === "class") {
      // class Polish(dspy.Signature): """..."""
      const from = text(tokens[i + 2]) === "dspy" ? i + 4 : i + 2;
      const at = tokens[from + 3];
      if (language === "python" && /^Signature$/.test(text(tokens[from]) ?? "") && text(tokens[from + 1]) === ")" && at?.kind === "string") found.push({ key: text(tokens[i])!, at: at.start, text: at.start, doc: true });
      continue;
    }
    const key = word(tokens[i]);
    const mark = text(tokens[i + 1]);
    // LangChain's ("system", "You are a planner.") in Python, and ["system", "You are a planner."] in JS
    if (tokens[i].kind === "string" && mark === "," && text(tokens[i - 1]) === (language === "python" ? "(" : "[") && /^[[,(]$/.test(text(tokens[i - 2]) ?? "") && Object.hasOwn(SPEAKERS, key ?? "")) {
      const start = textAt(i + 2);
      if (start !== undefined) found.push({ root: around(i), key: SPEAKERS[key!], at: tokens[i + 2].start, text: start });
      continue;
    }
    if (!key || !/^[A-Za-z_$][\w$]*$/.test(key)) continue;
    let value = i + 2;
    if (mark === ":") {
      // prompt: str = "...", in Python and TypeScript
      if (tokens[i].kind === "word" && text(tokens[i + 3]) === "=") value = i + 4;
      // class Planner: """...""", and on ? prompt : "..." in JS, give nothing to a key
      else if (tokens[i].kind === "word" && (language === "python" || !/^[{,]$/.test(text(tokens[i - 1]) ?? ""))) continue;
    } else if (mark !== "=" || tokens[i].kind === "string") continue;
    const start = textAt(value);
    if (start === undefined) continue;
    const root = around(i);
    // system: [{ type: "text", text: "You are ..." }], as Claude takes it to cache the prompt: the text is the system prompt
    const owner = key === "text" ? blockOwner(i) : undefined;
    if (owner !== undefined) {
      found.push({ root, key: owner, at: tokens[value].start, text: start });
      continue;
    }
    // { role: "system", content: "..." }, also with "as const" after the role
    const role = key === "content" ? roleBefore(i) : undefined;
    if (role) {
      found.push({ root, key: role, at: tokens[value].start, text: start });
      continue;
    }
    found.push({ root, key, at: tokens[value].start, text: start });
  }
  Object.assign(files, { source, found });
  return found;
}

/** Where the texts called `name` stand: plan.system inside the function plan, or system at the top level of the file. */
export function inlinePlaces(source: string, name: string, language: Language): number[] {
  const dot = name.lastIndexOf(".");
  const [root, key] = dot < 0 ? [undefined, name] : [name.slice(0, dot), name.slice(dot + 1)];
  const written = [key, ...Object.keys(SPEAKERS).filter((word) => SPEAKERS[word] === key)].map((word) => word.replace(/\$/g, "\\$"));
  if (!new RegExp(`\\b(?:${written.join("|")})\\b`).test(source)) return [];
  return inlinePrompts(source, language).filter((p) => p.root === root && p.key === key).map((p) => p.at);
}

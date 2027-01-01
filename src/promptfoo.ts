import { basename, dirname, extname, relative, resolve, sep } from "node:path";
import { parse, stringify } from "yaml";
import { yamlProblem } from "./yaml-error.js";
import { parseCheck } from "./checks.js";
import { CodeError, extractPrompt } from "./code.js";
import { parseCsv } from "./dataset.js";
import { TO_FILL } from "./starter.js";

/** One regressly test file made from a promptfoo config: one per prompt. */
export interface Imported {
  name: string;
  text: string;
  /** What regressly has no equal for, in plain words. It is also written at the top of the file. */
  left: string[];
}

export class ImportError extends Error {}

type Dict = Record<string, unknown>;
type Spec = Record<string, unknown>;
const isMap = (v: unknown): v is Dict => !!v && typeof v === "object" && !Array.isArray(v);
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const textOf = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));

const PROVIDERS: Record<string, string> = { anthropic: "anthropic", openai: "openai", azure: "azure", azureopenai: "azure", google: "gemini", groq: "groq", mistral: "mistral", deepseek: "deepseek", xai: "xai", togetherai: "together", openrouter: "openrouter", cerebras: "cerebras", fireworks: "fireworks", perplexity: "perplexity", ollama: "ollama" };

/** "anthropic:messages:claude-haiku-5-5" is "anthropic:claude-haiku-5-5" here. */
function modelOf(id: string): string | undefined {
  const [kind, ...rest] = id.split(":");
  if (id === "echo") return id;
  if (kind === "bedrock") {
    // which of Bedrock's APIs is asked makes no difference to the answer. Every model id has a dot: kb:, video: and others aren't models
    const model = /^(?:converse:|runtime:chat:)?((?!arn:)[a-z0-9-]+\.[\w.:-]+)$/.exec(rest.join(":"))?.[1];
    return model && `bedrock:${model}`;
  }
  if (kind === "vertex") {
    const model = /^(?:chat:)?((claude|gemini)-[\w.@-]+)$/.exec(rest.join(":"));
    return model ? `${model[2] === "claude" ? "vertex" : "gemini"}:${model[1]}` : undefined;
  }
  if (["messages", "chat", "responses"].includes(rest[0]) && rest.length > 1) rest.shift();
  else if (["completion", "embedding", "embeddings", "image", "realtime", "assistant", "moderation"].includes(rest[0])) return undefined;
  return Object.hasOwn(PROVIDERS, kind) && rest[0] ? `${PROVIDERS[kind]}:${rest.join(":")}` : undefined;
}

/** What to know before a run about a model whose cloud is asked in another way here. */
function cloudNote(id: string, model: string): string | undefined {
  if (model.startsWith("bedrock:") && !model.includes("anthropic.")) return "regressly asks it through Bedrock's Chat Completions API with AWS_BEARER_TOKEN_BEDROCK; check in its model card that Bedrock offers it there";
  return id.startsWith("vertex:") && model.startsWith("gemini:") ? "regressly asks Gemini through Google's Gemini API, with GEMINI_API_KEY, not through Vertex AI" : undefined;
}

/** A word as a shell reads it: in quotes when it has more than letters, digits and what paths use. */
const shellWord = (text: string) => (/^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`);

/**
 * promptfoo's `exec: python chain.py` runs in the config's folder and gets the prompt as its first argument. Here the prompt is
 * the standard input, so the shell hands it on as the argument.
 */
function commandOf(id: string, home: string): string | undefined {
  const command = /^exec:\s*(\S[\s\S]*)$/.exec(id)?.[1].trim();
  return command && `exec:${home ? `cd ${shellWord(home)} && ` : ""}${command} "$(cat)"`;
}

/** contains-any in a CSV cell: comma-separated, with quotes around a text that has a comma. */
const commaList = (text: string) => (parseCsv(text.replace(/,\s+(?=")/g, ","))[0]?.cells ?? []).map((c) => c.trim()).filter(Boolean);

/** An __expected cell, "contains: x" or "similar(0.8): x". Without a type it is the whole answer. */
export function expectedCell(cell: string): Dict {
  const m = /^(not-)?([a-z][a-z0-9-]*)(?:\((\d+(?:\.\d+)?)\))?(?::([\s\S]*))?$/.exec(cell.trim());
  const alone = m && m[4] === undefined;
  const known = m && (KNOWN.has(m[2]) || /^(?:fn|grade|javascript|python|file)$/.test(m[2]));
  if (!m || !known || (alone && !/^(?:is|contains)-json$|^is-/.test(m[2]))) return { type: "equals", value: cell };
  const type = m[2] === "grade" ? "llm-rubric" : m[2] === "fn" ? "javascript" : m[2];
  return { type: (m[1] ?? "") + type, ...(m[4] !== undefined ? { value: m[4].trim() } : {}), ...(m[3] ? { threshold: Number(m[3]) } : {}) };
}

const KNOWN = new Set(
  "equals contains icontains contains-any contains-all icontains-any icontains-all regex starts-with is-json contains-json is-html contains-html is-xml contains-xml is-sql contains-sql is-refusal cost latency levenshtein word-count similar llm-rubric factuality rouge-n bleu classifier g-eval answer-relevance".split(" "),
);

/** One promptfoo assertion as regressly checks, or why it can't be one. */
export function checksOf(assertion: Dict): { checks: Spec[] } | { left: string } {
  const type = String(assertion.type ?? "");
  const { value, threshold } = assertion;
  const left = (why: string) => ({ left: `${type || "an assertion without a type"}: ${why}` });
  if (typeof value === "string" && /^file:\/\//.test(value)) return left(/^(?:python|javascript|ruby)$/.test(type) ? `it runs code, ${value.slice(7)}; a run check can do that` : `its value is in ${value.slice(7)}`);
  if (assertion.transform) return left("it checks a changed answer (transform)");
  if (/^(?:not-)?trajectory:|tools?-call|function-call/.test(type)) return toolChecks(type, value) ?? left(TOOL_LEFT[type.replace(/^not-/, "")] ?? "tool-call, no-tool-call, tool-order and max-tool-calls check the calls of tools");
  const not = type.startsWith("not-");
  const kind = not ? type.slice(4) : type;
  if (value === undefined && !/^(?:is-json|cost|latency)$/.test(kind)) return left("it has no value");
  const many = () => (typeof value === "string" ? commaList(value) : listOf(value).map(textOf));
  if (not) {
    switch (kind) {
      case "contains":
      case "icontains":
        return { checks: [{ [`not-${kind}`]: textOf(value) }] };
      case "contains-any":
      case "icontains-any":
        return { checks: [{ [`not-${kind.replace("-any", "")}`]: many() }] };
      case "regex":
        return { checks: [{ "not-regex": textOf(value) }] };
      case "starts-with":
        return { checks: [{ "not-starts-with": textOf(value) }] };
      default:
        return left("regressly has no such check");
    }
  }
  switch (kind) {
    case "equals":
      return isMap(value) || Array.isArray(value) ? left("it compares a JSON value; json-field checks its fields") : { checks: [{ equals: textOf(value) }] };
    case "contains":
    case "icontains":
    case "regex":
    case "starts-with":
      return { checks: [{ [kind]: textOf(value) }] };
    case "contains-any":
    case "contains-all":
    case "icontains-any":
    case "icontains-all":
      return { checks: [{ [kind]: many() }] };
    case "is-json":
      if (value === false) return left("it can never pass");
      return { checks: [isMap(value) ? { "json-schema": value } : { json: true }] };
    case "cost":
      return typeof threshold === "number" ? { checks: [{ "max-cost": threshold }] } : left("it has no threshold");
    case "latency":
      return typeof threshold === "number" ? { checks: [{ "max-ms": threshold }] } : left("it has no threshold");
    case "word-count":
      if (typeof value === "number") return { checks: [{ "min-words": value }, { "max-words": value }] };
      if (!isMap(value)) return left("its value isn't a number");
      return { checks: [...(typeof value.min === "number" ? [{ "min-words": value.min }] : []), ...(typeof value.max === "number" ? [{ "max-words": value.max }] : [])] };
    case "llm-rubric":
      return { checks: [{ judge: textOf(value) }] };
    case "g-eval":
      // its value is what to grade the answer on; a list is graded point by point
      return listOf(value).every((v) => typeof v === "string") ? { checks: listOf(value).map((v) => ({ judge: v })) } : left("its value isn't text");
    case "factuality":
      return { checks: [{ judge: `The answer says nothing that contradicts this, which is true: ${textOf(value)}` }] };
    case "similar":
      return left("it compares meaning with an embedding model; similar-to compares words, and judge asks a model");
    case "javascript":
    case "python": {
      const same = typeof value === "string" && threshold === undefined ? codeChecks(value) : undefined;
      if (same) return { checks: same };
      return left("it runs code; a run check can do that");
    }
    case "ruby":
    case "webhook":
      return left("it runs code; a run check can do that");
    default:
      return left("regressly has no such check");
  }
}

const QUOTED = String.raw`'(?:[^'\\\n]|\\['"\\])*'|"(?:[^"\\\n]|\\['"\\])*"`;
/** output.includes("x") and 'x' in output, in any case when the output is lowercased first. */
const HAS = new RegExp(String.raw`^(?:(!\s*)?output(\.toLowerCase\(\))?\.includes\(\s*(${QUOTED})\s*\)|(${QUOTED}) (not )?in output(\.lower\(\))?)$`);
const SIZE = /^(?:output(?:\.trim\(\))?\.length|len\(output(?:\.strip\(\))?\))\s*(>=|<=|>|<)\s*(\d+)$/;
const START = new RegExp(String.raw`^output(?:\.trim\(\)|\.strip\(\))?\.(?:startsWith|startswith)\(\s*(${QUOTED})\s*\)$`);

/** The parts of an expression between an operator, but not inside quotes or brackets. */
function splitAt(code: string, operator: RegExp): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (const m of code.matchAll(new RegExp(`${QUOTED}|[([{]|[)\\]}]|${operator.source}`, "g"))) {
    if (/^[([{]$/.test(m[0])) depth++;
    else if (/^[)\]}]$/.test(m[0])) depth--;
    else if (!/^["']/.test(m[0]) && !depth) {
      out.push(code.slice(from, m.index).trim());
      from = m.index + m[0].length;
    }
  }
  return [...out, code.slice(from).trim()];
}

/**
 * The checks that a line of code stands for, when it only looks for texts in the answer or at its length, as many do:
 * output.length < 500 && output.includes("refund"). Undefined when any part of it does more, since half a check would mislead.
 */
export function codeChecks(code: string): Spec[] | undefined {
  const line = code.trim().replace(/^return\b/, "").replace(/;$/, "").trim();
  const out: Spec[] = [];
  for (const part of splitAt(line, /&&|\band\b/)) {
    const either = splitAt(/^\(.*\)$/.test(part) && splitAt(part.slice(1, -1), /\)/).length === 1 ? part.slice(1, -1).trim() : part, /\|\||\bor\b/);
    const found = either.map((e) => {
      const m = HAS.exec(e);
      if (!m) return undefined;
      const text = (m[3] ?? m[4]).slice(1, -1).replace(/\\(.)/g, "$1");
      const anyCase = !!(m[2] ?? m[6]);
      // a capital can't be found in a text without any
      return !text || (anyCase && text !== text.toLowerCase()) ? undefined : { text, anyCase, not: !!(m[1] ?? m[5]) };
    });
    const [one] = found;
    if (one && found.every((f) => f && f.anyCase === one.anyCase && (found.length === 1 || !f.not))) {
      const check = one.anyCase ? "icontains" : "contains";
      out.push(found.length === 1 ? { [`${one.not ? "not-" : ""}${check}`]: one.text } : { [`${check}-any`]: found.map((f) => f!.text) });
      continue;
    }
    if (either.length > 1) return undefined;
    const size = SIZE.exec(part);
    const start = START.exec(part)?.[1].slice(1, -1).replace(/\\(.)/g, "$1");
    if (size) {
      const n = Number(size[2]) + (size[1] === ">" ? 1 : size[1] === "<" ? -1 : 0);
      if (n < 1) return undefined;
      out.push({ [size[1].startsWith(">") ? "min-chars" : "max-chars"]: n });
    } else if (start) out.push({ "starts-with": start });
    // an answer is always text here
    else if (!/^typeof output === ["']string["']$/.test(part)) return undefined;
  }
  return out.length ? out : undefined;
}

const TOOL_LEFT: Record<string, string> = {
  "is-valid-openai-tools-call": "valid-tool-calls is close to it: it also passes when the model calls no tool",
  "is-valid-openai-function-call": "valid-tool-calls is close to it: it also passes when the model calls no tool",
  "trajectory:tool-sequence": "tool-order is close to it: it looks at the first call of each tool, and two calls made at once don't pass",
  "trajectory:tool-args-match": "tool-call checks the arguments it names, each as a whole; write the match with regex, icontains, min or max",
};

/** promptfoo's assertions about called tools, those that mean the same here. */
function toolChecks(type: string, value: unknown): { checks: Spec[] } | undefined {
  // a pattern with * stands for several tools
  const tool = (v: unknown) => (typeof v === "string" && /^[\w.-]+$/.test(v) ? v : undefined);
  if (type === "not-trajectory:tool-used") return tool(value) ? { checks: [{ "no-tool-call": value }] } : undefined;
  if (type === "trajectory:tool-used") {
    if (!isMap(value)) return listOf(value).length && listOf(value).every(tool) ? { checks: listOf(value).map((name) => ({ "tool-call": name })) } : undefined;
    const { pattern, name = pattern, min = 1, max } = value;
    if (!tool(name)) return undefined;
    if (max === 0) return { checks: [{ "no-tool-call": name }] };
    if (min === 1 && max === undefined) return { checks: [{ "tool-call": name }] };
    return min === max ? { checks: [{ "tool-call": { name, times: min } }] } : undefined;
  }
  if (type === "trajectory:tool-args-match" && isMap(value)) {
    const { pattern, name = pattern, args, arguments: payload = args, mode = "partial", ...rest } = value;
    // a map inside the arguments may have more keys there, and must be the same here
    if (!tool(name) || !isMap(payload) || mode !== "partial" || Object.keys(rest).length || Object.values(payload).some((v) => v !== null && typeof v === "object")) return undefined;
    return { checks: [{ "tool-call": { name, args: payload } }] };
  }
  if (type === "trajectory:step-count" && isMap(value) && value.type === "tool" && typeof value.max === "number" && Object.keys(value).length === 2) return { checks: [{ "max-tool-calls": value.max }] };
  return undefined;
}

/** A provider's tools as a test file has them, or undefined for a kind regressly doesn't take: tools the provider runs itself, or in Google's shape. */
function toolsFrom(value: unknown, refTo: (path: string) => string): unknown {
  if (typeof value === "string") return /^file:\/\/[^{}*]+\.(?:json|ya?ml)$/.test(value) ? { file: refTo(value.slice(7)) } : undefined;
  const known = (t: unknown) => isMap(t) && !templated(t) && (t.type === "function" || t.type === undefined || t.type === "custom") && (typeof t.name === "string" || (isMap(t.function) && typeof t.function.name === "string"));
  return Array.isArray(value) && value.length && value.every(known) ? value : undefined;
}

/** response_format (OpenAI) or output_format (Claude) as an output-schema. */
function schemaFrom(value: unknown, refTo: (path: string) => string): unknown {
  if (typeof value === "string") return /^file:\/\/[^{}*]+\.(?:json|ya?ml)$/.test(value) ? { file: refTo(value.slice(7)) } : undefined;
  // the flat shape is strict, as a schema in a file of its own is here
  if (isMap(value) && value.type === "json_schema" && value.json_schema === undefined && value.strict !== false && typeof value.schema === "string") return schemaFrom(value.schema, refTo);
  if (!isMap(value) || value.type !== "json_schema" || /file:\/\/|\{\{/.test(JSON.stringify(value))) return undefined;
  return isMap(isMap(value.json_schema) ? value.json_schema.schema : value.schema) ? value : undefined;
}

interface Prompt {
  name: string;
  /** The settings that hold it: prompt, system, history. */
  spec: Dict;
  left: string[];
  /** For a prompt function: the promptfoo var each of its placeholders is filled from, when they have other names. */
  from?: Record<string, string>;
  /** The vars that hold an image or a PDF: the prompt sends it as a file, so the var is its path. */
  files?: string[];
  /** The prompt sends the tests before it as a chat, through promptfoo's _conversation: each test is the next message. */
  chat?: true;
}

/** The loop that puts the earlier tests of a conversation into a chat prompt, as promptfoo's documentation writes it. */
const CONVERSATION = /\{%-?\s*for\s+(\w+)\s+in\s+_conversation\s*-?%\}([\s\S]*?)\{%-?\s*endfor\s*-?%\}/;

/** A chat prompt without that loop, when all it does is repeat what was said. */
function withoutConversation(text: string): string | undefined {
  const loop = CONVERSATION.exec(text);
  if (!loop) return undefined;
  const [whole, turn, body] = loop;
  // the user's message is .input, or the last one of .prompt
  const said = (what: string) => new RegExp(`\\{\\{-?\\s*${turn}\\.${what}[^{}]*\\}\\}`);
  const roles = [...body.matchAll(/role["']?\s*:\s*["']?(\w+)/g)].map((m) => m[1]).join();
  const rest = text.replace(whole, "");
  return roles === "user,assistant" && said(`(?:input\\b|prompt\\s*\\[\\s*${turn}\\.prompt\\.length\\s*-\\s*1\\s*\\]\\.content\\b)`).test(body) && said("output\\b").test(body) && !/_conversation/.test(rest) ? rest : undefined;
}

/**
 * promptfoo hands a function its vars in one argument, and the function may call them something else:
 * query = context["vars"]["user_query"]. regressly fills in what the text calls them.
 */
function varNames(source: string, name: string, path: string): Record<string, string> {
  let prompt;
  try {
    prompt = extractPrompt(source, name, path);
  } catch (error) {
    if (error instanceof CodeError) return {};
    throw error;
  }
  const IN_VARS = /^(?:\w+(?:\[["']vars["']\]|\.vars|\.get\(["']vars["'](?:, *\{\})?\))|vars)(?:\[["'](\w+)["']\]|\.get\(["'](\w+)["'].*\)|\.(\w+))$/;
  const start = source.search(new RegExp(`(?<![\\w$])${name}(?![\\w$])`));
  const body = source.slice(start, start + source.slice(start).search(/\n(?:def|class|async def|export|function|module)\b|$(?![\s\S])/));
  const out: Record<string, string> = {};
  for (const v of prompt.vars) {
    // .replace("{{ticket}}", X)
    const put = new RegExp(`\\.replace(?:All)?\\(\\s*["'\`]\\{\\{?\\s*${v}\\s*\\}\\}?["'\`]\\s*,\\s*([\\w$]+)\\s*\\)`).exec(body)?.[1];
    let code = (prompt.filled[v] ?? put ?? v).trim();
    if (/^[\w$]+$/.test(code)) code = new RegExp(`(?<![\\w.$])${code.replace(/\$/g, "\\$")}[ \\t]*=[ \\t]*([^=\\n].*?);?[ \\t]*(?:\\n|$)`).exec(body)?.[1] ?? code;
    const m = IN_VARS.exec(code.trim());
    const key = m?.[1] ?? m?.[2] ?? m?.[3];
    if (key && key !== v) out[v] = key;
  }
  return out;
}

/** Every value a var's list stands for: promptfoo runs a test once for each. */
function spread(vars: Dict): Dict[] {
  let out: Dict[] = [{}];
  for (const [k, v] of Object.entries(vars)) out = (Array.isArray(v) ? v : [v]).flatMap((one) => out.map((m) => ({ ...m, [k]: one })));
  return out;
}

const fill = (text: string, vars: Dict) => text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (all, name) => (name in vars && !isMap(vars[name]) ? textOf(vars[name]) : all));
const filled = (v: unknown, vars: Dict): unknown => (typeof v === "string" ? fill(v, vars) : Array.isArray(v) ? v.map((x) => filled(x, vars)) : v);
const templated = (v: unknown) => /\{\{/.test(JSON.stringify(v) ?? "");

/**
 * A promptfooconfig.yaml as regressly test files, one per prompt. `file` is where it is and `out` the folder the tests go to:
 * both only to write the paths between them. Prompts stay where they are, and are read from there.
 */
export function fromPromptfoo(text: string, file: string, out: string, read: (path: string) => string): Imported[] {
  let config: unknown;
  try {
    config = parse(text, { merge: true });
  } catch (error) {
    throw new ImportError(`${file} is not valid YAML: ${yamlProblem(error, text)}`);
  }
  if (!isMap(config) || !("prompts" in config || "tests" in config || "providers" in config || "targets" in config)) throw new ImportError(`${file} is not a promptfoo config: it has no prompts, providers or tests`);
  const home = dirname(file);
  const templates = isMap(config.assertionTemplates) ? config.assertionTemplates : {};
  const refTo = (path: string) => relative(resolve(out), resolve(home, path)).split(sep).join("/");
  const strip = (path: string) => path.replace(/^file:\/\//, "");
  const readHere = (path: string) => {
    try {
      return read(resolve(home, strip(path)));
    } catch {
      throw new ImportError(`${file} points at ${strip(path)}, which could not be read`);
    }
  };
  const left: string[] = [];

  /** Assertions, those of a set too, with what a $ref points at. */
  const assertions = (value: unknown): Dict[] =>
    listOf(value).flatMap((a): Dict[] => {
      if (!isMap(a)) return [];
      const ref = typeof a.$ref === "string" ? /^#\/assertionTemplates\/(.+)$/.exec(a.$ref)?.[1] : undefined;
      const one = ref && isMap(templates[ref]) ? { ...(templates[ref] as Dict), ...a } : a;
      if (one.type !== "assert-set") return [one];
      if (one.threshold !== undefined && one.threshold !== 1) return [{ type: "assert-set" }];
      return assertions(one.assert);
    });

  /** The checks of a test. What can't be one goes to `missing`. */
  const expectOf = (list: Dict[], vars: Dict, missing: Set<string>): Spec[] =>
    list.flatMap((a) => {
      if (a.weight === 0) return missing.add(`${a.type}: its weight is 0, so it never failed a test`), [];
      const made = checksOf({ ...a, value: filled(a.value, vars) });
      if ("left" in made) return missing.add(made.left), [];
      return made.checks.filter((c) => {
        try {
          parseCheck(c, "");
          return true;
        } catch (error) {
          missing.add(`${a.type}: ${(error as Error).message.replace(/^: /, "")}`);
          return false;
        }
      });
    });

  const defaults = isMap(config.defaultTest) ? config.defaultTest : {};
  if (typeof config.defaultTest === "string") left.push(`defaultTest: it is in ${strip(config.defaultTest)}`);
  const shared = assertions(defaults.assert);
  const optionsLeft = (options: unknown, where: string) => {
    if (isMap(options) && options.storeOutputAs !== undefined) left.push(`${where}options.storeOutputAs: to send an answer on, write the later messages of the chat under then:`);
    for (const key of ["transform", "prefix", "suffix"]) if (isMap(options) && options[key] !== undefined) left.push(`${where}options.${key}: regressly checks what the model wrote, as it wrote it`);
  };
  optionsLeft(defaults.options, "defaultTest.");

  // the tests: written out, in files, or a mix
  const rowTests = (path: string): Dict[] => {
    const name = strip(path);
    const kind = extname(name).toLowerCase();
    if (/[*?]/.test(name) || !/^\.(?:csv|json|jsonl|ya?ml)$/.test(kind)) return left.push(`tests: ${name} isn't a CSV, JSON or YAML file regressly can read`), [];
    const content = readHere(name);
    if (kind === ".jsonl") return content.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Dict);
    if (kind !== ".csv") return listOf(parse(content)).filter(isMap);
    const [head, ...rows] = parseCsv(content);
    return rows.map(({ cells }) => {
      const row = Object.fromEntries(head.cells.map((h, i) => [h.trim(), cells[i] ?? ""]));
      const special = Object.keys(row).filter((k) => /^__(?!expected\d*$|description$)/.test(k) && row[k]);
      for (const k of special) if (!left.some((l) => l.startsWith(`${k}:`))) left.push(`${k}: a column of ${name} with settings regressly doesn't have`);
      return {
        ...(row.__description ? { description: row.__description } : {}),
        vars: Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith("__"))),
        assert: Object.entries(row).filter(([k, v]) => /^__expected\d*$/.test(k) && v.trim()).map(([, v]) => expectedCell(v)),
      };
    });
  };
  const tests = listOf(config.tests).flatMap((t) => (typeof t === "string" ? rowTests(t) : isMap(t) ? [t] : []));
  if (!tests.length) tests.push({ description: "first case" });
  if (config.scenarios) left.push("scenarios: write their cases out, or in a CSV file");

  const varFile = (v: unknown) => (typeof v === "string" && v.startsWith("file://") ? { file: refTo(strip(v)) } : v);
  const names = new Map<string, number>();
  const byCase = new Map<string, string[]>();
  const talks = new Map<object, string>();
  const cases = tests.flatMap((t) => {
    const missing = new Set<string>();
    const own = isMap(t.vars) ? t.vars : {};
    if (typeof t.vars === "string") missing.add(`vars: they are in ${strip(t.vars)}`);
    if (t.threshold !== undefined) missing.add("threshold: every check of a case has to pass");
    optionsLeft(t.options, "");
    const all = { ...(isMap(defaults.vars) ? defaults.vars : {}), ...own };
    const whole = isMap(defaults.options) && defaults.options.disableVarExpansion;
    return (whole ? [all] : spread(all)).map((vars) => {
      const checks = expectOf([...shared.filter((a) => templated(a.value)), ...assertions(t.assert)], vars, missing);
      const named = String(t.description ?? [...Object.keys(own).map((k) => vars[k]), ...Object.values(vars)].find((v) => typeof v === "string" && v.trim()) ?? "case").replace(/^file:\/\/(?:.*\/)?/, "").replace(/\s+/g, " ").trim();
      const short = named.length > 70 ? `${named.slice(0, 67).trimEnd()}...` : named;
      const seen = (names.get(short) ?? 0) + 1;
      names.set(short, seen);
      const name = seen > 1 ? `${short} (${seen})` : short;
      for (const m of missing) byCase.set(m, [...(byCase.get(m) ?? []), name]);
      const made: Dict = { name, ...(Object.keys(vars).length ? { vars: Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, varFile(v)])) } : {}), ...(checks.length ? { expect: checks } : {}) };
      talks.set(made, isMap(t.metadata) && t.metadata.conversationId !== undefined ? textOf(t.metadata.conversationId) : "");
      return made;
    });
  });
  for (const [m, of] of byCase) left.push(`${m} (${of.length === 1 ? `case "${of[0]}"` : of.length === cases.length ? "every case" : `${of.length} cases, the first is "${of[0]}"`})`);
  const forAll = new Set<string>();
  const expect = expectOf(shared.filter((a) => !templated(a.value)), {}, forAll);
  for (const m of forAll) left.push(`${m} (defaultTest)`);
  // a case that lost its only check would pass on anything
  if (!expect.length) for (const c of cases) if (!c.expect) c.expect = [{ icontains: TO_FILL }];

  const providers = listOf(config.providers ?? config.targets).map((p) => {
    if (typeof p === "string") return { id: p, config: {} as Dict };
    if (!isMap(p)) return { id: "", config: {} as Dict };
    if (typeof p.id === "string") return { id: p.id, config: isMap(p.config) ? p.config : {} };
    const [id] = Object.keys(p);
    return { id: id ?? "", config: isMap(p[id]) && isMap((p[id] as Dict).config) ? ((p[id] as Dict).config as Dict) : {} };
  });
  const idOf = (p: { id: string; config: Dict }) => modelOf(p.id) ?? commandOf(p.id, relative(resolve("."), resolve(home, typeof p.config.basePath === "string" ? p.config.basePath : ".")).split(sep).join("/"));
  const models = [...new Set(providers.flatMap((p) => idOf(p) ?? []))];
  for (const p of providers) {
    const note = cloudNote(p.id, modelOf(p.id) ?? "");
    if (note) left.push(`provider ${p.id}: ${note}`);
    if (!idOf(p) && /^bedrock:.*\barn:/.test(p.id)) left.push(`provider ${p.id}: an ARN doesn't say which model is behind it; write model: bedrock:<the model's id>`);
    else if (!idOf(p)) left.push(`provider ${p.id || "without an id"}: ${/^(?:python:|file:\/\/|golang:|ruby:)|\.(?:py|[cm]?[jt]s|rb|go)(?::\w+)?$/.test(p.id) ? "to test your own code, write a script that reads the prompt from standard input and prints the answer, and use model: exec:<command>" : "regressly has no such provider"}`);
    else if (!modelOf(p.id)) left.push(`provider ${p.id}: the command gets the prompt as its argument, as in promptfoo, but not the options and context after it`);
  }
  const first = providers.find((p) => idOf(p))?.config ?? {};
  const tools = toolsFrom(first.tools, refTo);
  const format = first.response_format ?? first.output_format;
  const schema = schemaFrom(format, refTo);
  if (first.tools !== undefined && !tools) left.push("providers: config.tools; regressly takes the app's own functions, in Claude's or OpenAI's shape, written out or in a JSON or YAML file: see tools in docs/test-files.md");
  if (format !== undefined && !schema) left.push("providers: config.response_format; regressly takes a JSON schema, written out or in one file: see output-schema in docs/test-files.md");
  const choice = isMap(first.tool_choice) ? first.tool_choice.type : first.tool_choice;
  if (choice !== undefined && choice !== "auto") left.push("providers: config.tool_choice; in regressly the model always chooses itself");

  const settings: Dict = {
    ...(models[0] ? { model: models[0] } : {}),
    ...(typeof first.temperature === "number" ? { temperature: first.temperature } : {}),
    ...(typeof (first.max_tokens ?? first.max_completion_tokens) === "number" ? { "max-tokens": first.max_tokens ?? first.max_completion_tokens } : {}),
    ...(tools ? { tools } : {}),
    ...(schema ? { "output-schema": schema } : {}),
  };
  const prompts = listOf(config.prompts ?? "{{prompt}}").flatMap((p) => promptsOf(p, readHere, refTo));
  const taken = new Set<string>();
  return prompts.map((p) => {
    const words = p.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "prompt";
    let name = words;
    for (let n = 2; taken.has(name); n++) name = `${words}-${n}`;
    taken.add(name);
    const alone: string[] = [];
    const talked = p.chat ? asChats(cases, talks, p, alone) : cases;
    const missing = [...new Set([...left, ...p.left, ...alone])];
    const head = [`# Made from ${file.split(sep).join("/")} by: regressly import`];
    if (models.length > 1) head.push(`# It ran on more models. To compare them: regressly test ${models.map((m) => `--model ${shellWord(m)}`).join(" ")}`);
    if (missing.length) head.push("# Not brought over:", ...missing.map((m) => `#   ${m.replace(/\s+/g, " ")}`));
    const from = Object.entries(p.from ?? {});
    const paths = (vars: Dict) => Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, p.files?.includes(k) && isMap(v) ? v.file : v]));
    const own = from.length || p.files?.length ? talked.map((c) => ({ ...c, ...("vars" in c ? { vars: paths(renamed(c.vars as Dict, from)) } : {}) })) : talked;
    const body = { name: p.name, ...settings, ...p.spec, ...(expect.length ? { expect } : {}), cases: own };
    return { name: `${name}.yaml`, text: `${head.join("\n")}\n${stringify(body, { lineWidth: 0, aliasDuplicateObjects: false })}`, left: missing };
  });
}

/** The tests of each conversation as one case: the first one starts it, and the others are what the user says next. */
function asChats(cases: Dict[], talks: Map<object, string>, p: Prompt, left: string[]): Dict[] {
  const chats = new Map<string, Dict[]>();
  for (const c of cases) chats.set(talks.get(c)!, [...(chats.get(talks.get(c)!) ?? []), c]);
  return [...chats.values()].map(([first, ...next]) => {
    if (!next.length) return first;
    const then = next.map((c) => {
      const vars = (c.vars ?? {}) as Dict;
      const shown = (text: string) => fill(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, isMap(v) && p.files?.includes(k) ? v.file : v])));
      const user = shown(String(p.spec.prompt));
      if (/\{\{/.test(user)) left.push(`case "${c.name}": a var of this message is in a file; write its text in then:`);
      const attach = p.spec.attach === undefined ? [] : listOf(p.spec.attach).map((ref) => shown(String(ref)));
      return { user, ...(attach.length ? { attach } : {}), ...(c.expect ? { expect: c.expect } : {}) };
    });
    return { ...first, then };
  });
}

/** The vars under the names the prompt has for them; the others stay as they are. */
function renamed(vars: Dict, from: [string, string][]): Dict {
  const moved = Object.fromEntries(from.filter(([to, key]) => key in vars && !(to in vars)).map(([to, key]) => [to, vars[key]]));
  const gone = new Set(from.filter(([to]) => to in moved).map(([, key]) => key));
  return { ...moved, ...Object.fromEntries(Object.entries(vars).filter(([k]) => !gone.has(k))) };
}

/** The prompts an entry stands for: text, a file, a function in one, or several texts in a file with --- between them. */
function promptsOf(entry: unknown, read: (path: string) => string, refTo: (path: string) => string): Prompt[] {
  const label = isMap(entry) && typeof entry.label === "string" ? entry.label : undefined;
  const raw = isMap(entry) ? (entry.raw ?? entry.id) : entry;
  if (typeof raw !== "string") return [{ name: label ?? "prompt", spec: { prompt: "TODO the prompt" }, left: ["a prompt without text"] }];
  const path = raw.replace(/^file:\/\//, "");
  const isFile = raw !== path || (/^[^\n{}]+$/.test(raw) && /\.(?:txt|md|j2|jinja2?|json|ya?ml|csv|py|[cm]?[jt]s)(?::\w+)?$/.test(raw));
  if (!isFile) return chatOr(raw, refTo, label ?? (raw.trim().split(/\s+/).slice(0, 5).join(" ") || "prompt"));
  const code = /^(.*\.(?:py|[cm]?[jt]s)):(\w+)$/.exec(path);
  if (code) return [{ name: label ?? code[2], spec: { prompt: { file: refTo(code[1]), name: code[2] } }, left: [], from: varNames(read(code[1]), code[2], code[1]) }];
  const name = label ?? basename(path).replace(/\..*$/, "");
  const todo = (why: string): Prompt[] => [{ name, spec: { prompt: "TODO the prompt" }, left: [`prompt ${path}: ${why}`] }];
  if (/[*?]/.test(path)) return todo("name its files one by one, as regressly reads one prompt per test file");
  if (/\.(?:py|[cm]?[jt]s|csv)$/.test(path)) return todo("regressly can't read a prompt from it; see regressly scan");
  const text = read(path);
  if (/\.(?:json|ya?ml)$/.test(path)) return chatOr(text, refTo, name);
  const parts = text.split(/^---[ \t]*\r?\n/m);
  if (parts.length > 1 && parts.every((x) => x.trim()) && !/\.md$/.test(path)) return parts.flatMap((x, i) => chatOr(x.trim(), refTo, `${name} ${i + 1}`));
  return [{ name, spec: { prompt: { file: refTo(path), ...(/\{%/.test(text) ? { format: true } : {}) } }, left: [] }];
}

/** A message's text and the images and PDFs in it, as attach takes them. Undefined when it has parts of another kind. */
function partsOf(content: unknown, refTo: (path: string) => string): { text: string; attach: string[] } | undefined {
  if (typeof content === "string") return { text: content, attach: [] };
  if (!Array.isArray(content) || !content.length) return undefined;
  const texts: string[] = [];
  const attach: string[] = [];
  for (const part of content) {
    if (!isMap(part)) return undefined;
    if (typeof part.text === "string") {
      texts.push(part.text);
      continue;
    }
    // OpenAI's image_url: { url } or image_url: "...", its file: { file_data }, and Claude's source: { data }
    const holder = [part.image_url, part.file, part.source].find(isMap);
    const data = part.image_url && !isMap(part.image_url) ? part.image_url : (holder?.url ?? holder?.file_data ?? holder?.data);
    const ref = typeof data === "string" ? data.replace(/^data:[^,]*,/, "").trim() : "";
    if (/^\{\{\s*[\w.]+\s*\}\}$/.test(ref)) attach.push(ref);
    else if (ref.startsWith("file://")) attach.push(refTo(ref.slice(7)));
    else return undefined;
  }
  return { text: texts.join("\n\n"), attach };
}

/** A prompt written as a chat, [{ role: system, content: ... }], in its parts. */
function chatOr(written: string, refTo: (path: string) => string, name: string): Prompt[] {
  const once = withoutConversation(written);
  const text = once ?? written;
  let turns: unknown;
  if (/^\s*(?:\[|- )/.test(text)) {
    try {
      turns = parse(text);
    } catch {
      // Nunjucks between the braces: not a list until it is filled in
    }
  }
  const left: string[] = [];
  const read = Array.isArray(turns) ? turns.map((t) => (isMap(t) && typeof t.role === "string" ? { role: t.role, parts: partsOf(t.content, refTo) } : undefined)) : [];
  if (!read.length || !read.every((t) => t?.parts)) {
    if (read.length && read.every(Boolean)) left.push("the chat has a message with a part regressly can't read, so it is sent as one text: write it as system, history, attach and prompt");
    if (/_conversation/.test(written)) left.push("the prompt repeats the tests before it (_conversation): write them as the messages of one case, with then:");
    else if (/\{%/.test(text)) left.push('the prompt has {% ... %} in it: put it in a .j2 file and use prompt: { file: ..., format: true }');
    return [{ name, spec: { prompt: written }, left }];
  }
  const chat = read.map((t) => ({ role: t!.role, content: t!.parts!.text, attach: t!.parts!.attach }));
  const system = chat.filter((t) => /^(?:system|developer)$/.test(t.role)).map((t) => t.content);
  const rest = chat.filter((t) => /^(?:user|assistant)$/.test(t.role));
  const last = rest.at(-1);
  if (!last || last.role !== "user") left.push("the chat doesn't end with the user's message");
  const attached = (list: string[]) => (list.length ? { attach: list.length === 1 ? list[0] : list } : {});
  if (rest.some((t) => t.role === "assistant" && t.attach.length)) left.push("an image in a message of the assistant");
  return [{
    name,
    ...(once !== undefined ? { chat: true as const } : {}),
    files: chat.flatMap((t) => t.attach.flatMap((ref) => /^\{\{\s*([\w.]+)/.exec(ref)?.[1] ?? [])),
    spec: {
      ...(system.length ? { system: system.join("\n\n") } : {}),
      ...(rest.length > 1 ? { history: rest.slice(0, -1).map(({ role, content, attach }) => ({ [role]: content, ...(role === "user" ? attached(attach) : {}) })) } : {}),
      ...attached(last?.attach ?? []),
      prompt: last?.content ?? "TODO the question",
    },
    left,
  }];
}

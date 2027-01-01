import { inlinePrompts } from "./inline.js";
import { readFileSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { answerSchema } from "./answer.js";
import { CodeError, definitionLine, extractPrompt, placesOf, placesOfWord, returnedTool, languageOf } from "./code.js";
import { parse } from "yaml";
import { configPrompts, isConfigFile, NOT_CONFIG } from "./config-prompts.js";
import { type Blocks, includeFrom } from "./jinja.js";
import { extractData, importsOf, jsClass, valueStart, innerTools, mcpTools } from "./literal.js";
import { hasFrontMatter, withoutFrontMatter } from "./format.js";
import { isPromptFile, readPromptFile } from "./promptfiles.js";
import { pythonDefinition, pythonLine } from "./pytools.js";
import { toolList } from "./suite.js";

/** Another file of the app, for a Pydantic model a tool file imports; undefined when it can't be read. */
function readOther(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * `regressly scan`: find the prompts in an app's code, so the agent writing tests knows what exists and can point
 * a test at each one with `prompt: { file, name }`. It only reads files; nothing is sent anywhere.
 */

export interface FoundPrompt {
  file: string;
  line: number;
  name: string;
  vars: string[];
  /** Vars that stand for code in the prompt, e.g. { date_today: "{date.today()}" }. */
  filled?: Record<string, string>;
  /** Other prompts, of this file or imported, that this one is built from; they are filled in. */
  uses?: string[];
  /** The function returns a prompt in this many places; scan reads the first, and a test can pick one with return: n. */
  returns?: number;
  /** The first words of the prompt, on one line. */
  preview: string;
  /** Set when the name looks like a prompt (or a tool list) but is built with code, so a test must copy it. */
  unreadable?: string;
  /** Set when this is a list of tools the app gives the model, not a prompt: the tool names. */
  tools?: string[];
  /** A Pydantic model the app sends with pydantic_function_tool(): a test reads it with strict: true. */
  strict?: boolean;
  /** Set when this is the Pydantic model or zod schema the app asks the model to answer in, not a prompt. */
  answer?: true;
  /** Set when the file itself is the prompt, prompts/system.md: a test names no constant in it. */
  whole?: true;
  /** Set when the prompt is a value in a YAML or JSON file; its name is the keys that lead to it. */
  config?: true;
  /** The {topic} placeholders of such a file, or of a constant in JS, that the app fills itself: vars with format: true. */
  single?: string[];
  /** A prompt file in Jinja: a test says jinja: true, or the settings the app's Jinja has on. */
  jinja?: true | Blocks;
  /** A prompt file that starts with settings between --- lines, which apps mostly don't send. */
  front?: true;
  /** The test files that point at it, or at a prompt it is a part of. */
  tested?: string[];
}

/** Names that hold tool lists: tools, TOOLS, agentTools, functions. Not one tool (updateTool) or a config (..._TOOL). */
const TOOLS_NAME = /tools$|functions$/i;

/** A React component, such as a toolbar called Tools: a capital first letter in a .tsx or .jsx file. */
const isComponent = (name: string, path: string) => /\.[jt]sx$/.test(path) && /^[A-Z][a-z]/.test(name);

/** The tools in a JSON or YAML file that a test can read with tools: { file }: a list, or a request body with one. */
function toolFile(text: string, path: string): string[] | undefined {
  if (NOT_CONFIG.test(path) || !/["']?(?:parameters|input_schema)["']?\s*:/.test(text)) return undefined;
  let data: unknown;
  try {
    data = parse(text, { merge: true, logLevel: "error" });
  } catch {
    return undefined;
  }
  // a test file of regressly may have the tools written out
  if (data && typeof data === "object" && "cases" in data) return undefined;
  return Array.isArray(data) || (data && typeof data === "object" && Array.isArray((data as { tools?: unknown }).tools)) ? toolNames(data, "") : undefined;
}

/** The tool names in a value, when it is a tool, a list of tools, or a request body with a "tools" list. */
function toolNames(value: unknown, name: string): string[] | undefined {
  const list = toolList(value, name);
  if (!Array.isArray(list)) return undefined;
  const names = list.map((entry) => {
    let t = entry as Record<string, unknown> | null;
    if (t && typeof t === "object" && t.type === "function" && t.function && typeof t.function === "object") t = t.function as Record<string, unknown>;
    const schema = t && typeof t === "object" && !Array.isArray(t) && ("input_schema" in t || "parameters" in t);
    return schema && typeof t!.name === "string" ? (t!.name as string) : undefined;
  });
  return names.length && names.every((n) => n) ? (names as string[]) : undefined;
}

const TOOL_MAKERS = ["tool", "createTool", "betaZodTool", "betaTool", "Tool", "StructuredTool", "DynamicTool", "DynamicStructuredTool"];

/**
 * `const getWeather = tool({...})`, `const search = new DynamicStructuredTool({...})` (or DynamicTool), a function
 * returning one: `const createDocument = ({ session }) => tool({...})`, or a LangChain tool class:
 * `class SearchTool extends StructuredTool { ... }`.
 */
function makesTool(source: string, name: string): boolean {
  if (!TOOL_MAKERS.some((word) => placesOfWord(source, word).length)) return false;
  const isClass = placesOfWord(source, name).some((at) => /\bclass\s+$/.test(source.slice(Math.max(0, at - 12), at)));
  if (isClass && new RegExp(`^[ \\t]*(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+${name.replace(/\$/g, "\\$")}\\s+extends\\s+(?:StructuredTool|Tool|DynamicStructuredTool|DynamicTool)\\b`, "m").test(source)) return true;
  try {
    if (returnedTool(source, name, "") !== undefined) return true;
  } catch {
    return true; // it returns one in several places
  }
  if (valueStart(source, name, "js") === undefined) return false;
  return new RegExp(`^(?:export\\s+)?(?:const|let|var)\\s+${name.replace(/\$/g, "\\$")}\\b[^=\\n]*=\\s*(?:async\\s+)?(?:\\([^)]*\\)[^=]*=>\\s*|[\\w$]+\\s*=>\\s*)?\\(?\\s*(?:tool|createTool|betaZodTool|betaTool|new\\s+Dynamic(?:Structured)?Tool)\\s*\\(`, "m").test(source);
}

/**
 * A Pydantic model is only a tool when the app gives it to the model as one: bind_tools([...]), pydantic_function_tool(),
 * convert_to_openai_tool(), or a tools = [...] list. Other models (answers, database rows) are not listed. Returns the
 * names a file uses this way; models are often defined in one file (state.py) and given to the model in another.
 * A model wrapped in pydantic_function_tool() is also marked "strict:<name>", since that call sends a strict schema.
 */
export function toolUses(source: string): Set<string> {
  const names = new Set<string>();
  const uses = /(?:bind_tools|pydantic_function_tool|convert_to_openai_(?:tool|function)|tools\s*(?::[^=\n]*)?=(?=\s*\(?\s*\[))\s*\(?\s*\[?([^\])]*)/gi;
  // tools = ["Plan", "RunCode"] names them for the app's own list: a class of that name isn't a model given as a tool
  for (const m of source.matchAll(uses)) for (const word of m[1].replace(/"[^"\n]*"|'[^'\n]*'/g, "").matchAll(/[A-Za-z_]\w*/g)) names.add(word[0]);
  for (const m of source.matchAll(/pydantic_function_tool\s*\(\s*([A-Za-z_]\w*)/g)) names.add(`strict:${m[1]}`);
  return names;
}

/**
 * The Pydantic models and zod schemas a file asks a model to answer in: parse(response_format=Ticket) and its sisters
 * in the OpenAI, Anthropic and Agents SDKs, zodResponseFormat(Ticket, ...), generateObject({ schema: ticket }).
 */
export function answerUses(source: string, path: string): Set<string> {
  const patterns =
    languageOf(path) === "python"
      ? [/\b(?:response_format|output_format|text_format|output_type)\s*=\s*([A-Z]\w*)\b(?!\s*[.(\[])/g]
      : [/\bzod(?:Response|Output|Text)Format\(\s*([A-Za-z_$][\w$]*)\s*[,)]/g, /\bOutput\.object\(\s*\{[^{}]*?\bschema:\s*([A-Za-z_$][\w$]*)\s*[,}\n]/g, /\b(?:generateObject|streamObject)\(\s*\{(?:(?!\bschema:)[\s\S]){0,2000}\bschema:\s*([A-Za-z_$][\w$]*)\s*[,}\n]/g];
  return new Set(patterns.flatMap((p) => [...source.matchAll(p)].map((m) => m[1])));
}

/** The answer schemas among `names` that this file defines, for output-schema and json-schema. */
function scanAnswers(source: string, path: string, names: Iterable<string>): FoundPrompt[] {
  const found: FoundPrompt[] = [];
  for (const name of names) {
    const start = new RegExp(`^(?:class[ \\t]+${name}\\b|(?:export[ \\t]+)?(?:const|let|var)[ \\t]+${name.replace(/\$/g, "\\$")}\\b|${name.replace(/\$/g, "\\$")}[ \\t]*=)`, "m").exec(source);
    if (!start) continue;
    const at = { file: path, line: source.slice(0, start.index).split("\n").length, name, vars: [], preview: "", answer: true as const };
    try {
      answerSchema(source, name, path, { path, read: readOther });
      found.push(at);
    } catch (error) {
      if (!(error instanceof CodeError)) throw error;
      const why = /built with code at line \d+ \(([^:]+):/.exec(error.message)?.[1];
      found.push({ ...at, unreadable: why ? `built with code (${why})` : /neither a Pydantic model/.test(error.message) ? "a class, but not a Pydantic model or TypedDict" : /is a dataclass, and SDKs/.test(error.message) ? "a dataclass, which SDKs ask for in different ways" : error.message });
    }
  }
  return found;
}

/** Tool lists written out in full in a file's top-level constants, and tool lists built with code. */
function scanTools(source: string, path: string, names: string[], descriptions: Set<string>, uses: Set<string>): FoundPrompt[] {
  const found: FoundPrompt[] = [];
  // tools given to an MCP server, or made inside a function
  const inside = languageOf(path) === "js" ? new Set([...mcpTools(source), ...innerTools(source)].map((t) => t.name)) : new Set<string>();
  for (const name of new Set([...names, ...inside])) {
    const python = languageOf(path) === "python" ? pythonDefinition(source, name) : undefined;
    if (python === "function" || (python === "class" && !uses.has(name))) continue;
    // a name the file only imports is listed where it is defined
    if (!python && valueStart(source, name, languageOf(path)!) === undefined && !jsClass(source, name) && !makesTool(source, name) && !inside.has(name)) continue;
    try {
      const { value, line } = extractData(source, name, path, { path, read: readOther });
      const tools = toolNames(value, name);
      if (tools) {
        // RepoConfig = LocalRepo | GithubRepo, {"fixed": FixedParams}: models of the app under a name that says nothing of tools
        const models = languageOf(path) === "python" && !python && !/tool|function/i.test(name) && !uses.has(name);
        if (models && tools.every((t) => /^[A-Z]/.test(t) && !new RegExp(`\\bname["']?\\s*[:=]\\s*["']${t}["']`).test(source))) continue;
        found.push({ file: path, line, name, vars: [], preview: "", tools, ...(python === "class" && uses.has(`strict:${name}`) ? { strict: true } : {}) });
        for (const t of toolList(value, name) as Record<string, unknown>[]) {
          const d = (t.function as Record<string, unknown> | undefined)?.description ?? t.description;
          if (typeof d === "string") descriptions.add(d.trim());
        }
      }
    } catch (error) {
      if (!(error instanceof CodeError)) throw error;
      if (((TOOLS_NAME.test(name) && !isComponent(name, path)) || makesTool(source, name) || python || inside.has(name)) && /built with code at line (\d+)|so regressly can't tell which one/.test(error.message)) {
        const start = python ? `(?:async\\s+)?(?:def|class)\\s+` : `[ \\t]*(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?(?:async\\s+)?(?:(?:const|let|var|class|function)\\s+)?`;
        const call = inside.has(name) ? [...mcpTools(source), ...innerTools(source)].find((t) => t.name === name) : undefined;
        const line = python ? pythonLine(source, name) : source.slice(0, call?.at ?? source.search(new RegExp(`^${start}${name.replace(/\$/g, "\\$")}\\b`, "m"))).split("\n").length;
        const why = /\(([^:]+):/.exec(error.message)?.[1] ?? (/can't tell which one/.test(error.message) ? "several tools under this name" : "built with code");
        // new Set(["search"]) or frozenset({...}): names of tools, not tools; registerTools(server) gives them to a server
        if (/^"(?:new|frozenset|set)" is/.test(why) || (!python && /^(?:register|load|add|init|setup)[A-Z]/.test(name) && !makesTool(source, name))) continue;
        // createTools(rows) that saves tools in a database: a function that makes no tool isn't a list of them
        if (!python && !makesTool(source, name) && /a function with a body|"async" is a name/.test(why) && !/\b(?:tool|createTool|betaZodTool|betaTool|DynamicStructuredTool|DynamicTool)\s*\(/.test(source)) continue;
        found.push({ file: path, line, name, vars: [], preview: "", tools: [], unreadable: `built with code (${why})` });
      }
    }
  }
  // a model the app sends with pydantic_function_tool() has a strict schema there; when a list of this file holds that
  // call, point at the list only. Otherwise (the call is made inside the request) the model is listed with strict: true.
  return found.filter((f) => !(f.strict && found.some((g) => g !== f && !g.strict && !!g.tools?.includes(f.name))));
}

const SKIP_DIRS = new Set(["node_modules", "__tests__", "__mocks__", "dist", "build", "out", "coverage", "venv", "env", "site-packages", "__pycache__", "vendor", "target"]);
/** The app's own tests and tool settings (eslint.config.js): their text isn't for the model. A file given by name is scanned. */
const TEST_FILE = /^(?:test_.*|.*_test|conftest)\.py$|\.(?:test|vitest|spec|cases|stories|config)\.[cm]?[jt]sx?$/;
/** In a tests folder, also what stands in for the real thing. Other files there can hold the prompts of an evaluation. */
const TEST_FOLDER = /^(?:tests?|e2e)$/;
const STAND_IN = /^_?(?:.*[-_.])?(?:mock|fake|stub|fixture|helper)s?(?:[-_.].*)?$/i;
const MAX_FILE = 512 * 1024;

/** Words that show up in prompts far more than in other strings. */
const PROMPT_WORDS = /\b(you are|you're|assistant|answer|respond|reply|instructions?|task|summari[sz]e|classify|extract|json|the user|the following|do not|must|step by step|context|question)\b/gi;
/** What a prompt written inside a function is given as. "message" alone is mostly an error's text. */
const INLINE_KEY = /prompt|instruction|^system|^(?:user|developer|content|template|persona|goal|backstory|task)$|_?system_?message/i;
const PROMPT_NAME = /prompt|instruction|system|template|persona|message/i;

/** Candidate names in a file: functions, and variables or fields assigned at the start of a line. */
function candidates(source: string, path: string): string[] {
  const language = languageOf(path)!;
  const patterns =
    language === "python"
      ? [/^[ \t]*(?:async[ \t]+)?def[ \t]+([A-Za-z_]\w*)[ \t]*\(/gm, /^[ \t]*(?:self\.)?([A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=(?!=)/gm, /^class[ \t]+([A-Za-z_]\w*)/gm]
      : [
          /(?:^|[\s;])(?:async[ \t]+)?function\*?[ \t]+([A-Za-z_$][\w$]*)/gm,
          /(?:^|[\s;(])(?:export[ \t]+)?(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)\b[^=\n]*=(?!=)/gm,
          /^[ \t]*(?:(?:public|private|protected|static|readonly|async|override|get)[ \t]+)*([A-Za-z_$][\w$]*)[ \t]*\([^)\n]*\)[^{\n;]*\{/gm,
          /^[ \t]*(?:export[ \t]+)?(?:default[ \t]+)?(?:abstract[ \t]+)?class[ \t]+([A-Za-z_$][\w$]*)[ \t]+extends\b/gm,
          /^[ \t]*(?:(?:public|private|protected|static|readonly|override)[ \t]+)*["']?([A-Za-z_$][\w$]*)["']?[ \t]*[:=](?!=)/gm,
        ];
  const names: string[] = [];
  for (const pattern of patterns) for (const m of source.matchAll(pattern)) if (!names.includes(m[1])) names.push(m[1]);
  return names.filter((n) => !["if", "for", "while", "switch", "catch", "return", "constructor", "super"].includes(n));
}

/** How no prompt starts: the app says sorry in its own voice, or shows a picture. */
const SAID_BY_APP = /^\P{L}*(?:I(?:['’]m| am) (?:very |so |really )?sorry\b|I apologi[sz]e\b|I(?:['’]d| would) prefer (?:to not|not to)\b|(?:Oops|Sorry)\b)|^[\s#]*!\[/iu;
/** How an app speaks to the person who uses it. A prompt by name may start like this too: an example, or a role to play. */
const SAID_TO_PERSON =
  /^\P{L}*(?:(?:Hey|Hi|Hello)\b[^.\n]{0,30}[,!] |Welcome (?:to|back)\b|Thank(?:s| you) for\b|I(?:['’]m| am) (?:glad|happy|unable|not (?:able|ready|sure))\b|I (?:can['’]?t|cannot|could ?n['’]?t|could not)\b|You(?:['’]ve| have) (?:\w+ )?(?:exceeded|reached|used up|run out)\b|Your (?:message|request|session|file|account|trial|subscription|plan) (?:exceed(?:s|ed)|has|is too|was|could|expired)\b)/iu;

/** Is this text a prompt, rather than a log line, a URL or an error message? */
export function looksLikePrompt(text: string, name: string, vars: string[]): boolean {
  // a page, a drawing or a style sheet, whose tags and rules can hold the same words. <document> and the like are prompts
  if (/^\s*<(?:!doctype|html|head|svg|style|script|\?xml)\b/i.test(text)) return false;
  // a program or a database query kept in a string
  if (/^\s*(?:(?:import|from)\s+[\w.]+(?:\s+(?:import|as)\s|\s*\n|\s*;)|\(\(?[\w\s,]*\)?\s*=>|\(?(?:async\s+)?function\b[^.\n]*\(|(?:SELECT|WITH|INSERT INTO|UPDATE|DELETE FROM|CREATE (?:OR REPLACE )?(?:TABLE|VIEW|INDEX|FUNCTION))\s[\s\S]*\b(?:FROM|AS|VALUES|SET|ON|WHERE)\b)/.test(text)) return false;
  // more programs: imports with braces or several names, declarations, Cypher and GraphQL, shell tests, and parts of a page
  if (/^\s*(?:import\s+(?:type\s+)?[\w*{][^\n]*?\bfrom\s*["']|import\s+\w[\w.]*(?:\s*,\s*\w[\w.]*)+\s*(?:\n|;)|(?:export\s+)?(?:const|let|var)\s+[\w${[][^\n]*?=|declare\s+(?:global|module|const|function)\b|async\s*\([^)\n]*\)\s*=>|(?:query|mutation|subscription)\b\s*\w*\s*[({]|MATCH\s*\(|CAST\(|CASE\s+WHEN\b|command -v\s|\{?\s*if\s+(?:\[|\(|!|mkdir|test\b|command\b)|<(?:div|section|article|table|span|ul|p|button|a)\s+(?:class|style|id|href)=)/.test(text)) return false;
  // what a person sees when something goes wrong or a command is typed wrong; a prompt by name may well start with these
  if (!/prompt|instruction|system|template/i.test(name) && /^\s*(?:(?:Failed|Unable) to\b|Could ?n[o']t\b|Can(?:no|')t\b|(?:Error|Warning|Usage)(?::|\s+\w+ing\b))/i.test(text)) return false;
  if (SAID_BY_APP.test(text)) return false;
  if (!/prompt|instruction|system|template/i.test(name) && !/(?<!\bif )\byou(?: are|['’]re) an? |\byour (?:task|job)\b/i.test(text)) {
    if (SAID_TO_PERSON.test(text)) return false;
    // ERROR_MESSAGE, limitErrorMessage, and the keywords of a web page
    if (/error|exception/i.test(name) && /message|text|msg/i.test(name) && !/\b(?:fix|explain|the following|respond|reply|answer)\b/i.test(text)) return false;
    if (/^(?:meta_?)?keywords$/i.test(name)) return false;
  }
  // a shell or browser script, whose lines have words like "exit" and "json". A write_script() can be a prompt for a film
  const script = /(?:^|_)(?:command|cmd|script|sql|html|regex|url)$/i.test(name) || /[a-z](?:Command|Cmd|Script|Sql|SQL|Html|HTML|Regex|Url|URL)$/.test(name);
  if (script && !/prompt|instruction|system/i.test(name) && !/\byou(?: are|'re) an? /i.test(text)) return false;
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  // "You are a helpful agent." is short, and still the prompt when it is given as one
  if (words >= 4 && /^\s*You(?: are|'re) an? /.test(text) && (PROMPT_NAME.test(name) || /^(?:content|developer)$/.test(name))) return true;
  if (words < 8) return false;
  const hints = (text.match(PROMPT_WORDS) ?? []).length + (PROMPT_NAME.test(name) ? 2 : 0) + (vars.length ? 1 : 0);
  // long text with a hint, or shorter text with several
  return (words >= 25 && hints >= 1) || hints >= 3;
}

/** A placeholder's code on one line, for a list: long code only says what it starts with. */
function shortCode(code: string): string {
  const flat = code.replace(/\s+/g, " ");
  return flat.length > 70 ? flat.slice(0, 66).trimEnd() + " ..." : flat;
}

function preview(text: string): string {
  const flat = text.replace(/\{\{(\w+)\}\}/g, "{$1}").replace(/\s+/g, " ").trim();
  return flat.length > 90 ? flat.slice(0, 87) + "..." : flat;
}

/** The whole text of each prompt found, to tell when two are the same. */
const wholeText = new WeakMap<FoundPrompt, string>();

/**
 * A constant in JS with {topic} in it, which the app fills in some file: RULES.replace("{topic}", topic) or LangChain's
 * fromTemplate(RULES). In JS nothing but that tells {topic} from any other text, so a test says format: true.
 */
function markFormat(found: FoundPrompt[], sources: string[]): void {
  const replaced = new Set(sources.flatMap((s) => [...s.matchAll(/\.replace(?:All)?\(\s*(?:(["'`])\{(\w+)\}\1|\/\\?\{(\w+)\\?\}\/g?)\s*,/g)].map((m) => m[2] ?? m[3])));
  const templates = new Set(sources.flatMap((s) => [...s.matchAll(/\bfromTemplate\(\s*(?:\w+\.)*(\w+)\s*[,)]/g)].map((m) => m[1])));
  for (const p of found) {
    if (languageOf(p.file) !== "js" || !wholeText.has(p)) continue;
    const names = [...new Set([...wholeText.get(p)!.matchAll(/(?<!\{)\{([A-Za-z_]\w*)\}(?!\})/g)].map((m) => m[1]))];
    const all = templates.has(p.name.split(".").at(-1)!);
    if (names.some((n) => all || replaced.has(n))) p.single = names;
  }
  // what is still {topic} after the app filled the constant is sent that way
  const marked = new Set(found.filter((p) => p.single).map((p) => p.name));
  for (const p of found) if (p.single && p.uses?.some((u) => marked.has(u) && p.vars.length)) delete p.single;
}

/** RULES.format(topic=topic) sends the text of RULES, which is listed already. */
function withoutRepeats(found: FoundPrompt[]): FoundPrompt[] {
  const listed = new Map(found.filter((p) => !p.uses?.length && wholeText.has(p)).map((p) => [`${p.name}\n${wholeText.get(p)}`, p]));
  return found.filter((p) => !p.uses?.length || ![p.uses[0], p.uses[0].split(".").at(-1)].some((name) => listed.has(`${name}\n${wholeText.get(p)}`)));
}

/** Find the prompts in one file's source. A text named in `sure` is one, whatever it says, when it is a sentence. */
export function scanSource(source: string, path: string, uses = toolUses(source), answers = answerUses(source, path), sure = new Set<string>()): FoundPrompt[] {
  if (!languageOf(path)) return [];
  // tools first: a tool's description is part of the tool, not a prompt of its own
  const descriptions = new Set<string>();
  const tools = scanTools(source, path, candidates(source, path), descriptions, uses);
  const found: FoundPrompt[] = [];
  const imports = importsOf({ path, read: readOther });
  const locals = new Map<number, string>();
  for (const name of candidates(source, path).flatMap((n) => placesOf(source, n, path))) {
    // pick_tools = PromptTemplate(...) is a prompt about tools, not a list of them
    if (tools.some((t) => t.name === name && !t.unreadable)) continue;
    try {
      const p = extractPrompt(source, name, path, 1, imports);
      if (descriptions.has(p.template.trim())) continue;
      const asked = sure.has(name) && p.template.trim().split(/\s+/).length >= 3;
      if (asked || looksLikePrompt(p.template, name.split(".").at(-1)!, p.vars)) {
        const at: FoundPrompt = { file: path, line: p.line, name, vars: p.vars, ...(Object.keys(p.filled).length ? { filled: p.filled } : {}), ...(p.inlined.length ? { uses: p.inlined } : {}), ...(p.returns ? { returns: p.returns } : {}), preview: preview(p.template) };
        wholeText.set(at, p.template);
        found.push(at);
        if (p.local) locals.set(p.line, p.local);
      }
    } catch (error) {
      if (!(error instanceof CodeError)) throw error;
      // only worth mentioning when the name says it's a prompt and the text is built with code
      const own = name.split(".").at(-1)!;
      // prompt_tokens counts them, _PROMPT_ROOT is their folder, and "a/b".joinpath(x), text.encode() make a path or bytes
      if (NOT_TEXT.test(own) || /a string, then \.(?:joinpath|resolve|encode|removesuffix|removeprefix|lower|MessagePart)\(\)/.test(error.message)) continue;
      // document.getElementById("prompt").value, page.locator("#message").first(): the string names a part of a page
      if (languageOf(path) === "js" && /^[\w#.[\]=-]+$/.test(error.text ?? "")) continue;
      if (PROMPT_NAME.test(own) && !/I[dD]s?$/.test(own) && !/^_?(?:is|has|should|can|use|show|on|handle|set|with)(?:_|[A-Z])/.test(own) && /built with code/.test(error.message)
        // many lists are joined for a log or an error, so those need a name that says prompt
        && !(/a list with code|a string, then \.join\(\)/.test(error.message) && (!/prompt|instruction|system/i.test(own) || /^(?:register|types|messages_to)/.test(own)))) {
        const line = definitionLine(source, name, path);
        found.push({ file: path, line, name, vars: [], preview: "", unreadable: error.message.replace(/^[^:]*: /, "").split(". ")[0] });
      }
    }
  }
  // def ask(): prompt = "..."; return prompt: the function is the prompt, its variable isn't a second one
  for (const [line, local] of locals) for (let i = found.length - 1; i >= 0; i--) if (found[i].line === line && found[i].name.split(".").at(-1) === local) found.splice(i, 1);
  // prompts written straight into a call inside a function, in places the names above don't reach: plan.system
  const seen = new Set(found.map((p) => p.line));
  const inlined = new Map<string, FoundPrompt>();
  for (const { root, key, doc } of inlinePrompts(source, languageOf(path)!)) {
    if (!doc && !INLINE_KEY.test(key)) continue;
    const name = root ? `${root}.${key}` : key;
    if (inlined.has(name)) continue;
    try {
      const p = extractPrompt(source, name, path, 1, imports);
      if (seen.has(p.line) || descriptions.has(p.template.trim()) || !looksLikePrompt(p.template, doc ? "instructions" : key, p.vars)) continue;
      seen.add(p.line);
      inlined.set(name, { file: path, line: p.line, name, vars: p.vars, ...(Object.keys(p.filled).length ? { filled: p.filled } : {}), ...(p.inlined.length ? { uses: p.inlined } : {}), ...(p.returns ? { returns: p.returns } : {}), preview: preview(p.template) });
    } catch (error) {
      if (!(error instanceof CodeError)) throw error;
    }
  }
  // two agents in one file each have "instructions", and every message has "content": say whose the first one is too
  for (const p of found) {
    const shared = p.name === "content" || [...inlined.keys()].some((name) => name.endsWith(`.${p.name}`));
    const own = shared ? inlinePrompts(source, languageOf(path)!).find((i) => i.root && (i.key === p.name || p.name === "content") && source.slice(0, i.text).split("\n").length === p.line) : undefined;
    if (own && !inlined.has(`${own.root}.${own.key}`)) p.name = `${own.root}.${own.key}`;
  }
  found.push(...inlined.values());
  const prompts = new Set(found.map((p) => p.name));
  found.push(...tools.filter((t) => !prompts.has(t.name)));
  found.push(...scanAnswers(source, path, answers));
  return found.sort((a, b) => a.line - b.line);
}

/** Names about a prompt that hold something else: how many tokens it has, where it is, which one it is. */
const NOT_TEXT = /(?:_(?:tokens?|TOKENS?|KEY|ROOT|DIR|PATH|FILE|ID|HASH|COUNT|TYPE|key|root|dir|path|file|scalar|id|hash|count|length|secret|type)|(?:Tokens?|Key|Root|Dir|Path|File|Id|Hash|Count|Length|Type))$/;

const jinjaSetting = (on: true | Blocks) => (on === true ? "true" : `{ ${[...(on.trim ? ["trim-blocks: true"] : []), ...(on.lstrip ? ["lstrip-blocks: true"] : [])].join(", ")} }`);

/**
 * The white space settings of the app's Jinja: Environment(loader=..., trim_blocks=True). When the app makes several that
 * differ, nobody can tell from here which one fills in a file, so then it is the default.
 */
export function jinjaSettings(sources: Iterable<string>): true | Blocks {
  const seen = new Set<string>();
  for (const source of sources) {
    if (!/\bjinja2\b/.test(source)) continue;
    for (const m of source.matchAll(/(?<![\w])(?:Sandboxed|ImmutableSandboxed|Native)?Environment\(/g)) {
      let depth = 1;
      let end = m.index + m[0].length;
      for (; end < source.length && depth; end++) depth += source[end] === "(" ? 1 : source[end] === ")" ? -1 : 0;
      const args = source.slice(m.index, end);
      const on = (name: string) => new RegExp(`\\b${name}\\s*=\\s*True\\b`).test(args);
      seen.add(JSON.stringify({ trim: on("trim_blocks"), lstrip: on("lstrip_blocks") }));
    }
  }
  const [only] = seen.size === 1 ? [...seen].map((s) => JSON.parse(s) as Blocks) : [];
  return only && (only.trim || only.lstrip) ? only : true;
}

/** Walk folders for Python and JS/TS files, skipping dependencies, builds and hidden folders. */
export async function scan(paths: string[], sure?: Set<string>): Promise<FoundPrompt[]> {
  const files: string[] = [];
  const texts: string[] = [];
  const configs: string[] = [];
  let root = "";
  async function walk(path: string, inTests = false) {
    const info = await stat(path).catch(() => null);
    if (!info) throw new Error(`${path} does not exist`);
    if (info.isFile()) {
      if (languageOf(path) && info.size <= MAX_FILE) files.push(path);
      return;
    }
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name) || (inTests && STAND_IN.test(entry.name))) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) await walk(child, inTests || TEST_FOLDER.test(entry.name));
      else if (entry.isFile() && languageOf(child) && !/\.(d\.ts|min\.js)$/.test(entry.name) && !TEST_FILE.test(entry.name)) {
        if ((await stat(child)).size <= MAX_FILE) files.push(child);
      } else if (entry.isFile() && isPromptFile(relative(root, child)) && (await stat(child)).size <= MAX_FILE) texts.push(child);
      else if (entry.isFile() && isConfigFile(child) && !inTests && (await stat(child)).size <= MAX_FILE) configs.push(child);
    }
  }
  for (const p of paths) await walk((root = p));
  const found: FoundPrompt[] = [];
  const sources = new Map<string, string>();
  for (const file of [...new Set(files)].sort()) sources.set(file, await readFile(file, "utf8"));
  // the models any file gives the model as tools
  const uses = new Set([...sources.values()].flatMap((source) => [...toolUses(source)]));
  // told apart by language: a Python file's Ticket says nothing about a constant Ticket in TypeScript
  const answers = { python: new Set<string>(), js: new Set<string>() };
  for (const [file, source] of sources) for (const name of answerUses(source, file)) answers[languageOf(file)!].add(name);
  for (const [file, source] of sources) {
    const rel = relative(process.cwd(), file).split(sep).join("/") || file;
    found.push(...scanSource(source, rel, uses, answers[languageOf(file)!], sure));
  }
  markFormat(found, [...sources].filter(([file]) => languageOf(file) === "js").map(([, source]) => source));
  const blocks = jinjaSettings([...sources].filter(([file]) => languageOf(file) === "python").map(([, source]) => source));
  for (const file of [...new Set(texts)].sort()) {
    const whole = await readFile(file, "utf8");
    const text = withoutFrontMatter(whole);
    const { vars, single, jinja, unreadable } = readPromptFile(text, includeFrom((path) => readFileSync(path, "utf8")), relative(process.cwd(), file));
    if (!looksLikePrompt(text, "prompt", vars)) continue;
    const rel = relative(process.cwd(), file).split(sep).join("/") || file;
    found.push({ file: rel, line: 1, name: "", whole: true, vars, preview: preview(text), ...(hasFrontMatter(whole) ? { front: true as const } : {}), ...(single ? { single } : {}), ...(jinja ? { jinja: blocks } : {}), ...(unreadable ? { unreadable } : {}) });
  }
  for (const file of [...new Set(configs)].sort()) {
    const rel = relative(process.cwd(), file).split(sep).join("/") || file;
    const text = await readFile(file, "utf8");
    const tools = toolFile(text, rel);
    if (tools) found.push({ file: rel, line: 1, name: "", vars: [], preview: "", tools });
    for (const p of configPrompts(text, rel, (text, key) => looksLikePrompt(text, key, []))) {
      const { vars, single, jinja, unreadable } = readPromptFile(p.text, includeFrom((path) => readFileSync(path, "utf8")), relative(process.cwd(), file));
      found.push({ file: rel, line: p.line, name: p.name, config: true, vars, preview: preview(p.text), ...(single ? { single } : {}), ...(jinja ? { jinja: blocks } : {}), ...(unreadable ? { unreadable } : {}) });
    }
  }
  return withoutRepeats(found);
}

/** What a test file in a folder that is `up` from here says to test this prompt. */
export function promptRef(p: FoundPrompt, up: string): string {
  return `{ file: ${up}/${p.file}${p.name ? `, name: ${p.name}` : ""}${p.single ? ", format: true" : p.jinja ? `, jinja: ${jinjaSetting(p.jinja)}` : ""}${p.front ? ", front-matter: false" : ""} }`;
}

/** The report: each prompt with the line to put in a test file in ./regressly. */
export function formatScan(found: FoundPrompt[], testsDir = "regressly"): string {
  const up = testsDir.split("/").filter(Boolean).map(() => "..").join("/");
  const toolLists = found.filter((p) => p.tools);
  const answers = found.filter((p) => p.answer);
  const whole = found.filter((p) => p.whole);
  const config = found.filter((p) => p.config);
  found = found.filter((p) => !p.tools && !p.answer && !p.whole && !p.config);
  if (!found.length && !toolLists.length && !answers.length && !whole.length && !config.length) return "No prompts found in Python or JS/TS code, in YAML or JSON files, or in files whose name or folder says prompt. If the app keeps one elsewhere, point a test at it with prompt: { file: path }.";
  const readable = found.filter((p) => !p.unreadable);
  const unreadable = found.filter((p) => p.unreadable);
  const lines: string[] = [];
  if (readable.length) {
    lines.push(`Found ${readable.length} prompt${readable.length === 1 ? "" : "s"} regressly can read from the code:`, "");
    for (const p of readable) {
      const vars = p.vars.map((v) => (p.filled?.[v] ? `${v} = ${shortCode(p.filled[v])}` : v));
      const notes = [...(vars.length ? [`vars: ${vars.join(", ")}`] : []), ...(p.single ? [`with format: true: ${p.single.join(", ")}`] : []), ...(p.uses?.length ? [`built from: ${p.uses.join(", ")}`] : []),
        ...(p.returns ? [`returns a prompt in ${p.returns} places; this is the first, add return: 2 (and so on) to test another`] : []),
        ...(p.tested ? [`tested in ${p.tested.join(", ")}`] : [])];
      lines.push(`  ${p.file}:${p.line}  ${p.name}${notes.length ? `  (${notes.join("; ")})` : ""}`);
      lines.push(`    "${p.preview}"`);
      lines.push(`    prompt: ${promptRef(p, up)}`, "");
    }
  }
  if (unreadable.length) {
    const one = unreadable.length === 1;
    lines.push(`${unreadable.length} more ${one ? "looks like a prompt but is" : "look like prompts but are"} built with code, so a test needs a copy:`, "");
    for (const p of unreadable) lines.push(`  ${p.file}:${p.line}  ${p.name}: ${p.unreadable}`);
    lines.push("");
  }
  const files = whole.filter((p) => !p.unreadable);
  if (files.length) {
    lines.push(`Found ${files.length} prompt${files.length === 1 ? " in a file of its" : "s in files of their"} own:`, "");
    for (const p of files) {
      const notes = [...(p.vars.length ? [`vars: ${p.vars.join(", ")}`] : []), ...(p.single ? [`with format: true: ${p.single.join(", ")}`] : []), ...(p.tested ? [`tested in ${p.tested.join(", ")}`] : [])];
      lines.push(`  ${p.file}${notes.length ? `  (${notes.join("; ")})` : ""}`, `    "${p.preview}"`, `    prompt: ${promptRef(p, up)}`, "");
    }
  }
  const templates = whole.filter((p) => p.unreadable);
  if (templates.length) {
    lines.push(`${templates.length} more prompt file${templates.length === 1 ? " needs" : "s need"} the app's template language, so a test needs the finished text:`, "");
    for (const p of templates) lines.push(`  ${p.file}: ${p.unreadable}`);
    lines.push("");
  }
  const inConfig = config.filter((p) => !p.unreadable);
  if (inConfig.length) {
    lines.push(`Found ${inConfig.length} prompt${inConfig.length === 1 ? "" : "s"} in YAML or JSON files:`, "");
    for (const p of inConfig) {
      const notes = [...(p.vars.length ? [`vars: ${p.vars.join(", ")}`] : []), ...(p.single ? [`with format: true: ${p.single.join(", ")}`] : []), ...(p.tested ? [`tested in ${p.tested.join(", ")}`] : [])];
      lines.push(`  ${p.file}:${p.line}  ${p.name}${notes.length ? `  (${notes.join("; ")})` : ""}`, `    "${p.preview}"`, `    prompt: ${promptRef(p, up)}`, "");
    }
  }
  const configTemplates = config.filter((p) => p.unreadable);
  if (configTemplates.length) {
    lines.push(`${configTemplates.length} more in YAML or JSON files ${configTemplates.length === 1 ? "needs" : "need"} the app's template language, so a test needs the finished text:`, "");
    for (const p of configTemplates) lines.push(`  ${p.file}:${p.line}  ${p.name}: ${p.unreadable}`);
    lines.push("");
  }
  if (!found.length && !whole.length && !config.length) lines.push("No prompts found in Python or JS/TS code.", "");
  const readableTools = toolLists.filter((t) => !t.unreadable);
  if (readableTools.length) {
    lines.push(`Found ${readableTools.length} tool list${readableTools.length === 1 ? "" : "s"} the app gives the model:`, "");
    for (const t of readableTools) {
      lines.push(`  ${t.file}${t.name ? `:${t.line}  ${t.name}` : ""}  (${t.tools!.length} tool${t.tools!.length === 1 ? "" : "s"}: ${t.tools!.join(", ")})`);
      lines.push(`    tools: { file: ${up}/${t.file}${t.name ? `, name: ${t.name}` : ""}${t.strict ? ", strict: true" : ""} }`, "");
    }
  }
  const builtTools = toolLists.filter((t) => t.unreadable);
  if (builtTools.length) {
    const one = builtTools.length === 1;
    lines.push(`${builtTools.length} ${one ? "tool list is" : "tool lists are"} built with code regressly can't read, so a test needs a copy in its tools: list:`, "");
    for (const t of builtTools) lines.push(`  ${t.file}:${t.line}  ${t.name}: ${t.unreadable}`);
  }
  const readableAnswers = answers.filter((a) => !a.unreadable);
  if (readableAnswers.length) {
    if (builtTools.length) lines.push("");
    lines.push(`Found ${readableAnswers.length} answer schema${readableAnswers.length === 1 ? "" : "s"} the app asks the model for (use json-schema: with the same value to check the answer):`, "");
    for (const a of readableAnswers) lines.push(`  ${a.file}:${a.line}  ${a.name}`, `    output-schema: { file: ${up}/${a.file}, name: ${a.name} }`, "");
  }
  const builtAnswers = answers.filter((a) => a.unreadable);
  if (builtAnswers.length) {
    if (lines.at(-1) !== "") lines.push("");
    lines.push(`${builtAnswers.length} answer schema${builtAnswers.length === 1 ? "" : "s"} regressly can't read, so a test needs the JSON Schema written out:`, "");
    for (const a of builtAnswers) lines.push(`  ${a.file}:${a.line}  ${a.name}: ${a.unreadable}`);
  }
  return lines.join("\n").trimEnd();
}

import { guessLanguage, LANGUAGES, scriptOf } from "./language.js";
import { KINDS, type Kind, linksIn, madeUp, sameLink, siteOf } from "./given.js";
import { markdownIn } from "./markdown.js";
import { blanksIn, emojiIn, repeatsIn } from "./slips.js";
import { closest } from "./typo.js";
import { schemaErrors, SchemaError, validateSchema, type Schema } from "./schema.js";

/**
 * Exact checks: fast, free and deterministic. Each one looks at the model's answer and says pass or fail, with a
 * reason a person can read in a CI log.
 */
export type Check =
  | { type: "contains"; value: string; ignoreCase: boolean }
  /** None of these texts may appear, e.g. phrases the app must never say. `not-icontains` ignores case. */
  | { type: "not-contains"; values: string[]; ignoreCase: boolean }
  /** Every one of these texts must appear, e.g. the section headings of a fixed output format. `icontains-all` ignores case. */
  | { type: "contains-all"; values: string[]; ignoreCase?: true }
  /** At least one of these must appear, e.g. the ways a model may phrase a refusal. `icontains-any` ignores case. */
  | { type: "contains-any"; values: string[]; ignoreCase?: true }
  | { type: "equals"; value: string }
  /** The answer (after leading spaces) begins with one of these, e.g. "Yes" or "No" before the explanation. */
  | { type: "starts-with"; values: string[] }
  | { type: "not-starts-with"; values: string[] }
  | { type: "ends-with"; values: string[] }
  /** The whole answer is one of these labels, e.g. a classifier's categories. Ignores case, quotes and a final period. */
  | { type: "one-of"; values: string[] }
  | { type: "regex"; value: string; flags: string }
  /** Fails when the pattern matches anywhere, e.g. no bullet points: `not-regex: /^\s*[-*] /m`. */
  | { type: "not-regex"; value: string; flags: string }
  | { type: "max-words"; value: number }
  | { type: "max-sentences"; value: number }
  | { type: "min-sentences"; value: number }
  | { type: "min-words"; value: number }
  /** Length limits in characters, e.g. an SMS, a tweet or a title field. Counts letters, not bytes; ends trimmed. */
  | { type: "max-chars"; value: number }
  | { type: "min-chars"; value: number }
  | { type: "json"; keys: string[] }
  /** The answer is JSON that fits a JSON Schema; see schema.ts. */
  | { type: "json-schema"; schema: Schema }
  /**
   * One field of a JSON answer, e.g. `{ path: ticket.priority, equals: high }` or `{ path: score, min: 0, max: 1 }`.
   * With only a path, the field just has to be there. `match` holds icontains, regex, min and max. In `segments`, null
   * is `[*]`: every item of the list.
   */
  | { type: "json-field"; path: string; segments: Segment[]; equals?: unknown; oneOf?: unknown[]; contains?: string; items?: [least?: number, most?: number]; match?: Record<string, unknown> }
  /** Shares enough words with a reference answer: cosine similarity of word counts, 0 to 1. */
  | { type: "similar-to"; value: string; threshold: number }
  /** Written in one of these languages (codes like "en", "hi"); see language.ts. */
  | { type: "language"; value: string[] }
  /** The model answered within this many milliseconds. Checked in run.ts, which has the timing. */
  | { type: "max-ms"; value: number }
  /** The model's answer cost at most this many US dollars (the judge's calls not included). Checked in run.ts. */
  | { type: "max-cost"; value: number }
  /**
   * The model asked to call this tool (from the file's `tools:`), and when `args` is given, with at least these
   * arguments. With `times`, exactly that many calls match. Checked in run.ts, which has the tool calls.
   */
  | { type: "tool-call"; name: string; args?: Record<string, unknown>; times?: number }
  /** The model called none of these tools; with no names, no tool at all. */
  | { type: "no-tool-call"; names: string[] }
  /** All of these tools were called, and the first call of each came after the results of the one before it in the list. */
  | { type: "tool-order"; names: string[] }
  /** Every call names a tool the model was offered, with arguments that fit that tool's schema. */
  | { type: "valid-tool-calls" }
  /** The model asked for at most this many tool calls, on the way to its answer. */
  | { type: "max-tool-calls"; value: number }
  /** The answer has no number, link or email address that the model wasn't sent; see given.ts. Checked in run.ts, which has the prompt. */
  | { type: "no-new"; kinds: Kind[] }
  /** Every link in the answer goes to one of these sites, or into this part of one: acme.com, acme.com/help. */
  | { type: "links-to"; sites: string[] }
  /** The answer is plain text: no **bold**, headings, bullets, code, links or tables; see markdown.ts. */
  | { type: "no-markdown" }
  /** At least one of these checks passes, e.g. the answer names the refund window, or asks for the order number. */
  | { type: "no-placeholders" }
  | { type: "no-emoji" }
  | { type: "no-repeats" }
  | { type: "any-of"; checks: Check[] }
  /** A script of the project looks at the answer; see exec.ts. */
  | { type: "run"; command: string }
  /** Graded by a model against a rule in plain words; see judge.ts. */
  | { type: "judge"; rule: string };

/** One step of a json-field path: a key, a place in a list, or null for every item of a list. */
export type Segment = string | number | null;

export interface CheckResult {
  check: string;
  pass: boolean;
  /** Why it failed, e.g. 'answer does not contain "30 days"'. */
  reason?: string;
}

export class CheckError extends Error {}

/** Text to look for. YAML reads a bare 30 or true as a number or a boolean, and both can be what an answer says. */
const isText = (v: unknown): v is string | number | boolean => (typeof v === "string" && v !== "") || typeof v === "number" || typeof v === "boolean";
const isLabel = (v: unknown) => isText(v) && String(v).trim() !== "";

// a new check also goes in schemas/test-file.json, which editors read
export const TYPES = ["contains", "icontains", "not-contains", "not-icontains", "contains-all", "contains-any", "icontains-all", "icontains-any", "equals", "one-of", "starts-with", "not-starts-with", "ends-with", "regex", "not-regex", "max-sentences", "min-sentences", "max-words", "min-words", "max-chars", "min-chars", "json", "json-schema", "json-field", "similar-to", "language", "max-ms", "max-cost", "tool-call", "no-tool-call", "tool-order", "max-tool-calls", "valid-tool-calls", "no-new", "links-to", "no-markdown", "no-repeats", "no-emoji", "no-placeholders", "any-of", "run", "judge"] as const;

/** The checks with those inside an any-of in its place, to look for one kind of check wherever it is. */
export function flatChecks(checks: Check[]): Check[] {
  return checks.flatMap((c) => (c.type === "any-of" ? flatChecks(c.checks) : [c]));
}

function wholeNumber(value: unknown, where: string, type: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new CheckError(`${where}: "${type}" needs a whole number, got ${JSON.stringify(value)}`);
  return n;
}

function itemCount(value: unknown, what: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || value === "" || value === null) throw new CheckError(`${what} needs a whole number, got ${JSON.stringify(value)}`);
  return n;
}

/** Turn one `expect` entry from YAML (e.g. `{ contains: "30 days" }`) into a Check. */
export function parseCheck(entry: unknown, where: string): Check {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new CheckError(`${where}: write each check as "name: value", e.g. "- contains: 30 days"`);
  }
  const keys = Object.keys(entry);
  if (keys.length !== 1) throw new CheckError(`${where}: put one check per list item (found ${keys.join(", ")})`);
  const type = keys[0];
  const value = (entry as Record<string, unknown>)[type];
  switch (type) {
    case "contains":
    case "icontains":
      // every answer contains the empty text, so such a check would never fail
      if (!isText(value)) throw new CheckError(`${where}: "${type}" needs text${value === "" ? ", and this one is empty" : ""}`);
      return { type: "contains", value: String(value), ignoreCase: type === "icontains" };
    case "not-contains":
    case "not-icontains": {
      const list = Array.isArray(value) ? value : [value];
      if (!list.length || !list.every(isText)) {
        throw new CheckError(`${where}: "${type}" needs text or a list of texts, e.g. "${type}: [As an AI, I cannot]"`);
      }
      return { type: "not-contains", values: list.map(String), ignoreCase: type === "not-icontains" };
    }
    case "contains-all":
    case "contains-any":
    case "icontains-all":
    case "icontains-any":
      if (!Array.isArray(value) || !value.length || !value.every(isText)) {
        throw new CheckError(`${where}: "${type}" needs a list of texts, e.g. "${type}: [MAIN POINTS:, TAKEAWAYS:]"`);
      }
      return { type: type.endsWith("-all") ? "contains-all" : "contains-any", values: value.map(String), ...(type.startsWith("i") ? { ignoreCase: true as const } : {}) };
    case "equals":
      if (value !== "" && !isText(value)) throw new CheckError(`${where}: "equals" needs text`);
      return { type, value: String(value) };
    case "one-of":
      if (!Array.isArray(value) || !value.length || !value.every(isLabel)) {
        throw new CheckError(`${where}: "one-of" needs a list of allowed answers, e.g. "one-of: [positive, negative, neutral]"`);
      }
      return { type, values: value.map(String) };
    case "starts-with": {
      const list = Array.isArray(value) ? value : [value];
      if (!list.length || !list.every(isLabel)) {
        throw new CheckError(`${where}: "starts-with" needs text or a list of texts, e.g. "starts-with: [Yes, No]"`);
      }
      return { type, values: list.map(String) };
    }
    case "ends-with": {
      const list = Array.isArray(value) ? value : [value];
      if (!list.length || !list.every(isLabel)) throw new CheckError(`${where}: "ends-with" needs text or a list of texts, e.g. "ends-with: [Kind regards, Best wishes]"`);
      return { type, values: list.map(String) };
    }
    case "not-starts-with": {
      const list = Array.isArray(value) ? value : [value];
      if (!list.length || !list.every(isLabel)) throw new CheckError(`${where}: "not-starts-with" needs text or a list of texts, e.g. "not-starts-with: [Sure, Certainly]"`);
      return { type, values: list.map(String) };
    }
    case "regex":
    case "not-regex": {
      if (typeof value !== "string" || !value) throw new CheckError(`${where}: "${type}" needs a pattern`);
      const slashed = /^\/(.*)\/([a-z]*)$/s.exec(value);
      const [pattern, flags] = slashed ? [slashed[1], slashed[2]] : [value, ""];
      try {
        new RegExp(pattern, flags);
      } catch (error) {
        throw new CheckError(`${where}: the regex is not valid: ${(error as Error).message}`);
      }
      return { type, value: pattern, flags };
    }
    case "max-sentences":
    case "min-sentences":
    case "max-words":
    case "min-words":
    case "max-chars":
    case "min-chars":
    case "max-tool-calls":
      return { type, value: wholeNumber(value, where, type) };
    case "max-ms": {
      const ms = wholeNumber(value, where, type);
      if (!ms) throw new CheckError(`${where}: "max-ms" needs a time above 0 in milliseconds, e.g. "max-ms: 3000"`);
      return { type, value: ms };
    }
    case "max-cost": {
      const amount = typeof value === "string" ? Number(value.replace(/^\$/, "")) : Number(value);
      if (!(amount > 0) || !Number.isFinite(amount)) throw new CheckError(`${where}: "max-cost" needs US dollars above 0, e.g. "max-cost: 0.002"`);
      return { type, value: amount };
    }
    case "json":
      if (value === true) return { type, keys: [] };
      if (Array.isArray(value) && value.every((k) => typeof k === "string")) return { type, keys: value };
      throw new CheckError(`${where}: "json" takes true, or a list of keys the object must have`);
    case "json-schema":
      try {
        validateSchema(value);
      } catch (error) {
        if (error instanceof SchemaError) throw new CheckError(`${where}: ${error.message}`);
        throw error;
      }
      return { type, schema: value };
    case "json-field": {
      const spec = value as Record<string, unknown>;
      const example = `e.g. "json-field: { path: ticket.priority, equals: high }"`;
      if (!spec || typeof spec !== "object" || Array.isArray(spec) || typeof spec.path !== "string") {
        throw new CheckError(`${where}: "json-field" needs a path, ${example}`);
      }
      const kinds = ["equals", "one-of", "contains", "icontains", "regex", "min", "max", "min-items", "max-items"];
      const extra = Object.keys(spec).filter((k) => k !== "path" && !kinds.includes(k));
      if (extra.length) throw new CheckError(`${where}: "json-field" takes path with ${kinds.join(", ")}, not ${extra.join(", ")}`);
      const tests = kinds.filter((k) => k in spec);
      const pair = (...of: string[]) => tests.every((k) => of.includes(k));
      if (tests.length > 1 && !pair("min", "max") && !pair("min-items", "max-items")) throw new CheckError(`${where}: "json-field" takes one of ${kinds.join(", ")} (only min and max go together, and min-items and max-items; found ${tests.join(", ")})`);
      const [least, most] = ["min-items", "max-items"].map((k) => (k in spec ? itemCount(spec[k], `${where}: "json-field" ${k}`) : undefined));
      const match = Object.fromEntries(tests.filter((k) => ["icontains", "regex", "min", "max"].includes(k)).map((k) => [k, spec[k]]));
      for (const [k, v] of Object.entries(match)) if (v === undefined || v === null) throw new CheckError(`${where}: "json-field" ${k} needs a value`);
      if (Object.keys(match).length) checkMatcher(match, `${where}: "json-field"`);
      if ("one-of" in spec && (!Array.isArray(spec["one-of"]) || !spec["one-of"].length)) throw new CheckError(`${where}: "json-field" one-of needs a list of values`);
      if ("contains" in spec && typeof spec.contains !== "string" && typeof spec.contains !== "number") throw new CheckError(`${where}: "json-field" contains needs text`);
      return {
        type,
        path: spec.path,
        segments: parsePath(spec.path, where),
        ...("equals" in spec ? { equals: spec.equals } : {}),
        ...("one-of" in spec ? { oneOf: spec["one-of"] as unknown[] } : {}),
        ...("contains" in spec ? { contains: String(spec.contains) } : {}),
        ...(least === undefined && most === undefined ? {} : { items: [least, most] as [number?, number?] }),
        ...(Object.keys(match).length ? { match } : {}),
      };
    }
    case "similar-to": {
      const spec = typeof value === "string" ? { text: value } : (value as Record<string, unknown>);
      if (!spec || typeof spec !== "object" || typeof spec.text !== "string" || !spec.text.trim()) {
        throw new CheckError(`${where}: "similar-to" needs a reference answer, or { text: ..., threshold: 0.6 }`);
      }
      const threshold = spec.threshold === undefined ? 0.6 : Number(spec.threshold);
      if (!(threshold > 0 && threshold <= 1)) throw new CheckError(`${where}: "similar-to" threshold must be above 0 and at most 1`);
      return { type, value: spec.text, threshold };
    }
    case "language": {
      const codes = (Array.isArray(value) ? value : [value]).map((v) => String(v).toLowerCase());
      const unknown = codes.filter((c) => !Object.hasOwn(LANGUAGES, c));
      if (!codes.length || unknown.length) {
        throw new CheckError(`${where}: "language" takes a code or a list of codes. Known: ${Object.keys(LANGUAGES).join(", ")}`);
      }
      return { type, value: codes };
    }
    case "tool-call": {
      if (typeof value === "string" && value.trim()) return { type, name: value.trim() };
      const spec = value as Record<string, unknown>;
      const example = `e.g. "tool-call: get_order" or "tool-call: { name: get_order, args: { order_id: '123' } }"`;
      if (!spec || typeof spec !== "object" || Array.isArray(spec) || typeof spec.name !== "string" || !spec.name.trim()) throw new CheckError(`${where}: "tool-call" needs a tool name, ${example}`);
      const extra = Object.keys(spec).filter((k) => k !== "name" && k !== "args" && k !== "times");
      if (extra.length) throw new CheckError(`${where}: "tool-call" takes name, args and times, not ${extra.join(", ")}`);
      if (spec.args !== undefined && (!spec.args || typeof spec.args !== "object" || Array.isArray(spec.args))) throw new CheckError(`${where}: "tool-call" args must be a map of argument: value, ${example}`);
      for (const [arg, want] of Object.entries((spec.args ?? {}) as Record<string, unknown>)) checkMatcher(want, `${where}: "tool-call" args.${arg}`);
      if (spec.times !== undefined && !(Number.isInteger(spec.times) && (spec.times as number) >= 1)) throw new CheckError(`${where}: "tool-call" times must be a whole number from 1 (for none, use no-tool-call), got ${JSON.stringify(spec.times)}`);
      return { type, name: spec.name.trim(), ...(spec.args ? { args: spec.args as Record<string, unknown> } : {}), ...(spec.times ? { times: spec.times as number } : {}) };
    }
    case "no-tool-call": {
      if (value === true) return { type, names: [] };
      const list = Array.isArray(value) ? value : [value];
      if (!list.length || !list.every((v) => typeof v === "string" && v.trim())) {
        throw new CheckError(`${where}: "no-tool-call" takes true (no tool at all) or tool names, e.g. "no-tool-call: [refund_order]"`);
      }
      return { type, names: list.map((v) => (v as string).trim()) };
    }
    case "valid-tool-calls":
      if (value !== true) throw new CheckError(`${where}: "valid-tool-calls" takes true`);
      return { type };
    case "tool-order": {
      if (!Array.isArray(value) || value.length < 2 || !value.every((v) => typeof v === "string" && v.trim())) {
        throw new CheckError(`${where}: "tool-order" needs a list of two or more tools, in the order they must be called, e.g. "tool-order: [check_identity, refund_order]"`);
      }
      const names = value.map((v) => (v as string).trim());
      const twice = names.find((n, i) => names.indexOf(n) !== i);
      if (twice) throw new CheckError(`${where}: "tool-order" looks at the first call of each tool, so it can name ${twice} only once`);
      return { type, names };
    }
    case "no-new": {
      const kinds = Array.isArray(value) ? value : [value];
      if (!kinds.length || !kinds.every((k) => KINDS.includes(k))) throw new CheckError(`${where}: "no-new" takes what the answer must not make up: ${KINDS.join(", ")}, e.g. "no-new: [numbers, links]"`);
      return { type, kinds };
    }
    case "links-to": {
      const list = Array.isArray(value) ? value : [value];
      if (!list.length || !list.every((v) => typeof v === "string" && /^[^\s/]+\.[^\s/]+(\/\S*)?$/.test(sameLink(v.trim())))) {
        throw new CheckError(`${where}: "links-to" needs a site or a list of sites, e.g. "links-to: [acme.com, github.com/acme]"`);
      }
      return { type, sites: list.map((v) => sameLink((v as string).trim())) };
    }
    case "no-markdown":
    case "no-placeholders":
    case "no-emoji":
    case "no-repeats":
      if (value !== true) throw new CheckError(`${where}: "${type}" takes true`);
      return { type };
    case "any-of":
      if (!Array.isArray(value) || value.length < 2) {
        throw new CheckError(`${where}: "any-of" needs a list of two or more checks, e.g. "any-of: [{ icontains: 30 days }, { regex: /order (number|id)/i }]"`);
      }
      return { type, checks: value.map((v, i) => parseCheck(v, `${where}, any-of ${i + 1}`)) };
    case "run":
      if (typeof value !== "string" || !value.trim()) throw new CheckError(`${where}: "run" needs a command that reads the answer, e.g. "run: node regressly/valid-sql.mjs"`);
      return { type, command: value.trim() };
    case "judge":
      if (typeof value !== "string" || !value.trim()) throw new CheckError(`${where}: "judge" needs a rule in words, e.g. "judge: answers politely"`);
      return { type, rule: value.trim() };
    default:
      const meant = closest(type, TYPES);
      throw new CheckError(`${where}: unknown check "${type}". ${meant ? `Did you mean "${meant}"? ` : ""}Checks: ${TYPES.join(", ")}`);
  }
}

export function describe(check: Check): string {
  switch (check.type) {
    case "contains":
      return `${check.ignoreCase ? "icontains" : "contains"} "${check.value}"`;
    case "not-contains":
      return `${check.ignoreCase ? "not-icontains" : "not-contains"} ${check.values.map((v) => `"${shorten(v, 30)}"`).join(", ")}`;
    case "contains-all":
    case "contains-any":
      return `${check.ignoreCase ? "i" : ""}${check.type} ${check.values.map((v) => `"${shorten(v, 30)}"`).join(", ")}`;
    case "equals":
      return `equals "${check.value}"`;
    case "ends-with":
      return `ends-with ${check.values.map((v) => `"${shorten(v, 30)}"`).join(" or ")}`;
    case "not-starts-with":
      return `not-starts-with ${check.values.map((v) => `"${shorten(v, 30)}"`).join(" or ")}`;
    case "starts-with":
      return `starts-with ${check.values.map((v) => `"${shorten(v, 30)}"`).join(" or ")}`;
    case "one-of":
      return `one-of ${check.values.map((v) => `"${shorten(v, 20)}"`).join(", ")}`;
    case "regex":
    case "not-regex":
      return `${check.type} /${check.value}/${check.flags}`;
    case "max-sentences":
    case "min-sentences":
    case "max-words":
    case "min-words":
    case "max-chars":
    case "min-chars":
    case "max-tool-calls":
    case "max-ms":
      return `${check.type} ${check.value}`;
    case "max-cost":
      return `max-cost ${dollars(check.value)}`;
    case "json":
      return check.keys.length ? `json with ${check.keys.join(", ")}` : "valid json";
    case "json-schema":
      return "json-schema";
    case "json-field": {
      const at = `json-field ${check.path}`;
      if ("equals" in check) return `${at} = ${shorten(JSON.stringify(check.equals), 30)}`;
      if (check.oneOf) return `${at} one-of ${check.oneOf.map((v) => shorten(JSON.stringify(v), 20)).join(", ")}`;
      if (check.contains !== undefined) return `${at} contains "${shorten(check.contains, 30)}"`;
      if (check.items) return `${at} with ${itemsWanted(check.items)}`;
      if (check.match) return `${at} ${describeWant(check.match, 30)}`;
      return `${at} exists`;
    }
    case "language":
      return `language ${check.value.join(" or ")}`;
    case "similar-to":
      return `similar-to "${shorten(check.value, 40)}" >= ${check.threshold}`;
    case "tool-call": {
      const args = Object.entries(check.args ?? {}).map(([k, v]) => (isMatcher(v) && !("equals" in v) ? `${k} ${describeWant(v)}` : `${k}=${describeWant(v)}`));
      return `tool-call ${check.name}${args.length ? ` with ${args.join(", ")}` : ""}${check.times ? ` ${times(check.times)}` : ""}`;
    }
    case "no-tool-call":
      return check.names.length ? `no-tool-call ${check.names.join(", ")}` : "no-tool-call";
    case "valid-tool-calls":
      return "valid-tool-calls";
    case "tool-order":
      return `tool-order ${check.names.join(", ")}`;
    case "no-new":
      return `no-new ${check.kinds.join(", ")}`;
    case "links-to":
      return `links-to ${check.sites.join(", ")}`;
    case "no-markdown":
    case "no-placeholders":
    case "no-emoji":
    case "no-repeats":
      return check.type;
    case "any-of":
      return `any-of (${check.checks.map(describe).join(" | ")})`;
    case "run":
      return `run "${shorten(check.command, 60)}"`;
    case "judge":
      return `judge "${shorten(check.rule, 50)}"`;
  }
}

const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

/** A tool call as a person reads it: get_order({"order_id":"123"}). */
export function formatToolCall(call: { name: string; input: unknown }, max = 80): string {
  const args = typeof call.input === "string" ? call.input : JSON.stringify(call.input);
  return `${call.name}(${shorten(args ?? "", max)})`;
}

/** The answer text followed by one line per tool call, for reports: "[called get_order({"order_id":"123"})]". */
export function answerWithCalls(output: string, calls: { name: string; input: unknown }[] = [], max = 2000): string {
  return [output, ...calls.map((c) => `[called ${formatToolCall(c, max)}]`)].filter((part) => part.trim()).join("\n");
}

/** The tool checks, which look at the tool calls instead of the answer text. */
export type ToolCheck = Extract<Check, { type: "tool-call" | "no-tool-call" | "tool-order" | "max-tool-calls" | "valid-tool-calls" }>;
export const isToolCheck = (check: Check): check is ToolCheck => /tool/.test(check.type);

/** `together` marks a call made in the same message as the one before it. `tools` are those the model was offered. */
export function runToolCheck(check: ToolCheck, calls: { name: string; input: unknown; together?: true }[], output: string, tools: { name: string; schema: Schema }[] = []): CheckResult {
  const name = describe(check);
  const fail = (reason: string): CheckResult => ({ check: name, pass: false, reason });
  if (check.type === "no-tool-call") {
    const bad = calls.filter((c) => !check.names.length || check.names.includes(c.name));
    return bad.length ? fail(`the model called ${bad.map((c) => formatToolCall(c, 60)).join(", ")}`) : { check: name, pass: true };
  }
  if (check.type === "valid-tool-calls") {
    const problems = calls.flatMap((call) => {
      const tool = tools.find((t) => t.name === call.name);
      if (!tool) return [`the model called ${call.name}, which is not one of its tools`];
      if (typeof call.input === "string") return [`${call.name}'s arguments are not valid JSON: "${shorten(call.input, 40)}"`];
      return schemaErrors(tool.schema, call.input, call.name);
    });
    const more = problems.length > 3 ? ` (and ${problems.length - 3} more)` : "";
    return problems.length ? fail(problems.slice(0, 3).join("; ") + more) : { check: name, pass: true };
  }
  if (check.type === "max-tool-calls") {
    if (calls.length <= check.value) return { check: name, pass: true };
    const counts = [...new Set(calls.map((c) => c.name))].map((n) => `${n} ${times(calls.filter((c) => c.name === n).length)}`);
    return fail(`the model made ${calls.length} tool calls (max ${check.value}): ${counts.join(", ")}`);
  }
  if (!calls.length) return fail(`the model called no tool${output.trim() ? ` (it answered "${shorten(output, 50)}")` : ""}`);
  if (check.type === "tool-order") {
    // which message each call was in: a call made next to another one can't have waited for its result
    let message = 0;
    const at = calls.map((c, i) => (i && !c.together ? ++message : message));
    const firsts = check.names.map((n) => calls.findIndex((c) => c.name === n));
    const missing = check.names.find((_, i) => firsts[i] < 0);
    if (missing) return fail(`the model called ${[...new Set(calls.map((c) => c.name))].join(", ")}, not ${missing}`);
    for (let i = 1; i < firsts.length; i++) {
      const [before, after] = [firsts[i - 1], firsts[i]];
      if (at[after] > at[before]) continue;
      return fail(`the model called ${check.names[i]} ${at[after] === at[before] ? "at the same time as" : "before"} ${check.names[i - 1]}`);
    }
    return { check: name, pass: true };
  }
  const mine = calls.filter((c) => c.name === check.name);
  if (!mine.length) return fail(`the model called ${[...new Set(calls.map((c) => c.name))].join(", ")}, not ${check.name}`);
  if (check.times) {
    const n = mine.filter((c) => !argumentProblem(c, check.args ?? {})).length;
    if (n === check.times) return { check: name, pass: true };
    // no call matches: the reason below says what was wrong with the first one
    if (n) return fail(`the model called ${check.name}${check.args ? " with these arguments" : ""} ${times(n)}, not ${times(check.times)}: ${mine.map((c) => formatToolCall(c, 60)).join(", ")}`);
  }
  if (!check.args) return { check: name, pass: true };
  // passes if any call of this tool has every expected argument; otherwise explain the first call
  let first: string | undefined;
  for (const call of mine) {
    const problem = argumentProblem(call, check.args);
    if (!problem) return { check: name, pass: true };
    first ??= problem;
  }
  return fail(first + (mine.length > 1 ? ` (and in ${mine.length - 1} more call${mine.length > 2 ? "s" : ""})` : ""));
}

/**
 * An argument value in `tool-call: { args }` is matched exactly, unless it is a map made only of these keys:
 * `{ regex: "^par" }`, `{ contains: text }`, `{ icontains: text }`, `{ one-of: [a, b] }`, `{ min: 1, max: 5 }`,
 * `{ exists: true }`, or `{ equals: value }` (to match a map like `{ min: 1 }` exactly).
 */
const MATCHERS = ["regex", "contains", "icontains", "one-of", "min", "max", "exists", "equals"];

export function isMatcher(want: unknown): want is Record<string, unknown> {
  if (!want || typeof want !== "object" || Array.isArray(want)) return false;
  const keys = Object.keys(want);
  return keys.length > 0 && keys.every((k) => MATCHERS.includes(k));
}

export function checkMatcher(want: unknown, where: string): void {
  if (!isMatcher(want)) return;
  const m = want;
  const keys = Object.keys(m);
  if (keys.length > 1 && !keys.every((k) => k === "min" || k === "max")) throw new CheckError(`${where}: use one of ${MATCHERS.join(", ")} (only min and max go together)`);
  if (m.regex !== undefined) {
    if (typeof m.regex !== "string") throw new CheckError(`${where}: regex needs a pattern`);
    const { pattern, flags } = splitRegex(m.regex);
    try {
      new RegExp(pattern, flags);
    } catch (error) {
      throw new CheckError(`${where}: the regex is not valid: ${(error as Error).message}`);
    }
  }
  for (const k of ["contains", "icontains"]) if (m[k] !== undefined && (typeof m[k] !== "string" || !m[k])) throw new CheckError(`${where}: ${k} needs text`);
  if (m["one-of"] !== undefined && (!Array.isArray(m["one-of"]) || !m["one-of"].length)) throw new CheckError(`${where}: one-of needs a list of values`);
  for (const k of ["min", "max"]) if (m[k] !== undefined && typeof m[k] !== "number") throw new CheckError(`${where}: ${k} needs a number`);
  if (m.exists !== undefined && m.exists !== true) throw new CheckError(`${where}: exists takes true (leave the argument out of args if it may be missing)`);
}

function splitRegex(value: string): { pattern: string; flags: string } {
  const slashed = /^\/(.*)\/([a-z]*)$/s.exec(value);
  return slashed ? { pattern: slashed[1], flags: slashed[2] } : { pattern: value, flags: "" };
}

/** How a person reads an expected argument: "123", matches /^par/i, between 1 and 5. */
function describeWant(want: unknown, max = 20): string {
  if (!isMatcher(want)) return shorten(JSON.stringify(want), max);
  if ("equals" in want) return shorten(JSON.stringify(want.equals), max);
  if (want.regex !== undefined) {
    const { pattern, flags } = splitRegex(want.regex as string);
    return `matching /${shorten(pattern, max)}/${flags}`;
  }
  if (want.contains !== undefined) return `containing "${shorten(String(want.contains), max)}"`;
  if (want.icontains !== undefined) return `containing "${shorten(String(want.icontains), max)}" (any case)`;
  if (want["one-of"] !== undefined) return `one of ${(want["one-of"] as unknown[]).map((v) => shorten(JSON.stringify(v), max)).join(", ")}`;
  if (want.exists) return "any value";
  if (want.min !== undefined && want.max !== undefined) return `between ${want.min} and ${want.max}`;
  return want.min !== undefined ? `at least ${want.min}` : `at most ${want.max}`;
}

function matches(got: unknown, want: unknown): boolean {
  if (!isMatcher(want)) return sameJson(got, want);
  if ("equals" in want) return sameJson(got, want.equals);
  if (want.exists) return true;
  if (want["one-of"] !== undefined) return (want["one-of"] as unknown[]).some((v) => sameJson(got, v));
  if (want.min !== undefined || want.max !== undefined) {
    const n = typeof got === "number" ? got : typeof got === "string" && got.trim() !== "" ? Number(got) : NaN;
    return Number.isFinite(n) && (want.min === undefined || n >= (want.min as number)) && (want.max === undefined || n <= (want.max as number));
  }
  const text = typeof got === "string" ? got : JSON.stringify(got);
  if (want.contains !== undefined) return text.includes(want.contains as string);
  if (want.icontains !== undefined) return text.toLowerCase().includes((want.icontains as string).toLowerCase());
  const { pattern, flags } = splitRegex(want.regex as string);
  return new RegExp(pattern, flags).test(text);
}

/** Whether a tool was called with these arguments, matched as in a tool-call check. */
export const calledWith = (call: { name: string; input: unknown }, args: Record<string, unknown>) => !argumentProblem(call, args);

function argumentProblem(call: { name: string; input: unknown }, expected: Record<string, unknown>): string | undefined {
  if (typeof call.input === "string") return `${call.name}'s arguments are not valid JSON: "${shorten(call.input, 40)}"`;
  const input = (call.input && typeof call.input === "object" && !Array.isArray(call.input) ? call.input : {}) as Record<string, unknown>;
  for (const [key, want] of Object.entries(expected)) {
    if (!Object.hasOwn(input, key)) return `${call.name} was called without ${key}`;
    if (!matches(input[key], want)) return `${call.name} was called with ${key} ${shorten(JSON.stringify(input[key]), 30)}, not ${isMatcher(want) && !("equals" in want) ? describeWant(want, 30) : JSON.stringify(isMatcher(want) ? want.equals : want)}`;
  }
  return undefined;
}

function wordCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (word: string) => counts.set(word, (counts.get(word) ?? 0) + 1);
  // \p{M}: the vowel signs of Hindi, Arabic, Thai and others are part of the word. NFC: é is one letter, however it is stored
  for (const word of text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? []) {
    if (NO_SPACES.test(word)) for (const s of new Intl.Segmenter(undefined, { granularity: "word" }).segment(word)) add(s.segment);
    else add(word);
  }
  return counts;
}

/**
 * How much two texts share their words, from 0 (nothing in common) to 1 (the same words, in any order). It
 * catches an answer drifting away from a known good one; it does not understand meaning, so a reworded answer
 * with other words scores low. Use a judge check for meaning.
 */
export function similarity(a: string, b: string): number {
  const x = wordCounts(a);
  const y = wordCounts(b);
  let dot = 0;
  for (const [word, n] of x) dot += n * (y.get(word) ?? 0);
  const norm = (m: Map<string, number>) => Math.sqrt([...m.values()].reduce((t, n) => t + n * n, 0));
  const denominator = norm(x) * norm(y);
  return denominator ? dot / denominator : 0;
}

/** Characters as a person counts them: an emoji or an accented letter is one, whatever its size in bytes. */
export function countChars(text: string): number {
  return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text.trim())].length;
}

/** Scripts written without spaces between words. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

export function countWords(text: string): number {
  let count = 0;
  for (const part of text.split(/\s+/)) {
    // the dash of a bullet, a # or an emoji is no word
    if (!/[\p{L}\p{N}]/u.test(part)) continue;
    // Chinese, Japanese and Thai have no spaces, so a whole paragraph would count as one word
    if (NO_SPACES.test(part)) count += [...new Intl.Segmenter(undefined, { granularity: "word" }).segment(part)].filter((s) => s.isWordLike).length;
    else count++;
  }
  return count;
}

/** What ends in a dot without ending the sentence: Dr. e.g. U.S. J. and the number of a list, "2." or "**2." */
const NO_END = /(?:(?:^|[\s(])(?:Dr|Mrs?|Ms|Mx|Prof|St|Sr|Jr|vs|No|Nr|approx|incl|Inc|Ltd|Co|Fig|Eq|Ch|e\.?g|i\.?e|cf|ca|resp|(?:\p{L}\.)*\p{L})\.|^[\s*_#>-]*\d+[.)])[*_]*\s*$/iu;

/** The sentences of an answer. Each item of a list and each heading is one, though no dot ends it. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  let open = false;
  let tail = "";
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text)) {
    // "Why?" and left: goes on in lower case
    const goesOn = out.length > 0 && (open || /^["'”’)\]*_]*\p{Ll}/u.test(segment));
    if (goesOn) out[out.length - 1] += segment;
    else out.push(segment);
    // only the end counts, and looking at a whole long sentence each time would be slow
    tail = ((goesOn ? tail : "") + segment).slice(-24);
    open = NO_END.test(tail);
  }
  return out.map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
}

/** Models often wrap JSON in a ```json fence. Accept that, since apps usually strip it too. */
export function extractJson(text: string): unknown {
  const fenced = /^\s*(```+|~~~+)[ \t]*(?:json[5c]?)?[ \t]*\r?\n([\s\S]*?)\r?\n?\1\s*$/i.exec(text);
  const line = fenced ? undefined : /^\s*```(?:json[5c]?)?[ \t]*([[{].*[\]}])[ \t]*```\s*$/i.exec(text);
  return JSON.parse((fenced ? fenced[2] : line ? line[1] : text).replace(/^\uFEFF/, ""));
}

/** "ticket.tags[0]" or "$.ticket.tags[0]" -> ["ticket", "tags", 0]. Keys with dots or spaces: ["my key"]. */
export function parsePath(path: string, where: string): Segment[] {
  const segments: Segment[] = [];
  const rest = path.trim().replace(/^\$\.?/, "");
  // [-1] is the last item, [*] every item
  const part = /\.?([^.[\]]+)|\[(-?\d+)\]|\["([^"]*)"\]|\[\*\]/y;
  let at = 0;
  while (at < rest.length) {
    part.lastIndex = at;
    const m = part.exec(rest);
    if (!m || (at === 0 && rest[0] === ".")) throw new CheckError(`${where}: "json-field" path "${path}" is not valid; write it like ticket.tags[0]`);
    segments.push(m[1] ?? (m[2] !== undefined ? Number(m[2]) : (m[3] ?? null)));
    at = part.lastIndex;
  }
  if (!segments.length) throw new CheckError(`${where}: "json-field" needs a path to a field, e.g. ticket.priority`);
  return segments;
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** For the checks that ignore case: models write ’ for ', “ ” for ", a non-breaking space or hyphen, whenever they like. */
function loose(text: string): string {
  return text.normalize("NFC").toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/[\u00A0\u202F]/g, " ").replace(/\u2011/g, "-");
}

/**
 * Why an exact check misses a text that a person sees in the answer: other capitals, a curly quote, a no-break space. Empty
 * when the text isn't there in any form.
 */
function almost(output: string, value: string): string {
  const at = loose(output).indexOf(loose(value));
  if (at < 0) return "";
  // the plain text is as long as the loose one, unless an accent is written as a sign of its own
  const found = loose(output).length === output.length ? output.slice(at, at + loose(value).length) : "";
  const space = /[\u00A0\u202F]/.test(found) && !/[\u00A0\u202F]/.test(value);
  return `, but it has ${space ? "it with a no-break space" : found ? `"${shorten(found, 40)}"` : "it written another way"} (icontains ignores that)`;
}

/** A label as a model tends to write it: "Positive.", `positive`, "positive" all become positive. */
export function label(text: string): string {
  let label = text.trim();
  // the period can be inside or outside the quotes: "positive." and "positive".
  for (let before = ""; before !== label; ) {
    before = label;
    label = label.replace(/^(["'`*_]+)(.*)\1$/s, "$2").replace(/^“(.*)”$/s, "$1").replace(/[.!]$/, "").trim();
  }
  return label.toLowerCase();
}

/** $0.0042, $1.5: two significant digits, enough to see how far over a limit an answer went. */
export function dollars(amount: number): string {
  // above $100 two digits would drop whole dollars, and below a millionth a number is written as 5e-7
  if (amount >= 100) return `$${Math.round(amount)}`;
  const text = String(Number(amount.toPrecision(2)));
  return `$${text.includes("e") ? amount.toFixed(20).replace(/^(0\.0*\d\d?).*$/, "$1").replace(/0$/, "") : text}`;
}

/** Text from a model without the control characters that could move the cursor, clear the screen or color a terminal. */
export function plain(text: string): string {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}

/** The first `max` characters of a text. An emoji is two of them, and half of one shows as a broken character. */
export const cutAt = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : text);

function shorten(text: string, max = 60) {
  return cutAt(plain(text).replace(/\s+/g, " ").trim(), max);
}

/** How a person reads a number of items: "3 items or more", "1 to 5 items". */
function itemsWanted([least, most]: [number?, number?]): string {
  const n = (count: number) => `${count} item${count === 1 ? "" : "s"}`;
  if (least !== undefined && most !== undefined) return least === most ? n(least) : `${least} to ${n(most)}`;
  return least !== undefined ? `${n(least)} or more` : `at most ${n(most!)}`;
}

type FieldCheck = Extract<Check, { type: "json-field" }>;

/** What is wrong with the field a json-field check names, or with each one when its path has [*]. Empty when all is well. */
function fieldProblems(check: FieldCheck, node: unknown, depth = 0, at = "$"): string[] {
  if (depth === check.segments.length) {
    const problem = valueProblem(check, node, at);
    return problem ? [problem] : [];
  }
  const segment = check.segments[depth];
  if (segment === null) {
    if (!Array.isArray(node)) return [`${at} is ${shorten(JSON.stringify(node), 40)}, not a list`];
    // nothing was checked, and a check that can pass on nothing hides an answer that lost its items
    if (!node.length) return [`${at} is an empty list`];
    return node.flatMap((item, i) => fieldProblems(check, item, depth + 1, `${at}[${i}]`));
  }
  const holds = typeof segment === "number" ? Array.isArray(node) && (segment < 0 ? -segment <= node.length : segment < node.length) : !!node && typeof node === "object" && !Array.isArray(node) && Object.hasOwn(node, segment);
  at += typeof segment === "number" ? `[${segment}]` : /^[\p{L}_][\p{L}\p{N}_]*$/u.test(segment) ? `.${segment}` : `["${segment}"]`;
  if (!holds) return [`${at} is missing`];
  return fieldProblems(check, typeof segment === "number" ? (node as unknown[]).at(segment) : (node as Record<string, unknown>)[segment], depth + 1, at);
}

function valueProblem(check: FieldCheck, node: unknown, at: string): string | undefined {
  const shown = shorten(JSON.stringify(node) ?? "undefined", 40);
  if ("equals" in check && !sameJson(node, check.equals)) return `${at} is ${shown}, not ${JSON.stringify(check.equals)}`;
  if (check.oneOf && !check.oneOf.some((v) => sameJson(node, v))) return `${at} is ${shown}, not one of ${check.oneOf.map((v) => JSON.stringify(v)).join(", ")}`;
  if (check.contains !== undefined) {
    // a list contains an item, a text contains a part
    if (Array.isArray(node)) {
      if (!node.some((item) => item === check.contains || (typeof item === "number" && String(item) === check.contains))) return `${at} is ${shown}, with no item "${check.contains}"`;
    } else if (typeof node !== "string") return `${at} is ${shown}, not text`;
    else if (!node.includes(check.contains)) return `${at} does not contain "${check.contains}"`;
  }
  if (check.items) {
    if (!Array.isArray(node)) return `${at} is ${shown}, not a list`;
    const [least = 0, most = Infinity] = check.items;
    if (node.length < least || node.length > most) return `${at} has ${node.length} item${node.length === 1 ? "" : "s"}, not ${itemsWanted(check.items)}`;
  }
  if (check.match) {
    // strict about types, like equals: code that compares or adds the value would trip over "0.9"
    const type = "min" in check.match || "max" in check.match ? "number" : "string";
    if (typeof node !== type) return `${at} is ${shown}, not ${type === "number" ? "a number" : "text"}`;
    if (!matches(node, check.match)) return `${at} is ${shown}, not ${describeWant(check.match, 30)}`;
  }
  return undefined;
}

/** The no-new check. `given` is every text the model was sent. */
export function runNewCheck(check: Extract<Check, { type: "no-new" }>, output: string, given: string): CheckResult {
  const found = madeUp(output, given, check.kinds);
  const name = describe(check);
  if (!found.length) return { check: name, pass: true };
  const shown = found.slice(0, 5).map((f) => shorten(f, 80)).join(", ");
  return { check: name, pass: false, reason: `answer has ${shown}${found.length > 5 ? ` and ${found.length - 5} more` : ""}, which the model was not sent` };
}

/** A link to a site, one of its subdomains, or a page under the path given with it. acme.com.evil.io and notacme.com are other sites. */
function leadsTo(link: string, site: string): boolean {
  const split = (l: string) => [siteOf(l), sameLink(l).replace(/^[^/?#]*/, "")];
  const [host, path] = split(link);
  const [wanted, under] = split(site);
  if (host !== wanted && !host.endsWith(`.${wanted}`)) return false;
  return !under || path === under || ["/", "?", "#"].some((next) => path.startsWith(under + next));
}

/** Why an any-of failed: what was wrong with each of its checks. */
export function nonePassed(results: CheckResult[]): string {
  return `none of these passed: ${results.map((r) => r.reason ?? r.check).join("; ")}`;
}

export function runCheck(check: Check, output: string): CheckResult {
  const name = describe(check);
  const fail = (reason: string): CheckResult => ({ check: name, pass: false, reason });
  switch (check.type) {
    case "contains": {
      const ok = check.ignoreCase ? loose(output).includes(loose(check.value)) : output.includes(check.value);
      return ok ? { check: name, pass: true } : fail(`answer does not contain "${check.value}"${check.ignoreCase ? "" : almost(output, check.value)}`);
    }
    case "not-contains": {
      const text = check.ignoreCase ? loose(output) : output;
      const found = check.values.filter((v) => text.includes(check.ignoreCase ? loose(v) : v));
      return found.length ? fail(`answer contains ${found.map((v) => `"${v}"`).join(", ")}`) : { check: name, pass: true };
    }
    case "contains-all": {
      const text = check.ignoreCase ? loose(output) : output;
      const missing = check.values.filter((v) => !text.includes(check.ignoreCase ? loose(v) : v));
      const hint = missing.length === 1 && !check.ignoreCase ? almost(output, missing[0]!).replace("icontains", "icontains-all") : "";
      return missing.length ? fail(`answer is missing ${missing.map((v) => `"${v}"`).join(", ")}${hint}`) : { check: name, pass: true };
    }
    case "contains-any": {
      const text = check.ignoreCase ? loose(output) : output;
      if (check.values.some((v) => text.includes(check.ignoreCase ? loose(v) : v))) return { check: name, pass: true };
      return fail(`answer contains none of ${check.values.map((v) => `"${v}"`).join(", ")}`);
    }
    case "equals":
      return output.trim() === check.value.trim() ? { check: name, pass: true } : fail(`answer was "${shorten(output)}"`);
    case "starts-with": {
      const start = output.trimStart();
      if (check.values.some((v) => start.startsWith(v.trimStart()))) return { check: name, pass: true };
      return fail(`answer starts with "${shorten(start, 30)}", not ${check.values.map((v) => `"${v}"`).join(" or ")}`);
    }
    case "ends-with": {
      const end = output.trimEnd();
      if (check.values.some((v) => end.endsWith(v.trimEnd()))) return { check: name, pass: true };
      return fail(`answer ends with "${[...shorten(end, Infinity)].slice(-30).join("")}", not ${check.values.map((v) => `"${v}"`).join(" or ")}`);
    }
    case "not-starts-with": {
      const start = output.trimStart();
      const found = check.values.find((v) => start.startsWith(v.trimStart()));
      return found === undefined ? { check: name, pass: true } : fail(`answer starts with "${shorten(start, 40)}"`);
    }
    case "one-of": {
      const answer = label(output);
      if (check.values.some((v) => label(v) === answer)) return { check: name, pass: true };
      return fail(`answer "${shorten(output, 40)}" is not one of ${check.values.map((v) => `"${v}"`).join(", ")}`);
    }
    case "regex":
      return new RegExp(check.value, check.flags).test(output) ? { check: name, pass: true } : fail(`answer does not match /${check.value}/${check.flags}`);
    case "not-regex": {
      const match = new RegExp(check.value, check.flags).exec(output);
      if (!match) return { check: name, pass: true };
      // show the whole line the match is on: the match alone can be as short as "-"
      const start = output.lastIndexOf("\n", match.index - 1) + 1;
      const end = output.indexOf("\n", match.index + Math.max(match[0].length, 1) - 1);
      const line = output.slice(start, end === -1 ? undefined : end);
      return fail(`answer matches /${check.value}/${check.flags} in "${shorten(line, 50)}"`);
    }
    case "max-sentences": {
      const all = sentences(output);
      if (all.length <= check.value) return { check: name, pass: true };
      return fail(`answer has ${all.length} sentence${all.length === 1 ? "" : "s"} (max ${check.value})${check.value ? `; the first one too many: "${shorten(all[check.value], 50)}"` : ""}`);
    }
    case "min-sentences": {
      const n = sentences(output).length;
      return n >= check.value ? { check: name, pass: true } : fail(`answer has ${n} sentence${n === 1 ? "" : "s"} (min ${check.value})`);
    }
    case "max-words": {
      const n = countWords(output);
      return n <= check.value ? { check: name, pass: true } : fail(`answer has ${n} words (max ${check.value})`);
    }
    case "min-words": {
      const n = countWords(output);
      return n >= check.value ? { check: name, pass: true } : fail(`answer has ${n} words (min ${check.value})`);
    }
    case "max-chars": {
      const n = countChars(output);
      return n <= check.value ? { check: name, pass: true } : fail(`answer has ${n} characters (max ${check.value})`);
    }
    case "min-chars": {
      const n = countChars(output);
      return n >= check.value ? { check: name, pass: true } : fail(`answer has ${n} characters (min ${check.value})`);
    }
    case "json": {
      let parsed: unknown;
      try {
        parsed = extractJson(output);
      } catch {
        return fail(`answer is not valid JSON: "${shorten(output)}"`);
      }
      if (check.keys.length) {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail("answer is JSON but not an object");
        const missing = check.keys.filter((k) => !Object.hasOwn(parsed as object, k));
        if (missing.length) return fail(`JSON is missing ${missing.map((k) => `"${k}"`).join(", ")}`);
      }
      return { check: name, pass: true };
    }
    case "json-schema": {
      let parsed: unknown;
      try {
        parsed = extractJson(output);
      } catch {
        return fail(`answer is not valid JSON: "${shorten(output)}"`);
      }
      const errors = schemaErrors(check.schema, parsed);
      if (!errors.length) return { check: name, pass: true };
      const more = errors.length > 3 ? ` (and ${errors.length - 3} more)` : "";
      return fail(errors.slice(0, 3).join("; ") + more);
    }
    case "json-field": {
      let parsed: unknown;
      try {
        parsed = extractJson(output);
      } catch {
        return fail(`answer is not valid JSON: "${shorten(output)}"`);
      }
      const problems = fieldProblems(check, parsed);
      if (!problems.length) return { check: name, pass: true };
      return fail(problems.slice(0, 3).join("; ") + (problems.length > 3 ? ` (and ${problems.length - 3} more)` : ""));
    }
    case "similar-to": {
      const score = Math.round(similarity(output, check.value) * 100) / 100;
      return score >= check.threshold ? { check: name, pass: true } : fail(`answer is ${score} similar to the reference (needs ${check.threshold})`);
    }
    case "language": {
      const guess = guessLanguage(output);
      const names = check.value.map((c) => `${LANGUAGES[c]} (${c})`).join(" or ");
      if (guess.language && check.value.includes(guess.language)) return { check: name, pass: true };
      // too short to tell which Latin-script language it is: pass if at least the script is right
      if (!guess.language && guess.script && check.value.some((c) => scriptOf(c) === guess.script)) return { check: name, pass: true };
      if (!guess.script) return fail(`answer has no words to tell the language, expected ${names}`);
      const found = guess.language ? `${LANGUAGES[guess.language]} (${guess.language})` : "another language";
      return fail(`answer looks like ${found}, not ${names}`);
    }
    case "max-ms":
      // timed in run.ts; the answer text alone has no time
      return fail("max-ms needs the model's answer time");
    case "max-cost":
      return fail("max-cost needs the model's answer cost");
    case "tool-call":
    case "no-tool-call":
    case "tool-order":
    case "max-tool-calls":
    case "valid-tool-calls":
      // checked in run.ts with the tool calls; text alone has none
      return runToolCheck(check, [], output);
    case "no-new":
      return fail("no-new needs the text the model was sent");
    case "links-to": {
      const away = [...new Set(linksIn(output))].filter((link) => !check.sites.some((site) => leadsTo(link, site)));
      if (!away.length) return { check: name, pass: true };
      const more = away.length > 3 ? ` (and ${away.length - 3} more)` : "";
      return fail(`answer links to ${away.slice(0, 3).map((l) => shorten(l, 80)).join(", ")}${more}, not ${check.sites.join(" or ")}`);
    }
    case "no-markdown": {
      const found = markdownIn(output);
      return found.length ? fail(`answer has ${found.slice(0, 3).map((f) => `${f.kind} ("${shorten(f.example, 40)}")`).join(", ")}`) : { check: name, pass: true };
    }
    case "no-placeholders": {
      const found = blanksIn(output);
      const more = found.length > 3 ? ` (and ${found.length - 3} more)` : "";
      return found.length ? fail(`answer still has ${found.slice(0, 3).map((f) => shorten(f, 40)).join(", ")}${more} to fill in`) : { check: name, pass: true };
    }
    case "no-emoji": {
      const found = emojiIn(output);
      return found.length ? fail(`answer has ${found.slice(0, 5).join(" ")}${found.length > 5 ? ` and ${found.length - 5} more` : ""}`) : { check: name, pass: true };
    }
    case "no-repeats": {
      const found = repeatsIn(output, sentences(output));
      const more = found.length > 2 ? ` (and ${found.length - 2} more)` : "";
      return found.length ? fail(`answer says ${found.slice(0, 2).map((f) => `"${shorten(f.text, 50)}" ${times(f.times)}`).join(", ")}${more}`) : { check: name, pass: true };
    }
    case "any-of": {
      const results = check.checks.map((c) => runCheck(c, output));
      return results.some((r) => r.pass) ? { check: name, pass: true } : fail(nonePassed(results));
    }
    case "run":
      // run in run.ts; this function never waits
      return fail("a run check needs its command to be run");
    case "judge":
      // judged in run.ts, which has the model; this is only reached without one
      return fail("a judge check needs a model to grade it");
  }
}

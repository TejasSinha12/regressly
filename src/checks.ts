import { schemaErrors, SchemaError, validateSchema, type Schema } from "./schema.js";

/**
 * Exact checks: fast, free and deterministic. Each one looks at the model's answer and says pass or fail, with a
 * reason a person can read in a CI log.
 */
export type Check =
  | { type: "contains"; value: string; ignoreCase: boolean }
  | { type: "not-contains"; value: string; ignoreCase: boolean }
  | { type: "equals"; value: string }
  | { type: "regex"; value: string; flags: string }
  | { type: "max-words"; value: number }
  | { type: "min-words"; value: number }
  | { type: "json"; keys: string[] }
  /** The answer is JSON that fits a JSON Schema; see schema.ts. */
  | { type: "json-schema"; schema: Schema }
  /** Graded by a model against a rule in plain words; see judge.ts. */
  | { type: "judge"; rule: string };

export interface CheckResult {
  check: string;
  pass: boolean;
  /** Why it failed, e.g. 'answer does not contain "30 days"'. */
  reason?: string;
}

export class CheckError extends Error {}

const TYPES = ["contains", "icontains", "not-contains", "equals", "regex", "max-words", "min-words", "json", "json-schema", "judge"] as const;

function wholeNumber(value: unknown, where: string, type: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new CheckError(`${where}: "${type}" needs a whole number, got ${JSON.stringify(value)}`);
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
    case "not-contains":
      if (typeof value !== "string" && typeof value !== "number") throw new CheckError(`${where}: "${type}" needs text`);
      return { type: type === "icontains" ? "contains" : type, value: String(value), ignoreCase: type === "icontains" };
    case "equals":
      if (typeof value !== "string" && typeof value !== "number") throw new CheckError(`${where}: "equals" needs text`);
      return { type, value: String(value) };
    case "regex": {
      if (typeof value !== "string") throw new CheckError(`${where}: "regex" needs a pattern`);
      const slashed = /^\/(.*)\/([a-z]*)$/s.exec(value);
      const [pattern, flags] = slashed ? [slashed[1], slashed[2]] : [value, ""];
      try {
        new RegExp(pattern, flags);
      } catch (error) {
        throw new CheckError(`${where}: the regex is not valid: ${(error as Error).message}`);
      }
      return { type, value: pattern, flags };
    }
    case "max-words":
    case "min-words":
      return { type, value: wholeNumber(value, where, type) };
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
    case "judge":
      if (typeof value !== "string" || !value.trim()) throw new CheckError(`${where}: "judge" needs a rule in words, e.g. "judge: answers politely"`);
      return { type, rule: value.trim() };
    default:
      throw new CheckError(`${where}: unknown check "${type}". Checks: ${TYPES.join(", ")}`);
  }
}

export function describe(check: Check): string {
  switch (check.type) {
    case "contains":
      return `${check.ignoreCase ? "icontains" : "contains"} "${check.value}"`;
    case "not-contains":
      return `not-contains "${check.value}"`;
    case "equals":
      return `equals "${check.value}"`;
    case "regex":
      return `regex /${check.value}/${check.flags}`;
    case "max-words":
    case "min-words":
      return `${check.type} ${check.value}`;
    case "json":
      return check.keys.length ? `json with ${check.keys.join(", ")}` : "valid json";
    case "json-schema":
      return "json-schema";
    case "judge":
      return `judge "${shorten(check.rule, 50)}"`;
  }
}

export function countWords(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

/** Models often wrap JSON in a ```json fence. Accept that, since apps usually strip it too. */
export function extractJson(text: string): unknown {
  const fenced = /^\s*```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/.exec(text);
  return JSON.parse(fenced ? fenced[1] : text);
}

function shorten(text: string, max = 60) {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
}

export function runCheck(check: Check, output: string): CheckResult {
  const name = describe(check);
  const fail = (reason: string): CheckResult => ({ check: name, pass: false, reason });
  switch (check.type) {
    case "contains": {
      const ok = check.ignoreCase ? output.toLowerCase().includes(check.value.toLowerCase()) : output.includes(check.value);
      return ok ? { check: name, pass: true } : fail(`answer does not contain "${check.value}"`);
    }
    case "not-contains": {
      const ok = check.ignoreCase ? !output.toLowerCase().includes(check.value.toLowerCase()) : !output.includes(check.value);
      return ok ? { check: name, pass: true } : fail(`answer contains "${check.value}"`);
    }
    case "equals":
      return output.trim() === check.value.trim() ? { check: name, pass: true } : fail(`answer was "${shorten(output)}"`);
    case "regex":
      return new RegExp(check.value, check.flags).test(output) ? { check: name, pass: true } : fail(`answer does not match /${check.value}/${check.flags}`);
    case "max-words": {
      const n = countWords(output);
      return n <= check.value ? { check: name, pass: true } : fail(`answer has ${n} words (max ${check.value})`);
    }
    case "min-words": {
      const n = countWords(output);
      return n >= check.value ? { check: name, pass: true } : fail(`answer has ${n} words (min ${check.value})`);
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
        const missing = check.keys.filter((k) => !(k in (parsed as object)));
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
    case "judge":
      // judged in run.ts, which has the model; this is only reached without one
      return fail("a judge check needs a model to grade it");
  }
}

import { parse, parseDocument } from "yaml";
import { closest } from "./typo.js";

/**
 * Prompts an app keeps in a config file: CrewAI's config/agents.yaml and tasks.yaml, an agent's settings.json. A test
 * names one by its keys: prompt: { file: ../config/tasks.yaml, name: review_task.description }.
 */

export class ConfigTextError extends Error {}

export const isConfigFile = (path: string) => /\.(?:ya?ml|json)$/i.test(path);

/** Every text in a config file with the keys that lead to it, joined with dots; a list's entries count from 0. */
export function configTexts(text: string, path: string): Map<string, string> {
  let data: unknown;
  try {
    // merge: "<<: *shared" is common in such files
    data = /\.json$/i.test(path) ? JSON.parse(text) : parse(text, { merge: true, logLevel: "error" });
  } catch (error) {
    throw new ConfigTextError(`${path} is not valid ${/\.json$/i.test(path) ? "JSON" : "YAML"}: ${(error as Error).message.split("\n")[0]}`);
  }
  const out = new Map<string, string>();
  const walk = (node: unknown, at: string) => {
    if (typeof node === "string") out.set(at, node);
    else if (node && typeof node === "object") for (const [key, value] of Object.entries(node)) walk(value, at ? `${at}.${key}` : key);
  };
  walk(data, "");
  return out;
}

/** The text `name` holds in a config file. */
export function configText(text: string, name: string, path: string): string {
  const texts = configTexts(text, path);
  const found = texts.get(name);
  if (found !== undefined) return found;
  const inside = [...texts.keys()].filter((key) => key.startsWith(`${name}.`));
  if (inside.length) throw new ConfigTextError(`"${name}" in ${path} holds several values, not one text. Name one of them, e.g. ${inside[0]}`);
  const meant = closest(name, [...texts.keys()]);
  throw new ConfigTextError(`no text called "${name}" in ${path}${meant ? `. Did you mean ${meant}?` : ". Name it by its keys, e.g. review_task.description"}`);
}

/** The last key of a prompt: system, instructions, reply_prompt, plannerInstructions, instance_template. */
const PROMPT_KEY = /(?:^|_)(?:system|instructions?|prompt|persona|system_message)$|[a-z](?:Prompt|Instructions?|Persona|SystemMessage)$|(?:prompt|system|instance|user)_?template$/i;
/** Translations of the app's own screens, saved runs and data. A prompt in there is one that was sent, not one the app sends. */
export const NOT_CONFIG = /(?:^|[\\/])(?:locales?|i18n|lang|translations?|logs?|results?|trajector(?:y|ies)|datasets?|benchmark[\w-]*|evals?|cassettes|snapshots|openapi)[\\/]|(?:^|[\\/])(?:package(?:-lock)?|tsconfig[\w.-]*|pnpm-lock|composer|openapi|swagger)\.\w+$/i;

export interface ConfigPrompt {
  name: string;
  line: number;
  text: string;
}

/**
 * The prompts in a config file of the app. A CrewAI agent is told by its backstory beside a goal, and a task by its description
 * beside an expected_output: "description" alone is mostly a text for people. `fits` says if a text reads like a prompt.
 */
export function configPrompts(source: string, path: string, fits: (text: string, key: string) => boolean): ConfigPrompt[] {
  // reading a big file only to find no such key in it takes long
  if (NOT_CONFIG.test(path) || !/system|instruction|prompt|persona|template|backstory|expected_output/i.test(source)) return [];
  let texts: Map<string, string>;
  try {
    texts = configTexts(source, path);
  } catch {
    return [];
  }
  // a test file of regressly has prompts too, and they are not the app's
  if ([...texts.keys()].some((key) => /^cases\./.test(key)) && [...texts.keys()].some((key) => /^(?:prompt|system)(?:\.|$)/.test(key))) return [];
  const json = /\.json$/i.test(path);
  const out: ConfigPrompt[] = [];
  for (const [name, text] of texts) {
    const key = name.split(".").at(-1)!;
    const beside = (other: string) => texts.has(name.slice(0, name.length - key.length) + other);
    const crew = (key === "backstory" && beside("goal")) || (key === "description" && beside("expected_output"));
    // a list in JSON is mostly data: rows, records, messages
    if (!crew && (!PROMPT_KEY.test(key) || !fits(text, key) || (json && /\.\d+\./.test(name)))) continue;
    out.push({ name, line: 1, text });
  }
  if (out.length) {
    const doc = parseDocument(source, { logLevel: "silent" });
    for (const p of out) {
      const start = (doc.getIn(p.name.split(".").map((k) => (/^\d+$/.test(k) ? Number(k) : k)), true) as { range?: number[] } | undefined)?.range?.[0];
      if (start !== undefined) p.line = source.slice(0, start).split("\n").length;
    }
  }
  return out;
}

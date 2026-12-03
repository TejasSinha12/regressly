import { readFile } from "node:fs/promises";
import { parse } from "yaml";

/**
 * Project defaults in `.regressly.yaml`, next to package.json, so every run (yours, your agent's, CI's) uses the
 * same settings without repeating flags. Flags on the command line win over the file.
 *
 *   model: anthropic:claude-haiku-5-5        # for test files that don't name a model
 *   judge-model: anthropic:claude-haiku-5-5  # for judge checks in files that don't name one
 *   concurrency: 8
 *   tests: [prompts/tests]                   # where the test files are (default: regressly)
 */
export interface Config {
  model?: string;
  judgeModel?: string;
  concurrency?: number;
  tests?: string[];
  /** The file it came from, for error messages. */
  file?: string;
}

export class ConfigError extends Error {}

export const CONFIG_FILES = [".regressly.yaml", ".regressly.yml"];
const KEYS = ["model", "judge-model", "concurrency", "tests"];

export function parseConfig(text: string, file: string): Config {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    throw new ConfigError(`${file} is not valid YAML: ${(error as Error).message.split("\n")[0]}`);
  }
  if (raw === null || raw === undefined) return { file };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError(`${file}: expected a map of settings, e.g. "model: anthropic:claude-haiku-5-5"`);
  const c = raw as Record<string, unknown>;
  for (const key of Object.keys(c)) if (!KEYS.includes(key)) throw new ConfigError(`${file}: unknown setting "${key}". Settings: ${KEYS.join(", ")}`);
  const modelSetting = (key: string) => {
    if (c[key] === undefined) return undefined;
    if (typeof c[key] !== "string" || !c[key]) throw new ConfigError(`${file}: "${key}" must be a model, written as provider:model`);
    return c[key] as string;
  };
  const config: Config = { file, model: modelSetting("model"), judgeModel: modelSetting("judge-model") };
  if (c.concurrency !== undefined) {
    const n = Number(c.concurrency);
    if (!Number.isInteger(n) || n < 1 || n > 64) throw new ConfigError(`${file}: "concurrency" must be a number from 1 to 64`);
    config.concurrency = n;
  }
  if (c.tests !== undefined) {
    const tests = Array.isArray(c.tests) ? c.tests : [c.tests];
    if (!tests.length || !tests.every((t) => typeof t === "string" && t)) throw new ConfigError(`${file}: "tests" must be a folder or a list of folders and files`);
    config.tests = tests as string[];
  }
  return config;
}

/** Read the config file in `dir`, if there is one. No file means no defaults. */
export async function loadConfig(dir = "."): Promise<Config> {
  for (const name of CONFIG_FILES) {
    const path = dir === "." ? name : `${dir}/${name}`;
    const text = await readFile(path, "utf8").catch(() => undefined);
    if (text !== undefined) return parseConfig(text, name);
  }
  return {};
}

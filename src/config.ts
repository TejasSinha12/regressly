import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { yamlProblem } from "./yaml-error.js";
import { closest } from "./typo.js";

/**
 * Project defaults in `.regressly.yaml`, next to package.json, so every run (yours, your agent's, CI's) uses the
 * same settings without repeating flags. Flags on the command line win over the file.
 *
 *   model: anthropic:claude-haiku-5-5        # for test files that don't name a model
 *   judge-model: anthropic:claude-haiku-5-5  # for judge checks in files that don't name one
 *   concurrency: 8
 *   tests: [prompts/tests]                   # where the test files are (default: regressly)
 *   max-cost-increase: 20                    # with --compare, fail if the same tests cost 20% more
 *   max-slower: 50                           # with --compare, fail if answers got 50% slower (median)
 *   pass-rate: 80                            # with --repeat, a case passes when 80% of its runs do
 *   budget: 0.50                             # stop calling models once a run has spent this many US dollars
 *   env: .env                                # read API keys from this file, when it exists
 *   prices:                                  # US dollars per million tokens, for models regressly
 *     openai:my-model: { input: 1, output: 4 }   # has no price for (or to override one)
 */
export interface Config {
  model?: string;
  judgeModel?: string;
  concurrency?: number;
  tests?: string[];
  /** With a comparison: fail when the same tests cost more than this many percent above the baseline. */
  maxCostIncrease?: number;
  /** With a comparison: fail when the median answer time rose more than this many percent. */
  maxSlower?: number;
  /** With --repeat: the percent of a case's runs that must pass. */
  passRate?: number;
  /** The most one run may spend on model calls, in US dollars. */
  budget?: number;
  /** A .env file to read API keys from. */
  envFile?: string;
  /** Dollars per million tokens, by "provider:model". */
  prices?: Prices;
  /** The file it came from, for error messages. */
  file?: string;
}

export type Prices = Record<string, { input: number; output: number }>;

export class ConfigError extends Error {}

export const CONFIG_FILES = [".regressly.yaml", ".regressly.yml"];
// a new setting also goes in schemas/settings.json, which editors read
export const KEYS = ["model", "judge-model", "concurrency", "tests", "max-cost-increase", "max-slower", "pass-rate", "budget", "env", "prices"];

export function parseConfig(text: string, file: string): Config {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    throw new ConfigError(`${file} is not valid YAML: ${yamlProblem(error, text)}`);
  }
  if (raw === null || raw === undefined) return { file };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError(`${file}: expected a map of settings, e.g. "model: anthropic:claude-haiku-5-5"`);
  const c = raw as Record<string, unknown>;
  for (const key of Object.keys(c)) if (!KEYS.includes(key)) throw new ConfigError(`${file}: unknown setting "${key}". ${closest(key, KEYS) ? `Did you mean "${closest(key, KEYS)}"? ` : ""}Settings: ${KEYS.join(", ")}`);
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
  if (c["max-cost-increase"] !== undefined) {
    const p = percentOf(c["max-cost-increase"]);
    if (p === undefined) throw new ConfigError(`${file}: "max-cost-increase" must be a percent of 0 or more, e.g. 20`);
    config.maxCostIncrease = p;
  }
  if (c["max-slower"] !== undefined) {
    const p = percentOf(c["max-slower"]);
    if (p === undefined) throw new ConfigError(`${file}: "max-slower" must be a percent of 0 or more, e.g. 50`);
    config.maxSlower = p;
  }
  if (c["pass-rate"] !== undefined) {
    config.passRate = passRateOf(c["pass-rate"]);
    if (config.passRate === undefined) throw new ConfigError(`${file}: "pass-rate" must be a percent above 0, up to 100, e.g. 80`);
  }
  if (c.budget !== undefined) {
    config.budget = amountOf(c.budget);
    if (config.budget === undefined) throw new ConfigError(`${file}: "budget" must be US dollars above 0, e.g. 0.50`);
  }
  if (c.env !== undefined) {
    if (typeof c.env !== "string" || !c.env) throw new ConfigError(`${file}: "env" must be a file, e.g. .env`);
    config.envFile = c.env;
  }
  if (c.prices !== undefined) config.prices = pricesOf(c.prices, file);
  return config;
}

/** US dollars written as 0.5 or "$0.50", above 0. */
export function amountOf(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\s*\$?\s*(\d+(\.\d+)?|\.\d+)\s*$/.test(value) ? Number(value.replace("$", "")) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** A percent written as 20 or "20%", 0 or more. */
export function percentOf(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\s*\d+(\.\d+)?\s*%?\s*$/.test(value) ? parseFloat(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** A percent above 0 and up to 100. A share like 0.8 is refused: read as 0.8% it would let nearly everything pass. */
export function passRateOf(value: unknown): number | undefined {
  const p = percentOf(value);
  return p !== undefined && p >= 1 && p <= 100 ? p : undefined;
}

function pricesOf(value: unknown, file: string): Prices {
  const example = `e.g. "openai:my-model: { input: 1, output: 4 }" (dollars per million tokens)`;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ConfigError(`${file}: "prices" must be a map of model: { input, output }, ${example}`);
  const prices: Prices = {};
  for (const [model, price] of Object.entries(value)) {
    const p = price as Record<string, unknown> | null;
    // "input:" with nothing after it must not count as free
    const amount = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^\s*\$?\s*\d*\.?\d+\s*$/.test(v) ? Number(v.replace("$", "")) : NaN);
    const input = amount(p?.input);
    const output = amount(p?.output);
    if (!p || typeof p !== "object" || !(input >= 0) || !(output >= 0)) throw new ConfigError(`${file}: the price of "${model}" needs input and output, ${example}`);
    if (!/^[^:]+:./.test(model)) throw new ConfigError(`${file}: the price of "${model}" would never be used: write the model as provider:model, e.g. "openai:${model}"`);
    prices[model] = { input, output };
  }
  return prices;
}

/** Read the config file in `dir`, if there is one. No file means no defaults. */
export async function loadConfig(dir = "."): Promise<Config> {
  const found: { name: string; text: string }[] = [];
  for (const name of CONFIG_FILES) {
    const path = dir === "." ? name : `${dir}/${name}`;
    const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
      // running without the budget or the model it sets would be worse than stopping
      throw new ConfigError(`${name} could not be read: ${error.message}`);
    });
    if (text !== undefined) found.push({ name, text });
  }
  if (found.length > 1) throw new ConfigError(`There is a ${found[0].name} and a ${found[1].name}. Put the settings in one of them and delete the other`);
  return found.length ? parseConfig(found[0].text, found[0].name) : {};
}

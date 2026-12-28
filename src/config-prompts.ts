import { parse } from "yaml";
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
    data = /\.json$/i.test(path) ? JSON.parse(text) : parse(text, { merge: true });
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

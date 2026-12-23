import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { ConfigError } from "./config.js";

/**
 * Set the variables of a .env file, for API keys an app keeps there. One that is set already wins, as with other
 * tools, so CI secrets are never replaced. Returns false when there is no such file. Values are never printed.
 */
export async function loadEnv(file: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new ConfigError(`Could not read ${file}: ${(error as Error).message}`);
  }
  // an empty value (KEY=) sets nothing, so it can't hide a missing key
  for (const [key, value] of Object.entries(parseEnv(text))) if (value && !env[key]) env[key] = value;
  return true;
}

import { execFile, execFileSync } from "node:child_process";
import { extname, isAbsolute, normalize, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { parseSuite, SuiteError, type Suite } from "./suite.js";

const exec = promisify(execFile);

async function git(args: string[], cwd?: string): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** The short commit id `ref` points to, or undefined when it is not a commit in this repo (or git is missing). */
export async function resolveRef(ref: string, cwd?: string): Promise<string | undefined> {
  // refuse anything that git could read as an option
  if (!ref || ref.startsWith("-")) return undefined;
  try {
    return (await git(["rev-parse", "--verify", "--quiet", "--short", `${ref}^{commit}`], cwd)).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The repo's top folder from here ("../../", or "" at the top), and this folder's path in it ("apps/bot/"). Both "" outside a repo. */
export async function repoOf(cwd?: string): Promise<{ top: string; prefix: string }> {
  try {
    const [top, prefix] = (await git(["rev-parse", "--show-cdup", "--show-prefix"], cwd)).split("\n");
    return { top, prefix };
  } catch {
    return { top: "", prefix: "" };
  }
}

/**
 * Read the test files as they were at another commit, e.g. main, without touching the working tree. Paths are
 * relative to `cwd`, like the ones given to `regressly test`. A path that didn't exist yet at `ref` is skipped.
 */
export async function suitesAtRef(ref: string, paths: string[], cwd?: string): Promise<Suite[]> {
  const files = new Set<string>();
  for (const path of paths) {
    const given = normalize(isAbsolute(path) ? relative(resolve(cwd ?? "."), path) : path).split(sep).join("/").replace(/\/$/, "");
    const listed = await git(["ls-tree", "-r", "-z", "--name-only", ref, "--", path], cwd);
    // -z: without it git writes a name like café.yaml in quotes with escapes, and the file would be skipped
    for (const file of listed.split("\0")) {
      if (!file || !/\.ya?ml$/.test(extname(file))) continue;
      // as on disk: a hidden folder inside the given one is skipped, but .prompts/tests or ../tests given by name is not
      const inside = file === given ? "" : file.startsWith(`${given}/`) ? file.slice(given.length + 1) : file;
      if (inside.split("/").some((part) => (part.startsWith(".") && part !== "..") || part === "node_modules")) continue;
      files.add(file);
    }
  }
  const suites: Suite[] = [];
  for (const file of [...files].sort()) {
    const text = await git(["show", `${ref}:./${file}`], cwd);
    try {
      // prompt and var files are read at the same commit, so a changed prompt file is compared too
      const read = (path: string, encoding: "utf8" | "base64" = "utf8") =>
        execFileSync("git", ["show", `${ref}:./${path.split(sep).join("/")}`], { cwd, encoding, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
      suites.push(parseSuite(text, file, { read, ignoreUnknown: true }));
    } catch (error) {
      if (error instanceof SuiteError) throw new SuiteError(`At ${ref}: ${error.message}`);
      throw error;
    }
  }
  return suites;
}

import { readFile } from "node:fs/promises";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { parse } from "yaml";
import type { FoundPrompt } from "./scan.js";
import { findSuiteFiles } from "./suite.js";

/** Every { file, name } a test file has, at any depth: system, prompt, tools, a check, a var. */
function references(node: unknown, out: { file: string; name?: string }[] = []) {
  if (Array.isArray(node)) for (const item of node) references(item, out);
  else if (node && typeof node === "object") {
    const { file, name } = node as Record<string, unknown>;
    if (typeof file === "string") out.push({ file, ...(typeof name === "string" ? { name } : {}) });
    for (const value of Object.values(node)) references(value, out);
  }
  return out;
}

const partOf = (whole: string, name: string) => whole === name || whole.split(".").at(-1) === name;

/**
 * Which test files point at each prompt, as `tested` on it. A prompt that is a part of a tested one is tested with it.
 * Text copied into a test file doesn't count: it stays as it is when the app's prompt changes.
 */
export async function markTested(found: FoundPrompt[], testFolders: string[]): Promise<{ found: FoundPrompt[]; skipped: string[] }> {
  const tests = new Map<string, Set<string>>();
  const skipped: string[] = [];
  for (const test of await findSuiteFiles(testFolders)) {
    let data: unknown;
    try {
      data = parse(await readFile(test, "utf8"), { merge: true });
    } catch {
      skipped.push(test);
      continue;
    }
    for (const ref of references(data)) {
      const key = `${relative(".", resolve(join(dirname(test), ref.file)))}\n${ref.name ?? ""}`;
      tests.set(key, (tests.get(key) ?? new Set()).add(normalize(test)));
    }
  }
  const by = new Map<FoundPrompt, Set<string>>();
  for (const p of found) by.set(p, new Set([...(tests.get(`${normalize(p.file)}\n${p.name}`) ?? [])]));
  // the parts of a tested prompt, and their parts; an imported one is only taken when no other prompt has its name
  const queue = found.filter((p) => by.get(p)!.size);
  for (const whole of queue) {
    for (const name of whole.uses ?? []) {
      const same = found.filter((p) => !p.tools && !p.answer && !p.whole && partOf(p.name, name));
      const parts = same.filter((p) => p.file === whole.file);
      for (const part of parts.length ? parts : same.length === 1 ? same : []) {
        const before = by.get(part)!.size;
        for (const test of by.get(whole)!) by.get(part)!.add(test);
        if (by.get(part)!.size > before) queue.push(part);
      }
    }
  }
  return { found: found.map((p) => (by.get(p)!.size ? { ...p, tested: [...by.get(p)!].sort() } : p)), skipped };
}

const isPrompt = (p: FoundPrompt) => !p.tools && !p.answer;

/** The prompts no test points at. One regressly can't read is one of them: its test needs a copy, which can't be told from here. */
export const untested = (found: FoundPrompt[]) => found.filter((p) => isPrompt(p) && !p.unreadable && !p.tested);

/** "Tests point at 3 of the 20 prompts." */
export function formatCoverage(found: FoundPrompt[]): string {
  const all = found.filter((p) => isPrompt(p) && !p.unreadable);
  if (!all.length) return "";
  const left = untested(found).length;
  const many = all.length === 1 ? "the one prompt" : all.length === 2 ? "both prompts" : `all ${all.length} prompts`;
  if (!left) return `${all.length === 1 ? "A test points" : "Tests point"} at ${many} it can read.`;
  const start = "Start one with: regressly init --prompt <name>";
  if (left === all.length) return `No test points at ${left === 1 ? many : `any of the ${left} prompts`} it can read. ${start}`;
  return `Tests point at ${all.length - left} of the ${all.length} prompts it can read. List the rest with: regressly scan --untested. ${start}`;
}

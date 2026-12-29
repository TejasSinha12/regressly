import { basename, dirname } from "node:path";
import { type FoundPrompt, promptRef } from "./scan.js";
import { closest } from "./typo.js";

/** Prompts that go in system: by their name; the test then needs a question to ask. */
const SYSTEM = /system|instruction|persona|backstory/i;

/** The prompts a person can mean: by name, by file, or by both, app/prompts.py:answer_prompt. */
export function findPrompt(found: FoundPrompt[], wanted: string): { prompt?: FoundPrompt; problem?: string; missing?: true } {
  const prompts = found.filter((p) => !p.tools && !p.answer);
  const path = wanted.replace(/^\.\//, "");
  const named = (p: FoundPrompt) => [p.name, p.file, `${p.file}:${p.name}`].filter(Boolean);
  const hits = prompts.filter((p) => named(p).includes(path));
  const close = hits.length ? hits : prompts.filter((p) => named(p).some((n) => n.toLowerCase() === path.toLowerCase()));
  const lines = (list: FoundPrompt[]) => list.slice(0, 10).map((p) => `  ${p.file}${p.name ? `:${p.name}` : ""}`).join("\n") + (list.length > 10 ? `\n  and ${list.length - 10} more` : "");
  if (close.length > 1) return { problem: `${close.length} prompts fit "${wanted}". Name one of them:\n${lines(close)}` };
  if (!close.length) {
    const meant = closest(path, prompts.flatMap(named));
    return { missing: true, problem: `No prompt called "${wanted}" here.${meant ? ` Did you mean ${meant}?` : ""}${prompts.length ? " See them all with: regressly scan" : " Name the variable or function that holds its text, or its file: app/prompts.py:ANSWER"}` };
  }
  const [prompt] = close;
  if (prompt.unreadable) return { problem: `${prompt.file}${prompt.name ? `:${prompt.name}` : ""} can't be read from the code: ${prompt.unreadable}. Write the finished text in a test file instead.` };
  return { prompt };
}

/**
 * The file name of a prompt's tests: answer_prompt and AnswerPrompt become answer-prompt.yaml. `long` adds the file or
 * folder it is in, for an app with two prompts of one name: billing-answer-prompt.yaml.
 */
export function starterName(p: FoundPrompt, long = false): string {
  const stem = basename(p.file).replace(/(?<=.)\..*$/, "");
  const from = `${long ? `${p.name ? stem : basename(dirname(p.file))} ` : ""}${p.name || stem}`;
  const words = from.replace(/([a-z\d])([A-Z])/g, "$1-$2").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
  return `${words || "prompt"}.yaml`;
}

/** The check a starter comes with. */
export const TO_FILL = "TODO words a good answer must have";

const key = (name: string) => (/^[A-Za-z_][\w.-]*$/.test(name) && !/^(?:true|false|null|yes|no|on|off|y|n)$/i.test(name) ? name : JSON.stringify(name));

/** A test file for one prompt of the app, which loads as it is: every var is there, waiting for a real value. */
export function starterFile(p: FoundPrompt, found: FoundPrompt[], options: { up: string; first: string; model?: string }): string {
  const system = SYSTEM.test(p.name || p.file) && !p.vars.some((v) => /question|query|message|input/i.test(v));
  const near = found.filter((f) => f.file === p.file && !f.unreadable);
  const tools = near.filter((f) => f.tools);
  const answers = near.filter((f) => f.answer);
  const vars = [...p.vars, ...(p.single ?? []).filter((v) => !p.vars.includes(v)), ...(system ? ["question"] : [])];
  const lines = [options.first, `# Tests for ${p.name ? `${p.name} in ` : ""}${p.file}. The prompt is read from there, so they always test what the app sends.`];
  if (!options.model) lines.push("# echo returns the prompt and is free. Change it to a real model, e.g. anthropic:claude-haiku-5-5.", "model: echo");
  lines.push("", `${system ? "system" : "prompt"}: ${promptRef(p, options.up)}`);
  if (system) lines.push('prompt: "{{question}}"');
  if (p.returns) lines.push(`# ${p.name} returns a prompt in ${p.returns} places; this is the first. Add return: 2 (and so on) for another.`);
  if (tools.length) lines.push("", "# the tools the app gives the model with it, if it does", ...tools.map((t) => `# tools: { file: ${options.up}/${t.file}${t.name ? `, name: ${t.name}` : ""}${t.strict ? ", strict: true" : ""} }`));
  if (answers.length) lines.push("", "# the JSON the app asks for, if it does", ...answers.map((a) => `# output-schema: { file: ${options.up}/${a.file}, name: ${a.name} }`));
  lines.push("", "# checks every case must pass", "expect:", "  - max-words: 300", "", "cases:", "  - name: first case");
  if (vars.length) lines.push("    vars:", ...vars.map((v) => `      ${key(v)}: ${system && v === "question" ? "TODO a question the app gets" : '""'}${p.filled?.[v] ? `  # the app fills it with ${p.filled[v].replace(/\s+/g, " ")}; give it a fixed value` : ""}`));
  // fails until someone says what a good answer is: a test that passes on nothing would look like proof
  lines.push("    expect:", `      - icontains: ${TO_FILL}`, "      # - judge: The answer is polite and says what to do next.");
  return lines.join("\n") + "\n";
}

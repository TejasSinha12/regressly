import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatCoverage, markTested, untested } from "../src/coverage.js";
import { formatScan, scan, type FoundPrompt } from "../src/scan.js";

describe("which prompts have a test", () => {
  const home = process.cwd();
  let dir: string;
  let found: FoundPrompt[];
  let skipped: string[];
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "regressly-coverage-"));
    for (const folder of ["app", "prompts", "tests/deep"]) await mkdir(join(dir, folder), { recursive: true });
    await writeFile(join(dir, "app/rules.py"), 'RULES_PROMPT = "You must answer politely and only from the notes of the shop."\n');
    await writeFile(
      join(dir, "app/a.py"),
      `from app.rules import RULES_PROMPT
ROLE_PROMPT = "You are the support agent of a small bike shop."
def ask_prompt(question):
    return f"{ROLE_PROMPT} {RULES_PROMPT} Answer this question in one paragraph: {question}"
def sum_prompt(text):
    return f"Summarize this text in three short sentences: {text}"
OTHER_PROMPT = "You are a helpful assistant. Translate the text into French."
`,
    );
    await writeFile(join(dir, "app/b.py"), 'def sum_prompt(text):\n    return f"Summarize this email in one short sentence: {text}"\n');
    await writeFile(join(dir, "prompts/reply.md"), "You are a support agent. Reply to {{name}} in one paragraph, politely.");
    await writeFile(join(dir, "tests/ask.yaml"), "prompt: { file: ../app/a.py, name: ask_prompt }\ncases: [{ vars: { question: hi } }]");
    await writeFile(join(dir, "tests/deep/more.yml"), "system: { file: ../../prompts/reply.md }\nprompt: { file: ../../app/b.py, name: sum_prompt }\ncases: []");
    await writeFile(join(dir, "tests/copy.yaml"), "prompt: You are a helpful assistant. Translate the text into French.\ncases: []");
    await writeFile(join(dir, "tests/broken.yaml"), "prompt: [\n");
    process.chdir(dir);
    ({ found, skipped } = await markTested(await scan(["."]), ["tests"]));
  });
  afterAll(async () => {
    process.chdir(home);
    await rm(dir, { recursive: true, force: true });
  });
  const testsOf = (file: string, name: string) => found.find((p) => p.file === file && p.name === name)?.tested;

  it("is told by the file and name a test points at", () => {
    expect(testsOf("app/a.py", "ask_prompt")).toEqual(["tests/ask.yaml"]);
    expect(testsOf("app/b.py", "sum_prompt")).toEqual(["tests/deep/more.yml"]);
    expect(testsOf("prompts/reply.md", "")).toEqual(["tests/deep/more.yml"]);
    // the prompt of the same name in the other file, and the one a test only has a copy of
    expect(testsOf("app/a.py", "sum_prompt")).toBeUndefined();
    expect(testsOf("app/a.py", "OTHER_PROMPT")).toBeUndefined();
  });

  it("counts the parts of a tested prompt, also from another file", () => {
    expect(testsOf("app/a.py", "ROLE_PROMPT")).toEqual(["tests/ask.yaml"]);
    expect(testsOf("app/rules.py", "RULES_PROMPT")).toEqual(["tests/ask.yaml"]);
  });

  it("lists the others, and names a test file it could not read", () => {
    expect(untested(found).map((p) => p.name).sort()).toEqual(["OTHER_PROMPT", "sum_prompt"]);
    expect(skipped).toEqual(["tests/broken.yaml"]);
    expect(formatCoverage(found)).toBe("Tests point at 5 of the 7 prompts it can read. List the rest with: regressly scan --untested. Start one with: regressly init --prompt <name>");
    expect(formatScan(found)).toContain("app/a.py:4  ask_prompt  (vars: question; built from: ROLE_PROMPT, RULES_PROMPT; tested in tests/ask.yaml)");
    expect(formatScan(found)).toContain("prompts/reply.md  (vars: name; tested in tests/deep/more.yml)");
  });

  it("is said in words that fit the number", () => {
    const p = (tested?: string[]): FoundPrompt => ({ file: "a.py", line: 1, name: "P", vars: [], preview: "", ...(tested ? { tested } : {}) });
    expect(formatCoverage([p(["t"])])).toBe("A test points at the one prompt it can read.");
    expect(formatCoverage([p(["t"]), p(["t"])])).toBe("Tests point at both prompts it can read.");
    expect(formatCoverage([p(["t"]), p(["t"]), p(["t"])])).toBe("Tests point at all 3 prompts it can read.");
    expect(formatCoverage([p()])).toBe("No test points at the one prompt it can read. Start one with: regressly init --prompt <name>");
    expect(formatCoverage([p(), p()])).toMatch(/^No test points at any of the 2 prompts/);
    expect(formatCoverage([{ ...p(), unreadable: "code" }])).toBe("");
  });
});

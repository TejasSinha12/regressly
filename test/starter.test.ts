import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FoundPrompt } from "../src/scan.js";
import { findPrompt, starterFile, starterName } from "../src/starter.js";

const prompt = (p: Partial<FoundPrompt>): FoundPrompt => ({ file: "app/prompts.py", line: 1, name: "answer_prompt", vars: [], preview: "", ...p });

describe("a test file for a prompt of the app", () => {
  it("is named after the prompt", () => {
    for (const [name, file] of [["answer_prompt", "answer-prompt"], ["SYSTEM_PROMPT", "system-prompt"], ["triageAgent.instructions", "triage-agent-instructions"], ["Prompts.ask", "prompts-ask"]])
      expect(starterName(prompt({ name }))).toBe(`${file}.yaml`);
    expect(starterName(prompt({ name: "", file: "prompts/runs/retry.md.jinja" }))).toBe("retry.yaml");
    expect(starterName(prompt({ name: "", file: "prompts/runs/retry.md.jinja" }), true)).toBe("runs-retry.yaml");
    expect(starterName(prompt({ file: "app/billing.py" }), true)).toBe("billing-answer-prompt.yaml");
  });

  it("has every var, and says what the app fills in", () => {
    const text = starterFile(prompt({ vars: ["date_today", "day | title", "no"], filled: { date_today: "{date.today()}" } }), [], { up: "..", first: "# schema" });
    expect(text).toContain('      date_today: ""  # the app fills it with {date.today()}; give it a fixed value\n      "day | title": ""\n      "no": ""\n');
    expect(text).toContain("\nprompt: { file: ../app/prompts.py, name: answer_prompt }\n");
    expect(text).toContain("model: echo");
    // the project's settings name a model already
    expect(starterFile(prompt({}), [], { up: "..", first: "# schema", model: "openai:x" })).not.toContain("model:");
  });

  it("gives a system prompt a question to answer, and names the tools and schema beside it", () => {
    const found = [prompt({ name: "TOOLS", tools: ["find"] }), prompt({ name: "Ticket", answer: true }), prompt({ name: "OTHER", tools: ["x"], file: "app/b.py" }), prompt({ name: "BUILT", tools: [], unreadable: "code" })];
    const text = starterFile(prompt({ name: "SYSTEM_PROMPT" }), found, { up: "../..", first: "# schema" });
    expect(text).toContain('system: { file: ../../app/prompts.py, name: SYSTEM_PROMPT }\nprompt: "{{question}}"\n');
    expect(text).toContain('    vars:\n      question: TODO a question the app gets\n');
    expect(text).toContain("# tools: { file: ../../app/prompts.py, name: TOOLS }\n");
    expect(text).toContain("# output-schema: { file: ../../app/prompts.py, name: Ticket }\n");
    expect(text).not.toMatch(/OTHER|BUILT/);
  });

  it("is made for the prompt a name or a file means", () => {
    const found = [prompt({}), prompt({ name: "greet", file: "app/a.py" }), prompt({ name: "greet", file: "app/b.py" }), prompt({ name: "", file: "prompts/reply.md" }), prompt({ name: "built", unreadable: "the prompt is built with code" }), prompt({ name: "TOOLS", tools: ["a"] })];
    expect(findPrompt(found, "answer_prompt").prompt).toBe(found[0]);
    expect(findPrompt(found, "Answer_Prompt").prompt).toBe(found[0]);
    expect(findPrompt(found, "app/b.py:greet").prompt).toBe(found[2]);
    expect(findPrompt(found, "./prompts/reply.md").prompt).toBe(found[3]);
    expect(findPrompt(found, "greet").problem).toBe('2 prompts fit "greet". Name one of them:\n  app/a.py:greet\n  app/b.py:greet');
    expect(findPrompt(found, "answer_promt").problem).toBe('No prompt called "answer_promt" here. Did you mean answer_prompt? See them all with: regressly scan');
    expect(findPrompt(found, "built").problem).toContain("can't be read from the code: the prompt is built with code");
    expect(findPrompt(found, "TOOLS").prompt).toBeUndefined();
  });
});

describe("regressly init --prompt (built)", () => {
  let dir: string;
  const cli = async (...args: string[]) => {
    try {
      return { code: 0, ...(await promisify(execFile)("node", [resolve("dist/cli.js"), ...args], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, NO_COLOR: "1" } })) };
    } catch (error) {
      return error as { code: number; stdout: string; stderr: string };
    }
  };
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "regressly-starter-"));
    await mkdir(join(dir, "app"));
    const text = 'def reply_prompt(name, question):\n    return f"You are a support agent. Answer {name} politely and in one paragraph: {question}"\n';
    await writeFile(join(dir, "app/a.py"), text);
    await writeFile(join(dir, "app/b.py"), text.replace("politely", "kindly"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("finds a text its owner names, also when it doesn't read like a prompt", async () => {
    await writeFile(join(dir, "app/c.py"), 'TRIAGE = """Sort this ticket: {ticket}"""\nKIND = "bug"\n');
    expect((await cli("scan")).stdout).not.toContain("TRIAGE");
    expect((await cli("init", "--prompt", "app/c.py:TRIAGE")).stdout).toContain("Created regressly/triage.yaml");
    expect(await readFile(join(dir, "regressly/triage.yaml"), "utf8")).toContain("ticket: ");
    // one word is a value, not a prompt
    const no = await cli("init", "--prompt", "KIND");
    expect([no.code, no.stderr]).toEqual([2, expect.stringContaining('No prompt called "KIND" here.')]);
    await rm(join(dir, "regressly"), { recursive: true });
  });

  it("writes files that run as they are, also for two prompts of one name", async () => {
    const made = await cli("init", "--prompt", "app/a.py:reply_prompt", "--prompt", "app/b.py:reply_prompt");
    expect(made.stdout).toContain("Created regressly/reply-prompt.yaml, regressly/b-reply-prompt.yaml. Fill in the vars and the TODO, then run: regressly test");
    expect(await readdir(join(dir, "regressly"))).toEqual(["b-reply-prompt.yaml", "reply-prompt.yaml"]);
    expect(await readFile(join(dir, "regressly/b-reply-prompt.yaml"), "utf8")).toContain("file: ../app/b.py");
    // the checks are still to be written, so nothing passes yet
    expect((await cli("test")).stdout).toContain('answer does not contain "TODO words a good answer must have"');
    expect((await cli("test")).stdout).toContain("Cases 0/2 passed");
  });

  it("never writes over a file, and writes none when one name is wrong", async () => {
    const again = await cli("init", "--prompt", "app/a.py:reply_prompt");
    expect([again.code, again.stderr]).toEqual([2, expect.stringContaining("regressly/reply-prompt.yaml already exists")]);
    await writeFile(join(dir, "app/c.md.prompt"), "You are a support agent. Answer in one paragraph, politely, about the shop.");
    const wrong = await cli("init", "--prompt", "app/c.md.prompt", "--prompt", "nothing_here");
    expect(wrong.code).toBe(2);
    expect(await readdir(join(dir, "regressly"))).toHaveLength(2);
  });
});

import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

describe("regressly init --ci (built)", () => {
  let dir: string;
  const cli = async (cwd: string, ...args: string[]) => {
    try {
      return { code: 0, ...(await promisify(execFile)("node", [resolve("dist/cli.js"), ...args], { cwd, env: { PATH: process.env.PATH, HOME: dir, NO_COLOR: "1" } })) };
    } catch (error) {
      return error as { code: number; stdout: string; stderr: string };
    }
  };
  const project = async (at: string) => {
    const files: Record<string, string> = {
      "app/prompts.py": 'from app.rules import RULES\nSYSTEM = f"You help. {RULES}"\n',
      "app/rules.py": 'RULES = "Be kind."\n',
      "app/other.py": "X = 1\n",
      "src/[id]/ask.md": "Q: {{q}}",
      "tests/q.csv": "q\nHi\n",
      "tests/a.yaml": 'model: anthropic:claude-haiku-5-5\nsystem: { file: ../app/prompts.py, name: SYSTEM }\nprompt: { file: "../src/[id]/ask.md" }\nexpect: [{ max-words: 9 }]\ncases: { file: q.csv }\n',
      "tests/b.yaml": "judge-model: openai:x\nprompt: Hi\ncases: [{ expect: [{ judge: It is kind. }] }]\n",
      ".regressly.yaml": "tests: tests\nmodel: ollama:qwen\n",
    };
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(at, file)), { recursive: true });
      await writeFile(join(at, file), text);
    }
  };
  beforeAll(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), "regressly-ci-")));
    await project(join(dir, "alone"));
    await project(join(dir, "mono/apps/bot"));
    execFileSync("git", ["init", "-q"], { cwd: join(dir, "mono") });
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("runs when a file the tests read is changed, also one that a prompt imports", async () => {
    const out = await cli(join(dir, "alone"), "init", "--ci");
    const flow = parse(await readFile(join(dir, "alone/.github/workflows/prompts.yml"), "utf8"));
    expect(flow.on.pull_request.paths).toEqual([".regressly.yaml", "tests/**", "app/prompts.py", "app/rules.py", "src/\\[id\\]/ask.md"]);
    expect(flow.jobs.prompts.steps.at(-1)).toEqual({ uses: "TejasSinha12/regressly@main", env: { ANTHROPIC_API_KEY: "${{ secrets.ANTHROPIC_API_KEY }}", OPENAI_API_KEY: "${{ secrets.OPENAI_API_KEY }}" } });
    expect(out.stdout).toContain("changes the tests or one of the 3 files they read: app/prompts.py, app/rules.py, src/[id]/ask.md.");
    expect(out.stdout).toContain("Add ANTHROPIC_API_KEY and OPENAI_API_KEY to the repo's secrets");
    expect(out.stdout).toContain("ollama:qwen runs on your own machine");
  });

  it("runs when one of the app-files is changed, for a check that runs a script", async () => {
    const at = join(dir, "script");
    for (const [file, text] of [["app/totals/sum.mjs", ""], ["one.mjs", ""], ["regressly/a.yaml", "model: azure:chat\njudge-model: groq:x\nprompt: Hi\napp-files: [../app/totals, ../one.mjs]\ncases: [{ expect: [{ run: node one.mjs }] }]\n"]]) {
      await mkdir(dirname(join(at, file)), { recursive: true });
      await writeFile(join(at, file), text);
    }
    const out = await cli(at, "init", "--ci");
    // Azure needs the resource's address too
    expect(out.stdout).toContain("Add AZURE_OPENAI_API_KEY, AZURE_OPENAI_ENDPOINT and GROQ_API_KEY to the repo's secrets");
    expect(parse(await readFile(join(at, ".github/workflows/prompts.yml"), "utf8")).on.pull_request.paths).toEqual(["regressly/**", "app/totals/**", "one.mjs"]);
  });

  it("installs Anthropic's package for a cloud, and says that Google needs a login", async () => {
    const at = join(dir, "clouds");
    await mkdir(join(at, "regressly"), { recursive: true });
    await writeFile(join(at, "regressly/a.yaml"), "model: bedrock:us.anthropic.claude-haiku-5-5\njudge-model: vertex:claude-opus-5-5\nprompt: Hi\ncases: [{ expect: [{ judge: polite }] }]\n");
    const out = await cli(at, "init", "--ci");
    expect(out.stdout).toContain("Add AWS_BEARER_TOKEN_BEDROCK, AWS_REGION and ANTHROPIC_VERTEX_PROJECT_ID to");
    expect(out.stdout).toContain("vertex:claude-opus-5-5 needs a login to Google Cloud");
    expect(parse(await readFile(join(at, ".github/workflows/prompts.yml"), "utf8")).jobs.prompts.steps.at(-2)).toEqual({ run: "npm install --no-save @anthropic-ai/bedrock-sdk @anthropic-ai/vertex-sdk" });
  });

  it("is written at the top of the repo for a project in a folder of it", async () => {
    await cli(join(dir, "mono/apps/bot"), "init", "--ci");
    const flow = parse(await readFile(join(dir, "mono/.github/workflows/prompts.yml"), "utf8"));
    expect(flow.on.pull_request.paths[1]).toBe("apps/bot/tests/**");
    expect(flow.jobs.prompts.steps[2].with.path).toBe("apps/bot/.regressly/cache");
    expect(flow.jobs.prompts.steps.at(-1).with).toEqual({ "working-directory": "apps/bot" });
  });

  it("writes its own workflow again, and never over another one", async () => {
    const file = join(dir, "alone/.github/workflows/prompts.yml");
    expect((await cli(join(dir, "alone"), "init", "--ci")).code).toBe(0);
    await writeFile(file, "name: mine\n");
    const out = await cli(join(dir, "alone"), "init", "--ci");
    expect([out.code, out.stderr]).toEqual([2, expect.stringContaining("already exists and was not written by regressly")]);
    expect(await readFile(file, "utf8")).toBe("name: mine\n");
  });

  it("needs tests first", async () => {
    await mkdir(join(dir, "empty"));
    expect((await cli(join(dir, "empty"), "init", "--ci")).stderr).toContain("No regressly here, and a workflow needs tests to run. Start with: regressly init");
  });
});

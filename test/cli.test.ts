import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";

const exec = promisify(execFile);
const CLI = resolve("dist/cli.js");
let dir: string;

/** Run the built CLI in a scratch folder, with no API keys, and return its output and exit code. */
async function cli(...args: string[]) {
  try {
    const { stdout, stderr } = await exec("node", [CLI, ...args], {
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: dir, NO_COLOR: "1" },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "regressly-cli-"));
});

describe("cli (built)", () => {
  it("shows the results even when .regressly can't be written", async () => {
    const home = dir;
    dir = await mkdtemp(join(tmpdir(), "regressly-cli-"));
    await writeFile(join(dir, "t.yaml"), "model: echo\nprompt: hi\ncases: [{ expect: [{ contains: hi }] }]");
    await writeFile(join(dir, ".regressly"), "a file, not a folder");
    const out = await cli("test", "t.yaml");
    dir = home;
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("All cases passed.");
    expect(out.stderr).toContain("Could not write .regressly/last.json");
  });

  it("init, test, then catches a regression against the saved baseline", async () => {
    expect((await cli("init")).stdout).toContain("Created regressly/example.yaml and .regressly.yaml");
    const first = await cli("test", "--out", ".regressly/base.json");
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("All cases passed.");
    expect(JSON.parse(await readFile(join(dir, ".regressly/last.json"), "utf8")).passed).toBe(2);
    expect(await readFile(join(dir, ".regressly/.gitignore"), "utf8")).toContain("cache/");

    // a prompt change that drops the refund wording: the case that passed now fails
    const file = join(dir, "regressly/example.yaml");
    await writeFile(file, (await readFile(file, "utf8")).replace("Can I get a refund within 30 days?", "Can I get my money back?"));
    const second = await cli("test", "--compare", ".regressly/base.json", "--markdown", "out/summary.md", "--junit", "out/junit.xml", "--html", "out/report.html");
    expect(second.code).toBe(1);
    expect(second.stdout).toContain("refund policy passed before, fails now");
    expect(await readFile(join(dir, "out/summary.md"), "utf8")).toContain("**Passed before, fail now:**\n- example: refund policy");
    const junit = await readFile(join(dir, "out/junit.xml"), "utf8");
    expect(junit).toContain('<testsuites name="regressly" tests="2" failures="1" errors="0"');
    expect(junit).toContain('name="refund policy"');
    expect(junit).toContain('type="regression"');
    const html = await readFile(join(dir, "out/report.html"), "utf8");
    expect(html).toContain("regressly: Got worse");
    expect(html).toContain("<b>refund policy</b> <span class=\"tag fail\">passed before, fails now</span>");

    const json = await cli("compare", ".regressly/base.json", ".regressly/last.json", "--json");
    expect(json.code).toBe(1);
    expect(JSON.parse(json.stdout).suites[0].broke).toEqual(["refund policy"]);
  });

  it("init --agent adds the agent's instructions, also in a project that has its test files already", async () => {
    const both = await cli("init", "--agent", "claude,codex");
    expect(both.code).toBe(0);
    expect(both.stdout).toContain("Created .claude/skills/regressly/SKILL.md\nCreated AGENTS.md\n");
    expect(both.stdout).not.toContain("example.yaml");
    const wrong = await cli("init", "--agent", "copilot");
    expect(wrong.code).toBe(2);
    expect(wrong.stderr).toContain('--agent takes claude, cursor, codex, not "copilot"');
    expect((await cli("init")).code).toBe(2);
  });

  it("reads API keys from --env or the env setting, which may be missing (CI has no .env)", async () => {
    const project = await mkdtemp(join(tmpdir(), "regressly-envfile-"));
    const at = (...args: string[]) => exec("node", [CLI, ...args], { cwd: project, env: { PATH: process.env.PATH, HOME: project, NO_COLOR: "1" } }).then((r) => ({ code: 0, ...r }), (e) => e as { code: number; stderr: string });
    await writeFile(join(project, "t.yaml"), "model: groq:x\nprompt: hi\ncases:\n  - expect: [{ contains: hi }]\n");
    expect((await at("test", "t.yaml")).stderr).toContain("Set GROQ_API_KEY");
    expect((await at("test", "t.yaml", "--env", "none.env")).stderr).toContain("--env: none.env does not exist");
    await writeFile(join(project, ".regressly.yaml"), "env: .env\n");
    expect((await at("test", "t.yaml")).stderr).toContain("Set GROQ_API_KEY");
    await writeFile(join(project, ".env"), "OPENAI_BASE_URL=http://127.0.0.1:9/v1\n");
    // a closed local port: the address was read, so the call is tried and can't connect
    const tried = await at("test", "t.yaml", "--model", "openai:x");
    expect(tried.stderr).toContain("Could not reach http://127.0.0.1:9/v1/chat/completions");
  }, 20_000);

  it("--list shows the cases without calling a model, and still catches a broken file", async () => {
    const list = await cli("test", "--list");
    expect(list.code).toBe(0);
    expect(list.stdout).toBe("regressly/example.yaml  example  echo\n  refund policy  3 checks\n  opening hours  3 checks\n\n2 cases in 1 file. Nothing was run.\n");
    expect((await cli("test", "--list", "--filter", "refund")).stdout).toContain('1 case matching "refund" in 1 file.');
    const json = JSON.parse((await cli("test", "--list", "--json", "--model", "anthropic:claude-haiku-5-5")).stdout);
    expect(json).toEqual([{ file: "regressly/example.yaml", name: "example", model: "anthropic:claude-haiku-5-5", cases: [{ name: "refund policy", checks: 3 }, { name: "opening hours", checks: 3 }] }]);
    await mkdir(join(dir, "broken"), { recursive: true });
    await writeFile(join(dir, "broken/t.yaml"), "model: echo\nprompt: '{{a}} {{b}}'\ncases:\n  - name: x\n    vars: { a: 1 }\n");
    const bad = await cli("test", "broken", "--list");
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('has no var called "b"');
  });

  it("--list --verbose shows the full text each case sends, with nothing cut", async () => {
    await mkdir(join(dir, "sent"), { recursive: true });
    const long = "word ".repeat(1000).trim();
    await writeFile(
      join(dir, "sent/chat.yaml"),
      `model: echo
system: "You work for {{shop}}."
prompt: "{{q}}"
tools: [{ name: get_order }]
vars: { shop: Acme }
history: [{ user: "Hi, {{shop}}" }, { assistant: Hello! }]
expect: [{ max-words: 60 }]
cases:
  - name: late order
    vars: { q: "Where is it?\\n${long}" }
    tool-results: [{ call: get_order, args: { note: "${long}" }, result: late }]
    expect: [{ icontains: sorry }]
`,
    );
    const { stdout, code } = await cli("test", "sent", "--list", "--verbose");
    expect(code).toBe(0);
    expect(stdout).toBe(`sent/chat.yaml  chat  echo
  tools: get_order
  late order  2 checks
    system
      You work for Acme.
    user
      Hi, Acme
    assistant
      Hello!
    user
      Where is it?
      ${long}
    assistant called get_order({"note":"${long}"}), which returned
      late
    checks
      max-words 60
      icontains "sorry"

1 case in 1 file. Nothing was run.
`);
    const [file] = JSON.parse((await cli("test", "sent", "--list", "--verbose", "--json")).stdout);
    expect(file.cases[0]).toMatchObject({ name: "late order", checks: 2, expect: ["max-words 60", 'icontains "sorry"'], request: { system: "You work for Acme.", prompt: `Where is it?\n${long}` } });
  });

  it("lists the tools a file offers, and fails a tool-call check when the model calls no tool", async () => {
    await mkdir(join(dir, "tooled"), { recursive: true });
    await writeFile(join(dir, "tools.json"), JSON.stringify([{ type: "function", function: { name: "get_order", parameters: { type: "object", properties: { order_id: { type: "string" } } } } }]));
    await writeFile(
      join(dir, "tooled/orders.yaml"),
      "model: echo\nprompt: '{{q}}'\ntools: { file: ../tools.json }\ncases:\n  - name: lookup\n    vars: { q: Where is order 123? }\n    expect: [{ tool-call: { name: get_order, args: { order_id: '123' } } }]\n",
    );
    const list = await cli("test", "tooled", "--list");
    expect(list.stdout).toContain("tooled/orders.yaml  orders  echo\n  tools: get_order\n  lookup  1 check");
    expect(JSON.parse((await cli("test", "tooled", "--list", "--json")).stdout)[0].tools).toEqual(["get_order"]);
    const ran = await cli("test", "tooled");
    expect(ran.code).toBe(1);
    expect(ran.stdout).toContain('the model called no tool (it answered "Where is order 123?")');
  });

  it("--filter runs only matching cases and compares them with the same cases of the baseline", async () => {
    const run = await cli("test", "--filter", "OPENING", "--compare", ".regressly/base.json", "--markdown", "out/filtered.md");
    expect(run.stderr).toContain("Running 1 case from 1 file");
    expect(run.code).toBe(0);
    expect(run.stdout).toContain('Filter   only cases matching "OPENING"');
    expect(run.stdout).toContain("No regressions.");
    expect(await readFile(join(dir, "out/filtered.md"), "utf8")).toContain("only cases matching `OPENING`");
    expect((await cli("test", "--filter", "nope")).stderr).toContain('No case or test file name contains "nope". Cases: example: refund policy, example: opening hours');
    expect((await cli("test", "--filter", "opening", "--out", "x.json")).stderr).toContain("should hold every case");
  });

  it("--failed runs only the cases that failed last time, until none are left", async () => {
    const home = dir;
    dir = await mkdtemp(join(tmpdir(), "regressly-cli-"));
    const file = (b: string, c: string) => `model: echo\nprompt: "{{q}}"\ncases:\n  - { name: a, vars: { q: ok }, expect: [{ contains: ok }] }\n  - { name: b, vars: { q: ${b} }, expect: [{ contains: ok }] }\n  - { name: c, vars: { q: ${c} }, expect: [{ contains: ok }] }\n`;
    try {
      await mkdir(join(dir, "regressly"));
      await writeFile(join(dir, "regressly/t.yaml"), file("ok", "ok"));
      expect((await cli("test", "--failed")).stderr).toContain("There is no last run");
      await cli("test", "--out", "base.json");
      await writeFile(join(dir, "regressly/t.yaml"), file("no", "no"));
      expect((await cli("test", "--compare", "base.json")).stdout).toContain("2 broke");
      expect((await cli("test", "--failed", "--list")).stdout).toContain("2 cases in 1 file");
      expect((await cli("test", "--failed", "--out", "x.json")).stderr).toContain("Run without --failed to save one");

      await writeFile(join(dir, "regressly/t.yaml"), file("ok", "no"));
      const half = await cli("test", "--failed", "--compare", "base.json");
      expect(half.code).toBe(1);
      expect(half.stdout).toContain("Cases 1/2 passed");
      expect(half.stdout).toContain("only cases that failed in the last run");
      expect(half.stdout).toContain("1 broke");
      // the case that was left out isn't a deleted one
      expect(half.stdout).not.toContain("no longer tested");

      await writeFile(join(dir, "regressly/t.yaml"), file("ok", "ok"));
      const fixed = await cli("test", "--failed", "--compare", "base.json");
      expect(fixed.code).toBe(0);
      expect(fixed.stdout).toContain("Cases 1/1 passed");
      const none = await cli("test", "--failed");
      expect(none.code).toBe(0);
      expect(none.stdout).toContain("No case failed in the last run");
    } finally {
      dir = home;
    }
  });

  it("compare --max-cost-increase fails a run whose answers are fine but cost too much more", async () => {
    const saved = (cost: number) =>
      JSON.stringify({
        version: 1,
        ranAt: "2026-12-07T00:00:00Z",
        quality: 100,
        passed: 1,
        total: 1,
        cost,
        suites: [{ name: "bot", file: "bot.yaml", model: "anthropic:claude-haiku-5-5", quality: 100, passed: 1, total: 1, cost, ms: 900, cases: [{ name: "a", pass: true, checks: [], output: "", ms: 900, cost }] }],
      });
    await writeFile(join(dir, "cheap.json"), saved(0.01));
    await writeFile(join(dir, "dear.json"), saved(0.02));
    expect((await cli("compare", "cheap.json", "dear.json")).code).toBe(0);
    const limited = await cli("compare", "cheap.json", "dear.json", "--max-cost-increase", "50%");
    expect(limited.code).toBe(1);
    expect(limited.stdout).toContain("Cost rose 100% ($0.01 -> $0.02 for the same tests), more than the 50% allowed");
    expect((await cli("compare", "cheap.json", "dear.json", "--max-cost-increase", "lots")).stderr).toContain("takes a percent");
    // the same report files as regressly test, for CI jobs that save their runs
    await cli("compare", "cheap.json", "dear.json", "--max-cost-increase", "50", "--markdown", "cmp/summary.md", "--junit", "cmp/junit.xml", "--html", "cmp/report.html");
    expect(await readFile(join(dir, "cmp/summary.md"), "utf8")).toContain("❌ **regressly: cost rose too much**");
    expect(await readFile(join(dir, "cmp/summary.md"), "utf8")).toContain("compared with `cheap.json`");
    expect(await readFile(join(dir, "cmp/junit.xml"), "utf8")).toContain('<testcase classname="bot" name="a"');
    expect(await readFile(join(dir, "cmp/report.html"), "utf8")).toContain("Cost rose 100% ($0.01 → $0.02 for the same tests)");
  });

  it("compare --max-slower fails a run whose answers are fine but much slower, also from .regressly.yaml", async () => {
    const saved = (ms: number) =>
      JSON.stringify({
        version: 1,
        ranAt: "2026-12-10T00:00:00Z",
        quality: 100,
        passed: 1,
        total: 1,
        suites: [{ name: "bot", file: "bot.yaml", model: "ollama:llama3", quality: 100, passed: 1, total: 1, ms, cases: [{ name: "a", pass: true, checks: [], output: "", ms }] }],
      });
    await writeFile(join(dir, "fast.json"), saved(800));
    await writeFile(join(dir, "slow.json"), saved(2000));
    expect((await cli("compare", "fast.json", "slow.json")).code).toBe(0);
    const limited = await cli("compare", "fast.json", "slow.json", "--max-slower", "50");
    expect(limited.code).toBe(1);
    expect(limited.stdout).toContain("Answers got 150% slower (median 800 ms -> 2.0 s for the same cases), more than the 50% allowed");
    expect((await cli("compare", "fast.json", "slow.json", "--max-slower", "200%")).code).toBe(0);
    expect((await cli("compare", "fast.json", "slow.json", "--max-slower", "fast")).stderr).toContain("--max-slower takes a percent");
    const config = await readFile(join(dir, ".regressly.yaml"), "utf8").catch(() => undefined);
    await writeFile(join(dir, ".regressly.yaml"), "max-slower: 100\n");
    try {
      expect((await cli("compare", "fast.json", "slow.json")).code).toBe(1);
    } finally {
      if (config === undefined) await rm(join(dir, ".regressly.yaml"));
      else await writeFile(join(dir, ".regressly.yaml"), config);
    }
  });

  it("--compare <git ref> runs the same tests at that commit as the baseline", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-git-"));
    const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    await git("init", "-q", "-b", "main");
    await exec("node", [CLI, "init"], { cwd: repo });
    await git("add", "-A");
    await git("commit", "-qm", "tests");

    const file = join(repo, "regressly/example.yaml");
    await writeFile(file, (await readFile(file, "utf8")).replace("Can I get a refund within 30 days?", "Can I get my money back?"));
    const run = async (...args: string[]) =>
      exec("node", [CLI, ...args], { cwd: repo, env: { PATH: process.env.PATH, HOME: repo, NO_COLOR: "1" } }).then(
        (r) => ({ code: 0, ...r }),
        (e) => e as { code: number; stdout: string; stderr: string },
      );
    const worse = await run("test", "--compare", "main");
    expect(worse.code).toBe(1);
    expect(worse.stdout).toMatch(/Compared with main \([0-9a-f]+\)/);
    expect(worse.stdout).toContain("refund policy passed before, fails now");

    const unknown = await run("test", "--compare", "no-such-branch");
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("not a saved run or a git commit");
  });

  it("reads defaults from .regressly.yaml, and flags win", async () => {
    const project = await mkdtemp(join(tmpdir(), "regressly-config-"));
    await exec("mkdir", ["-p", join(project, "prompts")]);
    await writeFile(join(project, "prompts/hello.yaml"), "prompt: hello {{who}}\ncases:\n  - vars: { who: you }\n    expect: [{ contains: hello you }]\n");
    await writeFile(join(project, ".regressly.yaml"), "model: echo\ntests: prompts\n");
    const env = { PATH: process.env.PATH, HOME: project, NO_COLOR: "1" };
    const ok = await exec("node", [CLI, "test"], { cwd: project, env });
    expect(ok.stdout).toMatch(/hello +✓ 1\/1 +quality 100 +echo/);
    const flag = await exec("node", [CLI, "test", "--model", "nope"], { cwd: project, env }).catch((e) => e);
    expect(flag.stderr).toContain("provider:model");
    await writeFile(join(project, ".regressly.yaml"), "modle: echo\n");
    const typo = await exec("node", [CLI, "test"], { cwd: project, env }).catch((e) => e);
    expect(typo.code).toBe(2);
    expect(typo.stderr).toContain('unknown setting "modle"');
  });

  it("explains setup problems with exit code 2", async () => {
    expect((await cli("test", "--model", "nope")).stderr).toContain("provider:model");
    const noKey = await cli("test", "--model", "anthropic:claude-haiku-5-5");
    expect(noKey.code).toBe(2);
    expect(noKey.stderr).toContain("ANTHROPIC_API_KEY");
    expect((await cli("test", "missing-folder")).stderr).toContain("missing-folder does not exist");
    expect((await cli("frobnicate")).code).toBe(2);
  });

  it("tests the app's real prompt files, and fails when the prompt file changes for the worse", async () => {
    await mkdir(join(dir, "app/prompts"), { recursive: true });
    await mkdir(join(dir, "app/regressly"), { recursive: true });
    await writeFile(join(dir, "app/prompts/summarize.md"), "Summarize for {{audience}}: {{text}}");
    await writeFile(
      join(dir, "app/regressly/summarize.yaml"),
      "model: echo\nprompt: { file: ../prompts/summarize.md }\ncases:\n  - name: kids\n    vars: { audience: kids, text: the moon }\n    expect: [{ contains: for kids }]\n",
    );
    const first = await cli("test", "app/regressly", "--out", "app/base.json");
    expect(first.code).toBe(0);
    await writeFile(join(dir, "app/prompts/summarize.md"), "Summarize: {{text}}");
    const second = await cli("test", "app/regressly", "--compare", "app/base.json");
    expect(second.code).toBe(1);
    expect(second.stdout).toContain("kids");
  });

  it("scan lists prompts in code, and a test can use the line it prints", async () => {
    await mkdir(join(dir, "bot"), { recursive: true });
    await writeFile(
      join(dir, "bot/prompts.py"),
      'def answer_prompt(question):\n    return f"You are the Acme help bot. Answer the customer question in one short paragraph: {question}"\n',
    );
    const scanned = await cli("scan", "bot");
    expect(scanned.code).toBe(0);
    expect(scanned.stdout).toContain("bot/prompts.py:2  answer_prompt  (vars: question)");
    const line = /prompt: \{ file: .*answer_prompt \}/.exec(scanned.stdout)![0];
    await mkdir(join(dir, "scanned"), { recursive: true });
    await writeFile(join(dir, "scanned/bot.yaml"), `model: echo\n${line}\ncases:\n  - vars: { question: Where is my order? }\n    expect: [{ contains: Where is my order }]\n`);
    expect((await cli("test", "scanned")).code).toBe(0);
    expect(JSON.parse((await cli("scan", "bot", "--json")).stdout)[0]).toMatchObject({ file: "bot/prompts.py", name: "answer_prompt" });
    expect((await cli("scan", "missing")).code).toBe(2);
  });

  it("init writes a commented settings file that loads as no settings, and never overwrites", async () => {
    const own = await mkdtemp(join(tmpdir(), "regressly-init-"));
    const init = () => exec("node", [CLI, "init"], { cwd: own, env: { PATH: process.env.PATH, NO_COLOR: "1" } });
    expect((await init()).stdout).toContain("Created regressly/example.yaml and .regressly.yaml");
    const { parseConfig } = await import("../src/config.js");
    expect(parseConfig(await readFile(join(own, ".regressly.yaml"), "utf8"), ".regressly.yaml")).toEqual({ file: ".regressly.yaml" });
    // uncommenting a line gives a valid setting
    const uncommented = (await readFile(join(own, ".regressly.yaml"), "utf8")).replace("# model: ", "model: ").replace("# concurrency: 4", "concurrency: 4");
    expect(parseConfig(uncommented, "x")).toMatchObject({ model: "anthropic:claude-haiku-5-5", concurrency: 4 });

    await writeFile(join(own, ".regressly.yaml"), "model: echo\n");
    await expect(init()).rejects.toMatchObject({ stderr: expect.stringContaining("already exist") });
    expect(await readFile(join(own, ".regressly.yaml"), "utf8")).toBe("model: echo\n");
  });
});

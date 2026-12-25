import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const exec = promisify(execFile);
const CLI = resolve("dist/cli.js");

interface Step {
  name: string;
  id?: string;
  run: string;
}

async function steps(): Promise<Step[]> {
  return parse(await readFile("action.yml", "utf8")).runs.steps;
}

/** Run one of the action's shell steps the way GitHub would, with its env, in a scratch folder. */
async function runStep(step: Step, cwd: string, env: Record<string, string>) {
  return exec("bash", ["-e", "-c", step.run], { cwd, env: { PATH: process.env.PATH!, HOME: cwd, NO_COLOR: "1", ...env } }).then(
    (r) => ({ code: 0, ...r }),
    (e) => e as { code: number; stdout: string; stderr: string },
  );
}

describe("GitHub Action", () => {
  it("every shell step is valid bash", async () => {
    for (const step of await steps()) {
      if (step.run) await exec("bash", ["-n", "-c", step.run]);
    }
  });

  it("runs the tests against the pull request's target branch and writes the summary and outputs", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-action-"));
    const remote = await mkdtemp(join(tmpdir(), "regressly-remote-"));
    const git = (cwd: string, ...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd });
    await git(remote, "init", "-q", "--bare", "-b", "main");
    await git(repo, "init", "-q", "-b", "main");
    await exec("node", [CLI, "init"], { cwd: repo });
    await git(repo, "add", "-A");
    await git(repo, "commit", "-qm", "tests");
    await git(repo, "remote", "add", "origin", remote);
    await git(repo, "push", "-q", "origin", "main");

    // the pull request rewords the refund question, which breaks a case that passed on main
    const file = join(repo, "regressly/example.yaml");
    await writeFile(file, (await readFile(file, "utf8")).replace("Can I get a refund within 30 days?", "Can I get my money back?"));

    const run = (await steps()).find((s) => s.id === "run")!;
    const temp = await mkdtemp(join(tmpdir(), "regressly-runner-"));
    const env = {
      REGRESSLY_CLI: CLI,
      INPUT_COMPARE: "",
      INPUT_TESTS: "",
      INPUT_ARGS: "--concurrency 2",
      BASE_REF: "main",
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: join(temp, "output"),
      GITHUB_STEP_SUMMARY: join(temp, "step-summary"),
    };
    const result = await runStep(run, repo, env);
    expect(result.code).toBe(0); // the step records the exit code; the last step fails the job
    expect(result.stdout).toMatch(/Compared with origin\/main \([0-9a-f]+\)/);
    const output = await readFile(env.GITHUB_OUTPUT, "utf8");
    expect(output).toContain("code=1");
    expect(output).toContain("passed=1\ntotal=2");
    expect(await readFile(env.GITHUB_STEP_SUMMARY, "utf8")).toContain("**Passed before, fail now:**\n- example: refund policy");
    expect(output).toContain(`report=${join(temp, "regressly-report.html")}`);
    expect(await readFile(join(temp, "regressly-report.html"), "utf8")).toContain("regressly: Got worse");

    const last = (await steps()).at(-1)!;
    expect((await runStep(last, repo, { CODE: "1" })).code).toBe(1);
    expect((await runStep(last, repo, { CODE: "0" })).code).toBe(0);
    expect((await runStep(last, repo, {})).code).toBe(2);
  });

  it("passes the pull request that adds the first tests, when the target branch has none", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-action-first-"));
    const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    await git("init", "-q", "-b", "main");
    await git("commit", "-qm", "app without tests", "--allow-empty");
    await exec("node", [CLI, "init"], { cwd: repo });
    const run = (await steps()).find((s) => s.id === "run")!;
    const env = { REGRESSLY_CLI: CLI, INPUT_COMPARE: "main", INPUT_TESTS: "", INPUT_ARGS: "", BASE_REF: "", RUNNER_TEMP: repo, GITHUB_OUTPUT: join(repo, "o"), GITHUB_STEP_SUMMARY: join(repo, "s") };
    const result = await runStep(run, repo, env);
    expect(result.stderr).toContain("has none of these tests yet, so every case counts as new");
    expect(result.stdout).toContain("Every case is new, so nothing got worse.");
    expect(await readFile(env.GITHUB_OUTPUT, "utf8")).toContain("code=0");
    const summary = await readFile(env.GITHUB_STEP_SUMMARY, "utf8");
    expect(summary).toContain("first tests, nothing to compare with yet");
    expect(summary).toContain("Quality **100**/100");
    expect(await readFile(join(repo, "regressly-report.html"), "utf8")).toContain("First tests, nothing to compare with yet");
  });

  it('compare: none only runs the tests', async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-action-"));
    await exec("node", [CLI, "init"], { cwd: dir });
    const run = (await steps()).find((s) => s.id === "run")!;
    const env = { REGRESSLY_CLI: CLI, INPUT_COMPARE: "none", INPUT_TESTS: "regressly", INPUT_ARGS: "", BASE_REF: "", RUNNER_TEMP: dir, GITHUB_OUTPUT: join(dir, "o"), GITHUB_STEP_SUMMARY: join(dir, "s") };
    const result = await runStep(run, dir, env);
    expect(result.stdout).toContain("All cases passed.");
    expect(await readFile(env.GITHUB_OUTPUT, "utf8")).toContain("code=0");
  });

  it("writes a summary when the tests can't start, so an earlier good comment is replaced", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-action-bad-"));
    await writeFile(join(repo, "bad.yaml"), "prompt: Hi\nexpects: []\ncases:\n  - expect: [{ contains: Hi }]\n");
    const temp = await mkdtemp(join(tmpdir(), "regressly-runner-"));
    const run = (await steps()).find((s) => s.id === "run")!;
    const result = await runStep(run, repo, { REGRESSLY_CLI: CLI, INPUT_COMPARE: "none", INPUT_TESTS: "bad.yaml", INPUT_ARGS: "", BASE_REF: "", RUNNER_TEMP: temp, GITHUB_OUTPUT: join(temp, "output"), GITHUB_STEP_SUMMARY: join(temp, "step-summary") });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('unknown setting "expects"');
    const summary = await readFile(join(temp, "regressly-summary.md"), "utf8");
    expect(summary).toContain("the tests could not run");
    expect(summary).toContain('unknown setting "expects". Did you mean "expect"?');
    expect(await readFile(join(temp, "output"), "utf8")).toContain("code=2");
  });

  it("gives no score from an earlier run when the tests can't start", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-action-old-"));
    await exec("node", [CLI, "init"], { cwd: repo });
    await exec("node", [CLI, "test"], { cwd: repo });
    const temp = await mkdtemp(join(tmpdir(), "regressly-runner-"));
    const run = (await steps()).find((s) => s.id === "run")!;
    await runStep(run, repo, { REGRESSLY_CLI: CLI, INPUT_COMPARE: "none", INPUT_TESTS: "missing.yaml", INPUT_ARGS: "", BASE_REF: "", RUNNER_TEMP: temp, GITHUB_OUTPUT: join(temp, "output"), GITHUB_STEP_SUMMARY: join(temp, "step-summary") });
    const output = await readFile(join(temp, "output"), "utf8");
    expect(output).toContain("code=2");
    expect(output).not.toContain("quality=");
  });
});

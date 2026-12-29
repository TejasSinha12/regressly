import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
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
  dir = await mkdtemp(join(tmpdir(), "regressly-cli-errors-"));
});

describe("help and typos (built)", () => {
  it("shows the help for regressly test --help", async () => {
    for (const args of [["test", "--help"], ["compare", "-h"], ["scan", "--help"]]) {
      const r = await cli(...args);
      expect([r.code, r.stdout.startsWith("regressly: regression tests")]).toEqual([0, true]);
    }
  });

  it("names the option or command that was probably meant", async () => {
    expect(await cli("test", "--modle", "echo")).toMatchObject({ code: 2, stderr: "Unknown option --modle. Did you mean --model?\n" });
    expect((await cli("test", "--no_cache")).stderr).toContain("Did you mean --no-cache?");
    expect((await cli("test", "--frobnicate")).stderr).toBe("Unknown option --frobnicate. Run regressly help to see the options.\n");
    expect((await cli("test", "--model")).stderr).toMatch(/--model.* argument missing/);
    expect((await cli("tset")).stderr).toContain("Did you mean regressly test?");
  });
});

describe("files that can't be written (built)", () => {
  it("still shows the results, and exits 2", async () => {
    await writeFile(join(dir, "plain.txt"), "a file, not a folder");
    await writeFile(join(dir, "one.yaml"), "model: echo\nprompt: Hi\ncases:\n  - expect: [{ contains: Hi }]\n");
    const r = await cli("test", "one.yaml", "--out", "plain.txt/run.json", "--html", "plain.txt/r.html");
    expect(r.code).toBe(2);
    expect(r.stdout).toContain("All cases passed.");
    expect(r.stderr).toContain("Could not write plain.txt/run.json");
    expect(r.stderr).toContain("Could not write plain.txt/r.html");
  });
});

describe("when no model call works (built)", () => {
  it("writes the reports, so CI shows why", async () => {
    await writeFile(join(dir, "down.yaml"), "model: anthropic:claude-haiku-5-5\nprompt: Hi\ncases:\n  - expect: [{ contains: Hi }]\n");
    const r = await cli("test", "down.yaml", "--markdown", "down.md", "--junit", "down.xml");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("Every model call failed");
    expect(await readFile(join(dir, "down.md"), "utf8")).toContain("1 of 1 cases failed");
    expect(await readFile(join(dir, "down.xml"), "utf8")).toContain('errors="1"');
  });
});

describe("--failed after a rename (built)", () => {
  it("says the failed case is gone instead of that nothing failed", async () => {
    const file = (name: string) => writeFile(join(dir, "renamed.yaml"), `model: echo\nprompt: Hi\ncases:\n  - name: ${name}\n    expect: [{ contains: Bye }]\n`);
    await file("old name");
    expect((await cli("test", "renamed.yaml")).code).toBe(1);
    await file("new name");
    const r = await cli("test", "renamed.yaml", "--failed");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("don't have the case that failed in the last run (old name)");
  });
});

describe("--filter given twice (built)", () => {
  it("runs the cases that match either text, not only the last one", async () => {
    await writeFile(join(dir, "many.yaml"), "model: echo\nprompt: Hi\nexpect: [{ contains: Hi }]\ncases: [{ name: refund }, { name: hours }, { name: delivery }]\n");
    const r = await cli("test", "many.yaml", "--filter", "refund", "--filter", "HOURS");
    expect(r.stdout).toContain("Cases 2/2 passed");
    expect(r.stdout).toContain('only cases matching "refund" or "HOURS"');
    expect((await cli("test", "many.yaml", "--filter", "zebra", "--filter", "lion")).stderr).toContain('contains "zebra" or "lion"');
  });
});

describe("--pass-rate (built)", () => {
  it("needs a percent, and several runs", async () => {
    expect((await cli("test", "--repeat", "5", "--pass-rate", "0.8")).stderr).toContain("--pass-rate takes a percent from 1 to 100");
    expect((await cli("test", "--pass-rate", "80")).stderr).toContain("add --repeat, e.g. --repeat 5 --pass-rate 80");
  });
});

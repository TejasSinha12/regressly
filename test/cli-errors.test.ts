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

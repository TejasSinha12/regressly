import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, expect, it } from "vitest";

let dir: string;
const cli = (...args: string[]) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((done) =>
    execFile("node", [resolve("dist/cli.js"), ...args], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, NO_COLOR: "1" } }, (error, stdout, stderr) => done({ code: Number(error?.code ?? 0), stdout, stderr })),
  );

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "regressly-show-"));
  await writeFile(join(dir, "t.yaml"), `model: echo\nprompt: "{{text}}"\ncases:\n  - { name: long, vars: { text: "First line ${"word ".repeat(40)}\\nLast line" }, expect: [{ contains: Last }] }\n  - { name: wrong, vars: { text: Hello }, expect: [{ contains: Bye }] }\n`);
});

it("says what to do when nothing ran yet, or the file isn't there", async () => {
  expect(await cli("show")).toMatchObject({ code: 2, stderr: "There is no last run to show. Run: regressly test\n" });
  expect((await cli("show", "nope.json")).stderr).toBe("Could not read nope.json.\n");
});

it("prints the last run's answers in full, and ends well though a case failed", async () => {
  expect((await cli("test", "t.yaml")).code).toBe(1);
  const all = await cli("show");
  expect(all.code).toBe(0);
  expect(all.stdout).toMatch(/✓ long\n {4}answer\n {6}First line (word ){40}\n {6}Last line/);
  expect(all.stdout).toMatch(/✗ wrong\n {4}- answer does not contain "Bye"\n {4}answer\n {6}Hello/);
  expect(all.stdout).toMatch(/2 cases of the run saved .* UTC\. Quality 50\/100, 1 passed\./);
});

it("picks cases, and writes a report of the whole run", async () => {
  const failed = await cli("show", ".regressly/last.json", "--failed");
  expect(failed.stdout).not.toContain("long");
  expect(failed.stdout).toContain("1 of 2 cases");
  expect((await cli("show", "--filter", "LON")).stdout).toContain("Last line");
  expect((await cli("show", "--filter", "nope")).code).toBe(2);
  expect(await cli("show", "--html", "out/report.html")).toMatchObject({ code: 0, stdout: "" });
  expect(await readFile(join(dir, "out/report.html"), "utf8")).toContain("Last line");
  expect((await cli("show", "--failed", "--html", "x.html")).stderr).toContain("--html writes the whole run");
});

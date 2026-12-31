import { execFile } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { run } from "../src/run.js";
import { loadSuites } from "../src/suite.js";

describe("examples", () => {
  it("every example's test files load and run on the echo model", async () => {
    const examples = (await readdir("examples", { withFileTypes: true })).filter((e) => e.isDirectory());
    expect(examples.length).toBeGreaterThan(0);
    for (const example of examples) {
      const suites = await loadSuites([join("examples", example.name, "regressly")]);
      const result = await run(suites, { model: "echo" });
      expect(result.total, example.name).toBeGreaterThan(0);
      for (const s of result.suites) for (const c of s.cases) expect(c.error, `${example.name}: ${c.name}`).toBeUndefined();
    }
  });

  it("whole-app passes as it is, and catches the broken search its README describes (built)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-whole-app-"));
    await cp("examples/whole-app", dir, { recursive: true });
    const cli = (...args: string[]) => promisify(execFile)("node", [resolve("dist/cli.js"), "test", ...args], { cwd: dir }).then((r) => ({ code: 0, ...r }), (e) => e as { code: number; stdout: string });
    expect((await cli("--out", "baseline.json")).code).toBe(0);
    const app = join(dir, "app/answer.mjs");
    const code = await readFile(app, "utf8");
    const broken = code.replace(".filter((word) => !SMALL_WORDS.has(word))", "");
    expect(broken).not.toBe(code);
    await writeFile(app, broken);
    const after = await cli("--compare", "baseline.json");
    expect(after.code).toBe(1);
    const shown = (await readFile("examples/whole-app/README.md", "utf8")).split("```\n")[3];
    expect(shown).toContain("1 broke");
    expect(after.stdout).toContain(shown.trim());
  });

  it("chat-that-remembers passes as it is, and shows what its README says when the bot forgets (built)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-chat-"));
    await cp("examples/chat-that-remembers", dir, { recursive: true });
    const cli = (...args: string[]) => promisify(execFile)("node", [resolve("dist/cli.js"), ...args], { cwd: dir }).then((r) => ({ code: 0, ...r }), (e) => e as { code: number; stdout: string });
    expect((await cli("test")).code).toBe(0);
    const app = join(dir, "app/order-bot.mjs");
    const code = await readFile(app, "utf8");
    expect(code).toContain("KEEP = 20;");
    await writeFile(app, code.replace("KEEP = 20;", "KEEP = 1;"));
    // the README's blocks without a language are the output
    const [report, chat] = (await readFile("examples/chat-that-remembers/README.md", "utf8")).split("```").filter((part, i) => i % 2 && part.startsWith("\n")).map((part) => part.trim());
    const after = await cli("test");
    expect(after.code).toBe(1);
    expect(after.stdout).toContain(report);
    expect((await cli("show")).stdout).toContain(chat);
  });
});

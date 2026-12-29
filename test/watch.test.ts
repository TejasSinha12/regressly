import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { filesIn, nextChange } from "../src/watch.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "regressly-watch-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("waiting for a saved file", () => {
  it("sees a change, a new file, a deleted one and one that was not there yet", async () => {
    const [a, b, c] = ["a", "b", "c"].map((name) => join(dir, name));
    await writeFile(a, "1");
    const list = async () => [a, b];
    const wait = () => nextChange(list, Date.now() + 1000, 20);
    let next = wait();
    await new Promise((r) => setTimeout(r, 60));
    await writeFile(a, "22");
    expect(await next).toEqual([a]);
    next = wait();
    await new Promise((r) => setTimeout(r, 60));
    await writeFile(b, "1");
    expect(await next).toEqual([b]);
    // both, when they are saved together
    next = nextChange(async () => [a, b, c], Date.now() + 1000, 60);
    await new Promise((r) => setTimeout(r, 90));
    await rm(a);
    await writeFile(c, "1");
    expect(await next).toEqual([a, c]);
  });

  it("counts a file saved while the last run was going", async () => {
    const file = join(dir, "during");
    await writeFile(file, "1");
    const saved = new Date(Date.now() - 5000);
    await utimes(file, saved, saved);
    expect(await nextChange(async () => [file], saved.getTime() - 1000, 20)).toEqual([file]);
  });
});

describe("the app's own files", () => {
  it("are those of its folders, without hidden ones and what tools make", async () => {
    const app = join(dir, "code");
    for (const file of ["a.py", "lib/b.py", ".env", ".git/x", "lib/__pycache__/b.pyc", "node_modules/m/i.js"]) {
      await mkdir(dirname(join(app, file)), { recursive: true });
      await writeFile(join(app, file), "1");
    }
    expect((await filesIn([app, join(app, "a.py"), join(dir, "not-yet.py")]))!.sort()).toEqual([join(app, "a.py"), join(app, "lib/b.py"), join(dir, "not-yet.py")].sort());
  });

  it("don't start a run when the app wrote one while it answered", async () => {
    const [log, code] = ["app.log", "code.py"].map((name) => join(dir, name));
    await writeFile(log, "1");
    await writeFile(code, "1");
    const next = nextChange(async () => [log, code], 0, 20, () => true);
    await new Promise((r) => setTimeout(r, 60));
    await writeFile(code, "22");
    expect(await next).toEqual([code]);
  });
});

describe("regressly test --watch (built)", () => {
  /** Start the CLI in `dir`; `until` waits for the nth time it printed `text`. */
  const start = (args: string[], env: Record<string, string> = {}) => {
    const child = spawn("node", [resolve("dist/cli.js"), "test", ...args], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, NO_COLOR: "1", ...env } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const until = async (text: string, times = 1) => {
      for (const end = Date.now() + 8000; out.split(text).length <= times; ) {
        if (Date.now() > end) throw new Error(`no "${text}" (${times}) in:\n${out}`);
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    return { until, output: () => out, ended: new Promise<number | null>((r) => child.on("exit", r)), stop: () => child.kill() };
  };

  it("runs again when the app's prompt or a test file is saved, and waits out a mistake", async () => {
    await mkdir(join(dir, "regressly"));
    await mkdir(join(dir, "app"));
    const prompt = (word: string) => writeFile(join(dir, "app/prompts.py"), `PROMPT = "You are a clerk. Answer the ${word} question: {q}"\n`);
    await prompt("refund");
    const test = join(dir, "regressly/a.yaml");
    const suite = "model: echo\nprompt: { file: ../app/prompts.py, name: PROMPT }\ncases: [{ name: one, vars: { q: Hi }, expect: [{ contains: refund }] }]\n";
    await writeFile(test, suite);
    const run = start(["--watch"]);
    await run.until("Watching 2 files.");
    expect(run.output()).toContain("Cases 1/1 passed");
    await prompt("other");
    await run.until("app/prompts.py changed.");
    await run.until("Watching 2 files.", 2);
    expect(run.output()).toContain("Cases 0/1 passed");
    await writeFile(test, "cases: [");
    await run.until("a.yaml is not valid YAML");
    await run.until("Watching 1 file.");
    await writeFile(test, suite.replace("contains: refund", "contains: other"));
    await run.until("Cases 1/1 passed", 2);
    run.stop();
  }, 30_000);

  it("runs the app again when its code is saved, though the app writes a log beside it", async () => {
    await rm(join(dir, "regressly"), { recursive: true });
    await mkdir(join(dir, "regressly"));
    await mkdir(join(dir, "bot"));
    const bot = (says: string) => writeFile(join(dir, "bot/answer.mjs"), `import { appendFileSync } from "node:fs";\nappendFileSync("bot/log.txt", "asked\\n");\nconsole.log("${says}");\n`);
    await bot("no idea");
    await writeFile(join(dir, "regressly/a.yaml"), "model: exec:node bot/answer.mjs\napp-files: ../bot\nprompt: Refunds?\ncases: [{ name: one, expect: [{ contains: 30 days }] }]\n");
    const run = start(["--watch"]);
    await run.until("Watching 3 files.");
    await new Promise((r) => setTimeout(r, 900));
    expect(run.output()).not.toContain("changed.");
    await bot("30 days");
    await run.until("bot/answer.mjs changed.");
    await run.until("Cases 1/1 passed");
    run.stop();
  }, 30_000);

  it("counts --budget over all its runs, and asks only for what changed", async () => {
    let asked = 0;
    const server = createServer((_, res) => {
      asked++;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: "refund" }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 0 } }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    await writeFile(join(dir, ".regressly.yaml"), 'prices: { "openai:m": { input: 1, output: 1 } }\n');
    await rm(join(dir, "regressly"), { recursive: true });
    await mkdir(join(dir, "regressly"));
    const test = join(dir, "regressly/a.yaml");
    const suite = (last: string) => `model: openai:m\nprompt: "Say {{q}}"\nexpect: [{ contains: refund }]\ncases:\n${["a", "b", last].map((q) => `  - { name: ${q}, vars: { q: ${q} } }\n`).join("")}`;
    await writeFile(test, suite("c"));
    // every call costs $0.001
    const run = start(["--watch", "--budget", "0.0035", "--concurrency", "1"], { OPENAI_API_KEY: "test", OPENAI_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` });
    await run.until("Watching 1 file.");
    expect(asked).toBe(3);
    await writeFile(test, suite("d"));
    await run.until("Watching 1 file.", 2);
    // a and b were saved; d took the session over its limit
    expect(asked).toBe(4);
    await writeFile(test, suite("e"));
    await run.until("Watching 1 file.", 3);
    expect(asked).toBe(4);
    run.stop();
    server.close();
    await rm(join(dir, ".regressly.yaml"));
  }, 30_000);

  it("refuses what makes no sense with it, and CI, where it would never end", async () => {
    for (const other of ["--list", "--json", "--failed", "--out=x.json"]) {
      const run = start(["--watch", other]);
      expect(await run.ended).toBe(2);
      expect(run.output()).toContain(`--watch doesn't work with ${other.split("=")[0]}`);
    }
    const run = start(["--watch"], { CI: "true" });
    expect(await run.ended).toBe(2);
    expect(run.output()).toContain("can't be used in CI");
  });
});

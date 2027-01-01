import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { Budget } from "../src/budget.js";
import { memoryCache } from "../src/cache.js";
import { execProvider } from "../src/exec.js";
import { formatPlan } from "../src/plan.js";
import { providerFor } from "../src/providers.js";
import { run } from "../src/run.js";
import { parseSuite } from "../src/suite.js";

const exec = promisify(execFile);
const request = { prompt: "Where is order 123?", temperature: 0, maxTokens: 100 };

/** A small app in a file, and the command that runs it. */
async function app(code: string): Promise<string> {
  const file = join(await mkdtemp(join(tmpdir(), "regressly-app-")), "app.mjs");
  await writeFile(file, `import { readFileSync, writeFileSync } from "node:fs";\n${code}`);
  return `node "${file}"`;
}
const suite = (expected: string, n = 1) => parseSuite(`prompt: "{{q}}"\ntools: [{ name: get_order }]\nexpect: ${expected}\ncases: [${Array.from({ length: n }, (_, i) => `{ name: c${i}, vars: { q: "${i}" } }`)}]`, "bot.yaml");

describe("exec: models", () => {
  it("gives the prompt as standard input and takes what is printed as the answer", async () => {
    const out = await providerFor(`exec:${await app('console.log("You asked: " + readFileSync(0, "utf8") + "\\nIt ships today.")')}`).complete(request);
    expect(out.text).toBe("You asked: Where is order 123?\nIt ships today.");
    expect(out.ms).toBeGreaterThan(0);
    expect(out).not.toHaveProperty("toolCalls");
  });

  it("gives the whole request as a file, and reads tool calls, tokens and cost from another", async () => {
    const command = await app(`
      const { system, history } = JSON.parse(readFileSync(process.env.REGRESSLY_REQUEST, "utf8"));
      writeFileSync(process.env.REGRESSLY_RESULT, JSON.stringify({ toolCalls: [{ name: "get_order", input: { id: "123" } }], inputTokens: 9, outputTokens: 2, cost: 0.002 }));
      console.log(system + " / " + history[0].content);`);
    const out = await execProvider(command).complete({ ...request, system: "Be brief.", history: [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }] });
    expect(out).toMatchObject({ text: "Be brief. / Hi", toolCalls: [{ name: "get_order", input: { id: "123" } }], inputTokens: 9, outputTokens: 2, cost: 0.002 });
  });

  it("says why the app gave no answer, and leaves no files behind", async () => {
    await expect(execProvider(await app('throw new Error("no database")')).complete(request)).rejects.toThrow(/ended with exit code 1: .*no database/);
    await expect(execProvider("regressly-no-such-program").complete(request)).rejects.toThrow(/ended with exit code \d+/);
    await expect(execProvider(await app("setInterval(() => {}, 1000)"), 300).complete(request)).rejects.toThrow(/gave no answer in 0\.3 seconds/);
    for (const [result, why] of [["oops", /not JSON/], ['{"toolCalls":["a"]}', /not a list of \{ name, input \}/], ['{"cost":"free"}', /"cost" that is not a number/], ['{"tools":[]}', /"tools", which regressly doesn't know/]] as const) {
      await expect(execProvider(await app(`writeFileSync(process.env.REGRESSLY_RESULT, ${JSON.stringify(result)})`)).complete(request)).rejects.toThrow(why);
    }
    const failed = await execProvider(await app("console.error(process.env.REGRESSLY_REQUEST); process.exit(1)")).complete(request).catch((e: Error) => e.message);
    const file = /: (\S+request\.json)$/.exec(failed as string)![1];
    expect(existsSync(file)).toBe(false);
  });

  it("is run again every time, since the app can change behind the same command", async () => {
    const cache = memoryCache();
    const command = await app('console.log("ok")');
    const result = await run([suite("[{ equals: ok }]")], { model: `exec:${command}`, cache });
    expect(result.passed).toBe(1);
    expect(cache.size()).toBe(0);
  });

  it("can't judge itself, and explains an unknown cost", async () => {
    const model = `exec:${await app('console.log("ok")')}`;
    const result = await run([suite("[{ judge: is polite }, { max-cost: 0.01 }]")], { model });
    expect(result.suites[0].cases[0].checks.map((c) => c.reason)).toEqual([expect.stringMatching(/can't judge its own answers/), expect.stringMatching(/REGRESSLY_RESULT/)]);
    const budgeted = await run([suite("[{ equals: ok }]", 3)], { model, budget: new Budget(1), concurrency: 1 });
    expect(budgeted.suites[0].cases.map((c) => c.error?.slice(0, 34))).toEqual([undefined, "not run, to stay in the budget: th", "not run, to stay in the budget: th"]);
  });

  it("is planned as runs, not as calls with a price", () => {
    expect(formatPlan({ model: "exec:x", answers: 3, saved: 0, tokens: 9, judged: 0 })).toBe("exec:x: runs 3 times. What the app pays for its own model calls is not known here.");
  });

  it("is compared with a saved run, not with a branch (built)", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-exec-repo-"));
    const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    const cli = (...args: string[]) => exec("node", [resolve("dist/cli.js"), ...args], { cwd: repo }).then((r) => ({ code: 0, ...r }), (e) => e as { code: number; stdout: string; stderr: string });
    await mkdir(join(repo, "regressly"));
    await writeFile(join(repo, "app.mjs"), 'console.log("Refunds within 30 days.")');
    await writeFile(join(repo, "regressly/bot.yaml"), "model: exec:node app.mjs\nprompt: Refunds?\ncases: [{ name: refund, expect: [{ contains: 30 days }] }]\n");
    await git("init", "-q", "-b", "main");
    await git("add", "-A");
    await git("commit", "-qm", "first");
    expect((await cli("test", "--out", ".regressly/baseline.json")).code).toBe(0);
    await writeFile(join(repo, "app.mjs"), 'console.log("No refunds.")');

    const branch = await cli("test", "--compare", "main");
    expect(branch.code).toBe(2);
    expect(branch.stderr).toMatch(/can't run the app as it was there\. Save a run/);
    const saved = await cli("test", "--compare", ".regressly/baseline.json");
    expect(saved.code).toBe(1);
    expect(saved.stdout).toContain("before: Refunds within 30 days.\n      now:    No refunds.");
    expect((await cli("init", "--ci")).stderr).toMatch(/can't write a workflow for tests that run your app/);
    expect(await readFile(join(repo, ".regressly/.gitignore"), "utf8")).toContain("last.json");
  });
});

describe("the run check", () => {
  const answers = async (expected: string, prompt = "hi", vars = "{}") => (await run([parseSuite(`model: echo\nprompt: ${JSON.stringify(prompt)}\ncases: [{ name: a, vars: ${vars}, expect: [${expected}] }]`, "bot.yaml")])).suites[0].cases[0];
  const check = async (code: string) => `{ run: ${JSON.stringify(await app(code))} }`;

  it("passes on exit code 0, and gives what the script printed as the reason otherwise", async () => {
    const short = await check('const a = readFileSync(0, "utf8"); if (a.length > 5) { console.log(`too long: ${a}`); process.exit(1); }');
    expect((await answers(short)).pass).toBe(true);
    const long = await answers(short, "a long answer");
    expect(long).toMatchObject({ pass: false, checks: [{ reason: "too long: a long answer" }] });
    expect(long.error).toBeUndefined();
    expect((await answers(await check('throw new Error("boom")'))).checks[0].reason).toMatch(/boom/);
    expect((await answers(await check("process.exit(3)"))).checks[0].reason).toMatch(/ended with exit code 3$/);
  });

  it("gives the script the case, also a var the shell would run", async () => {
    const same = await check('const c = JSON.parse(readFileSync(process.env.REGRESSLY_CASE, "utf8")); process.exit(c.vars.q === "$(exit 1)" && c.name === "a" && c.prompt === "Q $(exit 1)" && c.toolCalls.length === 0 ? 0 : 1);');
    expect((await answers(same, "Q {{q}}", '{ q: "$(exit 1)" }')).pass).toBe(true);
    await expect(answers('{ run: "echo {{q}}" }', "Q {{q}}", "{ q: x }")).rejects.toThrow(/"run" can't hold \{\{q\}\}, since the shell would run/);
    expect(() => parseSuite('prompt: "{{q}}"\nexpect: [{ run: "echo {{q}}" }]\ncases: [{ vars: { q: x } }]', "bot.yaml")).toThrow(/can't hold/);
    expect(() => parseSuite("prompt: a\ncases: [{ expect: [{ run: 5 }] }]", "bot.yaml")).toThrow(/"run" needs a command/);
  });

  it("is no verdict when the script isn't there", async () => {
    const c = await answers("{ run: regressly-no-such-program }");
    expect(c.pass).toBe(false);
    // Windows has its own exit code for this
    if (process.platform !== "win32") expect(c.error).toMatch(/a check could not be run: regressly-no-such-program ended with exit code 127/);
  });
});

describe.skipIf(process.platform === "win32")("an app that hangs", () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const gone = async (pid: number) => {
    for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    return !alive(pid);
  };

  it("is stopped with what it started, not only its shell", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-hang-"));
    const file = join(dir, "pid");
    // two commands, so the shell stays there and the app is its child
    const command = `${await app(`writeFileSync(${JSON.stringify(file)}, String(process.pid)); setInterval(() => {}, 1000);`)} | cat`;
    await expect(execProvider(command, 1500).complete(request)).rejects.toThrow(/gave no answer in 1\.5 seconds/);
    expect(await gone(Number(await readFile(file, "utf8")))).toBe(true);
    // nothing is left listening for Ctrl+C
    expect(process.listenerCount("SIGHUP")).toBe(0);
  });

  it("is stopped when regressly is", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-hang-"));
    const file = join(dir, "pid");
    const command = `${await app(`writeFileSync(${JSON.stringify(file)}, String(process.pid)); setInterval(() => {}, 1000);`)} | cat`;
    await writeFile(join(dir, "a.yaml"), `model: ${JSON.stringify(`exec:${command}`)}\nprompt: hi\nexpect: [{ contains: x }]\ncases: [{ name: a }]\n`);
    const child = spawn(process.execPath, [resolve("dist/cli.js"), "test", "a.yaml"], { cwd: dir, stdio: "ignore" });
    const ended = new Promise((done) => child.on("close", (_, signal) => done(signal)));
    let pid = 0;
    for (let i = 0; i < 200 && !pid; i++) {
      await new Promise((r) => setTimeout(r, 50));
      pid = Number(await readFile(file, "utf8").catch(() => ""));
    }
    expect(pid).toBeGreaterThan(0);
    child.kill("SIGINT");
    expect(await ended).toBe("SIGINT");
    expect(await gone(pid)).toBe(true);
  });
});

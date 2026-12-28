import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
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
    const left = async () => (await readdir(tmpdir())).filter((f) => f.startsWith("regressly-exec-")).length;
    const before = await left();
    await expect(execProvider(await app('throw new Error("no database")')).complete(request)).rejects.toThrow(/ended with exit code 1: .*no database/);
    await expect(execProvider("regressly-no-such-program").complete(request)).rejects.toThrow(/ended with exit code \d+/);
    await expect(execProvider(await app("setInterval(() => {}, 1000)"), 300).complete(request)).rejects.toThrow(/gave no answer in 0\.3 seconds/);
    for (const [result, why] of [["oops", /not JSON/], ['{"toolCalls":["a"]}', /not a list of \{ name, input \}/], ['{"cost":"free"}', /"cost" that is not a number/], ['{"tools":[]}', /"tools", which regressly doesn't know/]] as const) {
      await expect(execProvider(await app(`writeFileSync(process.env.REGRESSLY_RESULT, ${JSON.stringify(result)})`)).complete(request)).rejects.toThrow(why);
    }
    expect(await left()).toBeLessThanOrEqual(before);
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

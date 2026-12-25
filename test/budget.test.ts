import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { Budget } from "../src/budget.js";
import { memoryCache } from "../src/cache.js";
import type { Provider } from "../src/providers.js";
import { run } from "../src/run.js";
import { parseSuite } from "../src/suite.js";

const cases = (n: number) => Array.from({ length: n }, (_, i) => `  - { name: c${i}, vars: { q: "${i}" }, expect: [{ contains: ok }] }`).join("\n");
const suite = parseSuite(`model: anthropic:claude-haiku-5-5\nprompt: "{{q}}"\ncases:\n${cases(5)}`, "s.yaml");
let calls = 0;
const paid = (tokens?: number) => (id: string): Provider => ({
  id,
  async complete() {
    calls++;
    // 1M input tokens of claude-haiku-5-5 (over 100K, so the long-prompt price) cost $0.50
    return { text: "ok", ms: 1, inputTokens: tokens, outputTokens: tokens === undefined ? undefined : 0 };
  },
});

describe("--budget", () => {
  it("stops calling once the money is spent, and goes on from the saved answers next time", async () => {
    calls = 0;
    const cache = memoryCache();
    const options = { providerFor: paid(1_000_000), concurrency: 1, cache };
    const budget = new Budget(1);
    const first = await run([suite], { ...options, budget });
    expect(calls).toBe(2);
    expect(budget.spent).toBeCloseTo(1);
    expect(first.suites[0].cases.map((c) => c.pass)).toEqual([true, true, false, false, false]);
    expect(first.suites[0].cases[2].error).toMatch(/not called: the budget of \$1 is used up/);

    // saved answers are free, so the same budget gets two cases further
    const second = await run([suite], { ...options, budget: new Budget(1) });
    expect(calls).toBe(4);
    expect(second.passed).toBe(4);
  });

  it("counts the user's own prices, and refuses a model without one before any call", async () => {
    const own = { "openai:x": { input: 2, output: 2 } };
    const budget = new Budget(3, own);
    await run([suite], { model: "openai:x", prices: own, providerFor: paid(1_000_000), concurrency: 1, budget });
    expect(budget.spent).toBe(4);
    calls = 0;
    await expect(run([suite], { model: "openai:y", providerFor: paid(1), budget: new Budget(1) })).rejects.toThrow(/a budget needs the price of openai:y/);
    expect(calls).toBe(0);
    await expect(run([suite], { model: "echo", budget: new Budget(1) })).resolves.toBeDefined();
  });

  it("stops when a server doesn't report tokens, since the cost can't be counted", async () => {
    calls = 0;
    const result = await run([suite], { providerFor: paid(), concurrency: 1, budget: new Budget(1) });
    expect(calls).toBe(1);
    expect(result.suites[0].cases[1].error).toMatch(/didn't say how many tokens it used/);
  });

  it("works from the command line and .regressly.yaml, against a local stand-in server", async () => {
    let served = 0;
    const server = createServer((_, res) => {
      served++;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 100_000, completion_tokens: 0 } }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const dir = await mkdtemp(join(tmpdir(), "regressly-budget-"));
    await writeFile(join(dir, "s.yaml"), `model: openai:x\nprompt: "{{q}}"\ncases:\n${cases(5)}`);
    await writeFile(join(dir, ".regressly.yaml"), "budget: $0.20\nprices: { openai:x: { input: 1, output: 1 } }\n");
    const env = { PATH: process.env.PATH, NO_COLOR: "1", OPENAI_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
    const cli = (...args: string[]) =>
      promisify(execFile)("node", [resolve("dist/cli.js"), "test", "s.yaml", "--concurrency", "1", ...args], { cwd: dir, env }).then(
        (r) => ({ code: 0, ...r }),
        (e: { code: number; stdout: string; stderr: string }) => e,
      );
    try {
      const stopped = await cli();
      expect(stopped.code).toBe(1);
      expect(served).toBe(2);
      expect(stopped.stderr).toContain("Spent $0.20 of the $0.2 budget.");
      expect(stopped.stdout).toContain("run again with a higher budget (--budget, or budget: in .regressly.yaml) to go on from here");
      const rest = await cli("--budget", "1");
      expect(rest.code).toBe(0);
      expect(served).toBe(5);
      expect(rest.stderr).toContain("Spent $0.30 of the $1 budget.");
      expect((await cli("--budget", "lots")).stderr).toContain("--budget takes US dollars above 0");
    } finally {
      server.close();
    }
  });
});

describe("a budget that comes from .regressly.yaml", () => {
  it("is named as a setting too, not only as a flag", () => {
    const budget = new Budget(0.5);
    expect(() => budget.needsPrice("openai:mystery")).toThrow("a budget needs the price of openai:mystery");
    budget.spent = 0.5;
    expect(() => budget.check()).toThrow("budget: in .regressly.yaml");
  });
});

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, parseConfig } from "../src/config.js";
import { run, withPrice } from "../src/run.js";
import { parseSuite } from "../src/suite.js";

describe("config", () => {
  it("reads the settings", () => {
    expect(parseConfig("model: echo\njudge-model: anthropic:claude-haiku-5-5\nconcurrency: 8\ntests: prompts/tests\n", "c.yaml")).toEqual({
      file: "c.yaml",
      model: "echo",
      judgeModel: "anthropic:claude-haiku-5-5",
      concurrency: 8,
      tests: ["prompts/tests"],
    });
    expect(parseConfig("", "c.yaml")).toEqual({ file: "c.yaml" });
  });

  it("reads a budget in dollars", () => {
    expect(parseConfig("budget: 0.5", "c.yaml").budget).toBe(0.5);
    expect(parseConfig("budget: $2", "c.yaml").budget).toBe(2);
    for (const bad of ["0", "-1", "lots"]) expect(() => parseConfig(`budget: ${bad}`, "c.yaml")).toThrow(/"budget" must be US dollars above 0/);
  });

  it("reads pass-rate as a percent, and refuses a share", () => {
    expect(parseConfig("pass-rate: 80%", "c.yaml").passRate).toBe(80);
    for (const bad of ["0", "0.8", "101", "most"]) expect(() => parseConfig(`pass-rate: ${bad}`, "c.yaml")).toThrow(/"pass-rate" must be a percent above 0, up to 100/);
  });

  it("reads max-slower as a number or a percent", () => {
    expect(parseConfig("max-slower: 50", "c.yaml").maxSlower).toBe(50);
    expect(parseConfig('max-slower: "75%"', "c.yaml").maxSlower).toBe(75);
    expect(() => parseConfig("max-slower: fast", "c.yaml")).toThrow(/"max-slower" must be a percent/);
  });

  it("reads max-cost-increase as a number or a percent", () => {
    expect(parseConfig("max-cost-increase: 20", "c.yaml").maxCostIncrease).toBe(20);
    expect(parseConfig('max-cost-increase: "12.5%"', "c.yaml").maxCostIncrease).toBe(12.5);
    expect(() => parseConfig("max-cost-increase: -5", "c.yaml")).toThrow(/percent of 0 or more/);
    expect(() => parseConfig("max-cost-increase: lots", "c.yaml")).toThrow(/percent of 0 or more/);
  });

  it("explains mistakes", () => {
    expect(() => parseConfig("modle: echo", "c.yaml")).toThrow('c.yaml: unknown setting "modle"');
    expect(() => parseConfig("concurrency: lots", "c.yaml")).toThrow(/from 1 to 64/);
    expect(() => parseConfig("model: [a]", "c.yaml")).toThrow(/provider:model/);
    expect(() => parseConfig("- a", "c.yaml")).toThrow(/map of settings/);
  });

  it("loads .regressly.yaml from a folder, or nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-config-"));
    expect(await loadConfig(dir)).toEqual({});
    await writeFile(join(dir, ".regressly.yml"), "model: echo\n");
    expect((await loadConfig(dir)).model).toBe("echo");
  });

  it("the default model fills in only for files that name none", async () => {
    const without = parseSuite("prompt: hi\ncases: [{ expect: [{ contains: hi }] }]", "a.yaml");
    const result = await run([without], { defaultModel: "echo" });
    expect(result.suites[0].model).toBe("echo");
    expect(result.passed).toBe(1);
    await expect(run([without])).rejects.toThrow(/set "model" in .regressly.yaml/);
  });
});

describe("prices", () => {
  it("parses prices and rejects broken ones", () => {
    expect(parseConfig("prices:\n  openai:my-model: { input: 1, output: 4 }\n", "c.yaml").prices).toEqual({ "openai:my-model": { input: 1, output: 4 } });
    expect(() => parseConfig("prices:\n  openai:my-model: 3\n", "c.yaml")).toThrow(/needs input and output/);
    expect(() => parseConfig("prices: cheap\n", "c.yaml")).toThrow(/must be a map/);
  });

  it("prices answers from the user's table, and local Ollama answers cost nothing", () => {
    const answer = { text: "x", inputTokens: 1_000_000, outputTokens: 500_000, ms: 1 };
    expect(withPrice("openai:my-model", answer, { "openai:my-model": { input: 1, output: 4 } }).cost).toBe(3);
    expect(withPrice("openai:other", answer, { "openai:my-model": { input: 1, output: 4 } }).cost).toBeUndefined();
    expect(withPrice("ollama:llama3", answer).cost).toBe(0);
    // the user's price wins over a built-in one
    expect(withPrice("anthropic:claude-haiku-5-5", { ...answer, cost: 99 }, { "anthropic:claude-haiku-5-5": { input: 0, output: 0 } }).cost).toBe(0);
  });

  it("adds up a priced model's cost in a run", async () => {
    const suite = parseSuite("model: fake:m\nprompt: hi\ncases: [{ expect: [{ contains: hi }] }, { name: two, expect: [{ contains: hi }] }]", "a.yaml");
    const provider = { id: "fake:m", complete: async () => ({ text: "hi", inputTokens: 100_000, outputTokens: 10_000, ms: 1 }) };
    const result = await run([suite], { providerFor: () => provider, prices: { "fake:m": { input: 10, output: 50 } } });
    expect(result.cost).toBeCloseTo(3);
  });
});

describe("prices left empty", () => {
  it("are an error, not a free model", () => {
    expect(() => parseConfig('prices: { "openai:x": { input: , output: 4 } }', "f")).toThrow(/price of "openai:x" needs input and output/);
    expect(() => parseConfig('prices: { "openai:x": { input: true, output: 4 } }', "f")).toThrow(/needs input and output/);
    expect(parseConfig('prices: { "openai:x": { input: 0, output: "$4.50" } }', "f").prices).toEqual({ "openai:x": { input: 0, output: 4.5 } });
  });
});

describe("a price for a model without its provider", () => {
  it("is refused, since no model has that name", () => {
    expect(() => parseConfig("prices: { my-model: { input: 1, output: 4 } }", "f")).toThrow('write the model as provider:model, e.g. "openai:my-model"');
  });
});

describe("a settings file that can't be read", () => {
  it("stops the run instead of running without the settings", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-config-"));
    await mkdir(join(dir, ".regressly.yaml"));
    await expect(loadConfig(dir)).rejects.toThrow(".regressly.yaml could not be read");
  });
});

describe("two settings files", () => {
  it("are refused, since one of them would be ignored", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-config-"));
    await writeFile(join(dir, ".regressly.yml"), "budget: 1");
    expect((await loadConfig(dir)).budget).toBe(1);
    await writeFile(join(dir, ".regressly.yaml"), "model: echo");
    await expect(loadConfig(dir)).rejects.toThrow("There is a .regressly.yaml and a .regressly.yml");
  });
});

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, parseConfig } from "../src/config.js";
import { run } from "../src/run.js";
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

import { readdir } from "node:fs/promises";
import { join } from "node:path";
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
});

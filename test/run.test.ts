import { describe, expect, it } from "vitest";
import type { Provider } from "../src/providers.js";
import { ProviderError } from "../src/providers.js";
import { median, run } from "../src/run.js";
import { parseSuite } from "../src/suite.js";

const suite = parseSuite(
  `
model: echo
prompt: "{{text}}"
expect:
  - max-words: 5
cases:
  - name: short
    vars: { text: refund within 30 days }
    expect: [{ contains: 30 days }]
  - name: long
    vars: { text: this answer is far too long for the limit }
  - name: missing
    vars: { text: no number here }
    expect: [{ contains: 30 days }]
`,
  "support.yaml",
);

describe("run", () => {
  it("scores each case and the suite with the free echo model", async () => {
    const result = await run([suite]);
    const s = result.suites[0];
    expect(s.cases.map((c) => c.pass)).toEqual([true, false, false]);
    expect(s.passed).toBe(1);
    expect(s.total).toBe(3);
    // checks: short 2/2, long 0/1, missing 1/2  -> 3 of 5
    expect(s.quality).toBe(60);
    expect(result.quality).toBe(60);
    expect(s.cost).toBeUndefined();
    expect(s.cases[2].checks.find((c) => !c.pass)?.reason).toBe('answer does not contain "30 days"');
  });

  it("uses --model over the suite's model, adds up cost, and keeps case order under concurrency", async () => {
    const seen: string[] = [];
    const fake = (spec: string): Provider => ({
      id: spec,
      async complete(r) {
        await new Promise((res) => setTimeout(res, r.prompt.length));
        return { text: r.prompt, ms: r.prompt.length, cost: 0.01 };
      },
    });
    const result = await run([suite], { model: "anthropic:claude-haiku-5-5", concurrency: 3, providerFor: fake, onCase: (_, c) => seen.push(c.name) });
    expect(result.suites[0].model).toBe("anthropic:claude-haiku-5-5");
    expect(result.suites[0].cases.map((c) => c.name)).toEqual(["short", "long", "missing"]);
    expect(seen).toHaveLength(3);
    expect(result.cost).toBeCloseTo(0.03);
  });

  it("marks refusals, cut-off answers and failed calls as failures with a reason", async () => {
    let n = 0;
    const fake = (): Provider => ({
      id: "x",
      async complete() {
        n++;
        if (n === 1) return { text: "", ms: 1, refused: true };
        if (n === 2) return { text: "30 days", ms: 1, truncated: true };
        throw new ProviderError("Claude rejected the API key.");
      },
    });
    const s = (await run([suite], { providerFor: fake, concurrency: 1 })).suites[0];
    expect(s.cases[0].checks[0].reason).toBe("the model refused to answer");
    expect(s.cases[1].checks[0].reason).toBe("the answer was cut off at max-tokens");
    expect(s.cases[2].error).toBe("Claude rejected the API key.");
    expect(s.cases.every((c) => !c.pass)).toBe(true);
  });

  it("needs a model from the suite or --model", async () => {
    const noModel = parseSuite("prompt: hi\ncases:\n  - expect: [{ equals: hi }]", "a.yaml");
    await expect(run([noModel])).rejects.toThrow(/has no "model"/);
    expect((await run([noModel], { model: "echo" })).passed).toBe(1);
  });

  it("median", () => {
    expect(median([])).toBe(0);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(3);
  });
});

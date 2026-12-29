import { describe, expect, it } from "vitest";
import type { Provider } from "../src/providers.js";
import { ProviderError } from "../src/providers.js";
import { median, mergeRuns, qualityOf, run, withPrice } from "../src/run.js";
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

  it("sends each case's chat history with its vars filled in", async () => {
    const chat = parseSuite(
      `model: fake
prompt: "{{reply}}"
history:
  - user: I ordered a {{item}}.
  - assistant: Order number?
cases:
  - { name: shared, vars: { reply: "123", item: lamp }, expect: [{ contains: x }] }
  - { name: none, vars: { reply: hi }, history: [], expect: [{ contains: x }] }`,
      "chat.yaml",
    );
    const sent: unknown[] = [];
    const fake = (spec: string): Provider => ({
      id: spec,
      async complete(r) {
        sent.push(r.history);
        return { text: "x", ms: 1 };
      },
    });
    await run([chat], { providerFor: fake, concurrency: 1 });
    expect(sent).toEqual([
      [
        { role: "user", content: "I ordered a lamp." },
        { role: "assistant", content: "Order number?" },
      ],
      undefined,
    ]);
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

  it("--repeat runs each case n times and flags cases that pass only sometimes", async () => {
    const counts = new Map<string, number>();
    const fake = (spec: string): Provider => ({
      id: spec,
      async complete(r) {
        const n = (counts.get(r.prompt) ?? 0) + 1;
        counts.set(r.prompt, n);
        // "short" drops the 30 days on its second run only
        const text = r.prompt === "refund within 30 days" && n === 2 ? "refund soon" : r.prompt;
        return { text, ms: n * 10, cost: 0.01 };
      },
    });
    const result = await run([suite], { providerFor: fake, repeat: 3, concurrency: 1 });
    const [short, long, missing] = result.suites[0].cases;
    expect(counts.get("refund within 30 days")).toBe(3);
    expect(short).toMatchObject({ pass: false, runs: 3, passes: 2, flaky: true, output: "refund soon", ms: 20 });
    expect(long).toMatchObject({ pass: false, runs: 3, passes: 0 });
    expect(long.flaky).toBeUndefined();
    expect(missing.passes).toBe(0);
    expect(result.total).toBe(3);
    // every run is paid for
    expect(result.cost).toBeCloseTo(0.09);
    // short: 5 of 6 checks over its runs, long 0 of 3, missing 3 of 6 -> 8 of 15
    expect(result.quality).toBe(53);
  });

  it("--repeat doesn't call a case flaky because one call failed, and shows a real failing answer before a failed call", () => {
    const ok = { name: "a", pass: true, checks: [], output: "good", ms: 10 };
    const down = { name: "a", pass: false, checks: [], output: "", ms: 0, error: "rate limit" };
    const wrong = { name: "a", pass: false, checks: [], output: "bad", ms: 10 };
    expect(mergeRuns([ok, down, ok])).toMatchObject({ pass: false, passes: 2, error: "rate limit", flaky: undefined });
    const mixed = mergeRuns([ok, down, wrong]);
    expect(mixed).toMatchObject({ pass: false, output: "bad", flaky: true });
    expect(mixed.error).toBeUndefined();
  });

  it("a pass rate lets a case slip now and then, without a quality drop, and has no verdict when a failed call could decide", async () => {
    let n = 0;
    const fake = (spec: string): Provider => ({ id: spec, complete: async (r) => ({ text: r.prompt === "a" && ++n === 2 ? "bad" : r.prompt, ms: 1 }) });
    const two = parseSuite("model: x\nprompt: '{{q}}'\ncases: [{ name: a, vars: { q: a }, expect: [{ equals: a }] }, { name: b, vars: { q: b }, expect: [{ equals: b }] }]", "a.yaml");
    const result = await run([two], { providerFor: fake, repeat: 5, passRate: 80, concurrency: 1 });
    expect(result.suites[0].cases[0]).toMatchObject({ pass: true, passes: 4, runs: 5, flaky: true, output: "a" });
    expect([result.quality, result.passed]).toEqual([100, 2]);

    const of = (output: string, pass: boolean, error?: string) => ({ name: "a", pass, checks: [], output, ms: 1, ...(error ? { error } : {}) });
    const [ok, bad, down] = [of("good", true), of("bad", false), of("", false, "rate limit")];
    expect(mergeRuns([bad, ok, ok, ok, down], 60)).toMatchObject({ pass: true, output: "good" });
    expect(mergeRuns([ok, bad, down], 60)).toMatchObject({ pass: false, error: "rate limit" });
    expect(mergeRuns([ok, bad, bad, down], 80)).toMatchObject({ pass: false, output: "bad" });
    expect(mergeRuns([ok, bad, bad, down], 80).error).toBeUndefined();
  });

  it("prices a saved Claude answer that was saved without a price", () => {
    const saved = { text: "hi", ms: 1, inputTokens: 1_000_000, outputTokens: 0 };
    expect(withPrice("anthropic:claude-opus-5-6", saved).cost).toBeCloseTo(4);
    expect(withPrice("anthropic:claude-opus-5-6", saved, { "anthropic:claude-opus-5-6": { input: 1, output: 1 } }).cost).toBeCloseTo(1);
    expect(withPrice("anthropic:claude-next", { ...saved, cost: 0.5 }).cost).toBe(0.5);
  });

  it("median", () => {
    expect(median([])).toBe(0);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(3);
  });

  it("max-ms fails a slow answer, and says when the time came from a saved answer", async () => {
    const timed = parseSuite(
      `model: fake
prompt: "{{text}}"
expect: [{ max-ms: 1000 }]
cases:
  - { name: fast, vars: { text: "300" } }
  - { name: slow, vars: { text: "2500" } }`,
      "speed.yaml",
    );
    const fake = (spec: string): Provider => ({
      id: spec,
      async complete(r) {
        return { text: "ok", ms: Number(r.prompt) };
      },
    });
    const { memoryCache } = await import("../src/cache.js");
    const cache = memoryCache();
    const first = await run([timed], { providerFor: fake, cache });
    expect(first.suites[0].cases.map((c) => c.pass)).toEqual([true, false]);
    expect(first.suites[0].cases[1].checks[0]).toEqual({ check: "max-ms 1000", pass: false, reason: "answer took 2500 ms (max 1000)" });
    const again = await run([timed], { providerFor: fake, cache });
    expect(again.suites[0].cases[1].checks[0].reason).toBe("answer took 2500 ms (max 1000, time of the saved answer; --no-cache to time it again)");
  });

  it("max-cost fails an answer that cost too much, and an answer with no known price", async () => {
    const priced = parseSuite(
      `model: fake
prompt: "{{text}}"
expect: [{ max-cost: 0.002 }]
cases:
  - { name: cheap, vars: { text: "100" } }
  - { name: costly, vars: { text: "900" } }`,
      "cost.yaml",
    );
    // 1 token in at $1 per million, the prompt's number of tokens out at $4 per million
    const fake = (spec: string): Provider => ({
      id: spec,
      async complete(r) {
        return { text: "ok", ms: 1, inputTokens: 1, outputTokens: Number(r.prompt) };
      },
    });
    const prices = { fake: { input: 1, output: 4 } };
    const result = await run([priced], { providerFor: fake, prices });
    expect(result.suites[0].cases.map((c) => c.pass)).toEqual([true, false]);
    expect(result.suites[0].cases[1].checks[0]).toEqual({ check: "max-cost $0.002", pass: false, reason: "answer cost $0.0036 (max $0.002)" });
    const unpriced = await run([priced], { providerFor: fake });
    expect(unpriced.suites[0].cases[0].checks[0].reason).toBe('cost unknown for fake: add its price under "prices:" in .regressly.yaml');
    const echo = await run([priced], { model: "echo" });
    expect(echo.suites[0].cases.every((c) => c.pass)).toBe(true);
  });
});

describe("tool calls", () => {
  it("records the calls and grades tool checks with them", async () => {
    const tooled = parseSuite(
      `
model: fake
prompt: "{{q}}"
tools:
  - name: get_order
    input_schema: { type: object, properties: { order_id: { type: string } } }
cases:
  - name: lookup
    vars: { q: Where is order 123? }
    expect: [{ tool-call: { name: get_order, args: { order_id: "123" } } }]
  - name: chat
    vars: { q: Hello }
    expect: [{ no-tool-call: true }]
`,
      "orders.yaml",
    );
    const seen: unknown[] = [];
    const fake: Provider = {
      id: "fake",
      async complete(request) {
        seen.push(request.tools);
        return request.prompt.includes("123") ? { text: "", ms: 1, toolCalls: [{ name: "get_order", input: { order_id: "123" } }] } : { text: "Hi!", ms: 1 };
      },
    };
    const result = await run([tooled], { providerFor: () => fake });
    const [lookup, chat] = result.suites[0].cases;
    expect(lookup.pass).toBe(true);
    expect(lookup.toolCalls).toEqual([{ name: "get_order", input: { order_id: "123" } }]);
    expect(chat.pass).toBe(true);
    expect(chat).not.toHaveProperty("toolCalls");
    expect(seen[0]).toEqual(tooled.tools);
  });
});

/** A model that always gives this answer. */
const says = (answer: Partial<Awaited<ReturnType<Provider["complete"]>>>) => (id: string): Provider => ({ id, complete: async () => ({ text: "", ms: 1, ...answer }) });

describe("an empty answer", () => {
  const checks = (expect: string, tools = "") => parseSuite(`model: openai:x\nprompt: Hi\n${tools}cases:\n  - expect: [${expect}]\n`, "a.yaml");
  const first = async (s: ReturnType<typeof checks>, answer = {}) => (await run([s], { providerFor: says(answer) })).suites[0].cases[0];

  it("fails, though max-words and not-contains have nothing to complain about", async () => {
    const c = await first(checks("{ max-words: 60 }, { not-contains: sorry }"), { text: " \n" });
    expect(c.pass).toBe(false);
    expect(c.checks[0]).toEqual({ check: "answered", pass: false, reason: "the answer is empty" });
  });

  it("is fine when a check asks for it, or when the model called a tool instead", async () => {
    expect((await first(checks('{ equals: "" }'))).pass).toBe(true);
    const tools = "tools: [{ name: look }]\n";
    expect((await first(checks("{ tool-call: look }", tools), { toolCalls: [{ name: "look", input: {} }] })).pass).toBe(true);
    expect((await first(checks("{ no-tool-call: true }", tools))).pass).toBe(false);
  });
});

describe("quality", () => {
  const checks = (pass: number, fail: number) => [...Array(pass).fill({ check: "c", pass: true }), ...Array(fail).fill({ check: "c", pass: false })];
  it("is 100 only when nothing failed, and 0 only when nothing passed", () => {
    expect([qualityOf(checks(299, 1)), qualityOf(checks(300, 0)), qualityOf(checks(1, 299)), qualityOf(checks(0, 3)), qualityOf(checks(2, 1)), qualityOf([])]).toEqual([99, 100, 1, 0, 67, 0]);
  });
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fileCache, memoryCache } from "../src/cache.js";
import { planRun } from "../src/plan.js";
import { ProviderError, type Completion, type Provider, type Request } from "../src/providers.js";
import { run } from "../src/run.js";
import { parseSuite } from "../src/suite.js";

const suite = parseSuite(
  `model: fake:a
prompt: "{{first}}"
expect:
  - max-words: 6
  - not-contains: "{{banned}}"
cases:
  - name: order
    vars: { first: Two loaves, count: 3, banned: sorry }
    expect: [{ contains: $12 }]
    then:
      - { user: "Make it {{count}}.", expect: [{ contains: $18 }] }
      - user: 007
`,
  "chat.yaml",
);

/** A model that gives these answers in turn, and remembers what it was sent. */
function says(...answers: (string | Partial<Completion> | Error)[]) {
  const sent: Request[] = [];
  const providerFor = (id: string): Provider => ({
    id,
    async complete(request) {
      const answer = answers[sent.length];
      sent.push(request);
      if (answer instanceof Error) throw answer;
      return { text: "", ms: 10, cost: 1, inputTokens: 5, outputTokens: 2, ...(typeof answer === "string" ? { text: answer } : answer) };
    },
  });
  return { providerFor, sent };
}
const only = async (model: ReturnType<typeof says>, options = {}) => (await run([suite], { providerFor: model.providerFor, ...options })).suites[0].cases[0];

describe("then", () => {
  it("sends each message after the model's own answers, and checks every answer", async () => {
    const model = says("That is $12", "Now $18", "sorry, one two three four five six");
    const c = await only(model);
    expect(model.sent.map((r) => r.prompt)).toEqual(["Two loaves", "Make it 3.", "007"]);
    expect(model.sent[2].history).toEqual([
      { role: "user", content: "Two loaves" },
      { role: "assistant", content: "That is $12" },
      { role: "user", content: "Make it 3." },
      { role: "assistant", content: "Now $18" },
    ]);
    expect(c.checks.filter((r) => !r.pass).map((r) => r.check)).toEqual(["answer 3: max-words 6", 'answer 3: not-contains "sorry"']);
    expect(c.checks[6].reason).toBe("answer 3 has 7 words (max 6)");
    expect(c).toMatchObject({ pass: false, ms: 30, cost: 3, inputTokens: 15, output: "That is $12\n\n[user] Make it 3.\n\nNow $18\n\n[user] 007\n\nsorry, one two three four five six" });
  });

  it("stops when the model calls a tool or refuses, and counts the rest as failed", async () => {
    const model = says({ text: "$12", toolCalls: [{ name: "get_order", input: {} }] });
    const c = await only(model);
    expect(model.sent).toHaveLength(1);
    expect(c.error).toBeUndefined();
    expect(c.checks.filter((r) => !r.pass)).toHaveLength(5);
    expect(c.checks.at(-1)!.reason).toMatch(/not asked: the model called get_order/);
    expect((await only(says({ refused: true }))).refused).toBe(true);
  });

  it("has no verdict when a later call fails, unless an answer before it was wrong", async () => {
    expect(await only(says("$12", new ProviderError("rate limit")))).toMatchObject({ pass: false, error: "rate limit" });
    const wrong = await only(says("$13", new ProviderError("rate limit")));
    expect(wrong.error).toBeUndefined();
    expect(wrong.checks.some((r) => r.reason === "answer 2: rate limit")).toBe(true);
  });

  it("saves every answer", async () => {
    const cache = memoryCache();
    await only(says("$12", "$18", "ok"), { cache });
    const again = says();
    expect(await only(again, { cache })).toMatchObject({ pass: true, cached: true });
    expect(again.sent).toHaveLength(0);
  });

  it("goes on after tool results written in the test, and in the chat before it", async () => {
    const chat = parseSuite(
      `model: fake:a
prompt: "And {{id}}?"
tools: [{ name: get }]
history:
  - { user: Where is 1?, tool-results: [{ call: get, args: { id: 1 }, result: "{{id}} not asked" }] }
  - assistant: On its way.
cases:
  - name: x
    vars: { id: 2 }
    tool-results: [{ call: get, args: { id: 2 }, result: lost }]
    expect: [{ contains: lost }]
    then: [{ user: Why?, expect: [{ no-new: [numbers] }] }]`,
      "a.yaml",
    );
    const model = says("It is lost", "2 is lost, 1 is not");
    expect((await run([chat], { providerFor: model.providerFor })).passed).toBe(1);
    expect(model.sent[1].history).toEqual([
      { role: "user", content: "Where is 1?", toolResults: [{ name: "get", input: { id: 1 }, result: "2 not asked" }] },
      { role: "assistant", content: "On its way." },
      { role: "user", content: "And 2?", toolResults: [{ name: "get", input: { id: 2 }, result: "lost" }] },
      { role: "assistant", content: "It is lost" },
    ]);
    expect(model.sent[1]).not.toHaveProperty("toolResults");
    expect(chat.history[0]).toEqual({ role: "user", content: "Where is 1?" });
  });

  it("refuses what can't work", () => {
    const one = (more: string) => () => parseSuite(`prompt: Hi\ntools: [{ name: a }]\ncases: [{ name: x, ${more} }]`, "a.yaml");
    expect(one("then: [{ user: a }]")).toThrow(/nothing to check/);
    expect(one("then: [{ assistant: a }]")).toThrow(/the model gives the answers/);
    expect(one("then: [{ user: a, expects: [] }]")).toThrow(/then 1: unknown setting "expects"/);
    expect(one('then: [{ user: "{{who}}", expect: [{ contains: a }] }]')).toThrow(/no var called "who"/);
    expect(one("then: [{ user: a, expect: [{ tool-call: b }] }]")).toThrow(/names "b"/);
    expect(one("history: [{ user: a, tool-results: [{ call: b, result: 1 }] }, { assistant: a }]")).toThrow(/history message 1: "tool-results" names "b"/);
    expect(one("history: [{ user: a }, { assistant: a, tool-results: [{ call: a, result: 1 }] }]")).toThrow(/goes with the user's message before/);
  });

  it("is planned as a call for each answer, and follows the saved ones", async () => {
    const cache = mkdtempSync(join(tmpdir(), "regressly-then-"));
    const plan = async () => (await planRun([suite], () => ["fake:a"], { cacheDir: cache }))[0];
    expect(await plan()).toMatchObject({ answers: 3, saved: 0 });
    await only(says("$12", new ProviderError("rate limit")), { cache: fileCache(cache) });
    expect(await plan()).toMatchObject({ answers: 3, saved: 1 });
    await only(says("$18", "ok"), { cache: fileCache(cache) });
    expect(await plan()).toMatchObject({ answers: 3, saved: 3 });
  });
});

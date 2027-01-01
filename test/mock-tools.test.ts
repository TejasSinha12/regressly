import type Anthropic from "@anthropic-ai/sdk";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fileCache, memoryCache } from "../src/cache.js";
import { judgeRequest } from "../src/judge.js";
import { formatPlan, planRun } from "../src/plan.js";
import { anthropicProvider, openaiCompatibleProvider, type Completion, type Provider, type Request } from "../src/providers.js";
import { formatAnswers } from "../src/report.js";
import { run } from "../src/run.js";
import { parseSuite } from "../src/suite.js";

const yaml = (cases: string) => `model: fake:a
prompt: "{{q}}"
tools: [{ name: find }, { name: get_order }, { name: refund }]
mock-tools:
  find: [{ id: 7 }]
  get_order:
    - { args: { id: "{{id}}" }, result: { status: "sent to {{q}}" } }
    - { args: { id: { min: 100 } }, result: not found }
cases: ${cases}`;
const suite = (cases: string) => parseSuite(yaml(cases), "agent.yaml");
const call = (name: string, input: unknown = {}) => ({ name, input });

/** A model that gives these answers in turn, and remembers what it was sent. */
function says(...answers: (string | Partial<Completion>)[]) {
  const sent: Request[] = [];
  const providerFor = (id: string): Provider => ({
    id,
    async complete(request) {
      const answer = answers[Math.min(sent.length, answers.length - 1)];
      sent.push(request);
      return { text: "", ms: 10, cost: 1, inputTokens: 5, outputTokens: 2, ...(typeof answer === "string" ? { text: answer } : answer) };
    },
  });
  return { providerFor, sent };
}
const only = async (cases: string, model: ReturnType<typeof says>, options = {}) => (await run([suite(cases)], { providerFor: model.providerFor, ...options })).suites[0].cases[0];

const ORDER = `[{ name: a, vars: { q: Rome, id: 7 }, expect: [{ contains: Rome }, { tool-call: { name: get_order, args: { id: 7 } } }, { no-new: [numbers] }] }]`;

describe("mock-tools", () => {
  it("gives the model what its tools return until it answers, and checks every call and the answer", async () => {
    const model = says({ text: "Let me look.", toolCalls: [call("find")] }, { toolCalls: [call("get_order", { id: 7 }), call("get_order", { id: "120" })] }, "Order 7 is on its way to Rome.");
    const c = await only(ORDER, model);
    expect(c).toMatchObject({ pass: true, output: "Order 7 is on its way to Rome.", ms: 30, cost: 3, inputTokens: 15 });
    expect(model.sent[2].toolResults).toEqual([
      { name: "find", input: {}, result: '[{"id":7}]' },
      { name: "get_order", input: { id: 7 }, result: '{"status":"sent to Rome"}' },
      { name: "get_order", input: { id: "120" }, result: "not found", together: true },
    ]);
    expect(c.toolCalls![0]).toEqual({ name: "find", input: {}, result: '[{"id":7}]' });
    const shown = formatAnswers({ version: 1, ranAt: "", quality: 1, passed: 1, total: 1, suites: [{ name: "a", file: "a", model: "m", quality: 1, passed: 1, total: 1, ms: 1, cases: [c] }] });
    expect(shown).toContain('get_order({"id":"120"}) -> not found');
  });

  it("knows which calls were made at once", async () => {
    const cases = `[{ name: a, vars: { q: x, id: 7 }, expect: [{ tool-order: [find, refund] }, { max-tool-calls: 2 }] }]`;
    expect((await only(cases, says({ toolCalls: [call("find")] }, { toolCalls: [call("refund")] }))).pass).toBe(true);
    const atOnce = await only(cases, says({ toolCalls: [call("find"), call("refund")] }));
    expect(atOnce.checks[0].reason).toBe("the model called refund at the same time as find");
  });

  it("checks every call against the tools the model was offered", async () => {
    const cases = `[{ name: a, vars: { q: x, id: 7 }, expect: [{ valid-tool-calls: true }] }]`;
    const c = await only(cases, says({ toolCalls: [call("find")] }, { toolCalls: [call("find_all")] }));
    expect(c.checks[0].reason).toBe("the model called find_all, which is not one of its tools");
  });

  it("stops at a tool the test has no result for", async () => {
    const model = says({ toolCalls: [call("find")] }, { toolCalls: [call("refund", { id: 7 })] });
    expect(await only(`[{ name: a, vars: { q: x, id: 7 }, expect: [{ tool-call: refund }] }]`, model)).toMatchObject({ pass: true });
    expect(model.sent).toHaveLength(2);
  });

  it("says when no result fits the arguments, and when the model never stops", async () => {
    const wrong = await only(ORDER, says({ toolCalls: [call("get_order", { id: 8 })] }));
    expect(wrong.checks[0]).toMatchObject({ check: "mock-tools", pass: false, reason: expect.stringContaining('called get_order({"id":8}), and no result') });
    const model = says({ toolCalls: [call("find")] });
    const c = await only(ORDER, model);
    expect(model.sent).toHaveLength(21);
    expect(c.checks[0]).toEqual({ check: "finished", pass: false, reason: "the model still calls tools after 20 rounds of them" });
    // a model that was cut off or refused has its own verdict
    expect((await only(ORDER, says({ truncated: true, toolCalls: [call("find")] }))).checks[0].check).toBe("complete");
    // nor is a tool answered whose arguments came with an answer that never fit the schema
    const off = says({ offSchema: true, toolCalls: [call("find")] });
    expect((await only(ORDER, off)).checks[0]).toEqual({ check: "output-schema", pass: false, reason: "the model could not fit its answer into the output schema" });
    expect(off.sent).toHaveLength(1);
  });

  it("a case's own results win over the file's", async () => {
    const model = says({ toolCalls: [call("get_order", { id: 7 })] }, "Nothing found");
    await only(`[{ name: a, vars: { q: x, id: 7 }, mock-tools: { get_order: { error: gone } }, expect: [{ icontains: nothing }] }]`, model);
    expect(model.sent[1].toolResults![0].result).toBe('{"error":"gone"}');
  });

  it("goes on with the chat after the tools, with their results in it", async () => {
    const model = says({ toolCalls: [call("find")] }, "Found 7.", { toolCalls: [call("find")] }, "Still 7.");
    const c = await only(`[{ name: a, vars: { q: x, id: 7 }, expect: [{ contains: "7" }], then: [{ user: Sure?, expect: [{ contains: Still }, { no-new: [numbers] }, { tool-call: find }] }] }]`, model);
    expect(c.pass).toBe(true);
    expect(model.sent[3]).toMatchObject({
      prompt: "Sure?",
      history: [{ role: "user", content: "x", toolResults: [{ name: "find" }] }, { role: "assistant", content: "Found 7." }],
      toolResults: [{ name: "find" }],
    });
  });

  it("saves every round, and the plan follows the saved ones", async () => {
    const answers = [{ toolCalls: [call("find")] }, "Rome"] as const;
    const cache = memoryCache();
    const cases = `[{ name: a, vars: { q: x, id: 7 }, expect: [{ contains: Rome }] }]`;
    await only(cases, says(...answers), { cache });
    const again = says();
    expect(await only(cases, again, { cache })).toMatchObject({ pass: true, cached: true });
    expect(again.sent).toHaveLength(0);
    const dir = mkdtempSync(join(tmpdir(), "regressly-mock-"));
    const plan = async () => (await planRun([suite(cases)], () => ["fake:a"], { cacheDir: dir }))[0];
    expect(formatPlan(await plan())).toMatch(/1 call to make.*Every time the model calls tools from mock-tools adds a call/);
    await only(cases, says(...answers), { cache: fileCache(dir) });
    expect(await plan()).toEqual(expect.objectContaining({ answers: 2, saved: 2 }));
    expect(await plan()).not.toHaveProperty("mocked");
  });

  it("gives another result on a later call, also in the next message, and counts only calls that fit", async () => {
    const status = (...turns: string[]) => `mock-tools: { get_order: [{ args: { id: 7 }, in-turn: [${turns.map((t) => `{ result: ${t} }`).join()}] }, { result: none }] }`;
    const ask = { toolCalls: [call("get_order", { id: 7 })] };
    const model = says({ toolCalls: [call("get_order", { id: 8 }), ...ask.toolCalls, ...ask.toolCalls] }, "Wait.", ask, ask, "Done.");
    const cases = `[{ name: a, vars: { q: x, id: 7 }, tool-results: [{ call: get_order, args: { id: 7 }, result: old }], ${status("new", "pending", "done")}, expect: [{ contains: Wait }], then: [{ user: And now?, expect: [{ contains: Done }] }] }]`;
    const c = await only(cases, model);
    expect(c).toMatchObject({ pass: true });
    expect(c.toolCalls!.map((t) => t.result)).toEqual(["none", "new", "pending", "done", "done"]);
    // the plan follows the same results, or it would not find the saved answers
    const dir = mkdtempSync(join(tmpdir(), "regressly-turns-"));
    await only(cases, says({ toolCalls: ask.toolCalls }, ask, "Wait.", ask, "Done."), { cache: fileCache(dir) });
    expect((await planRun([suite(cases)], () => ["fake:a"], { cacheDir: dir }))[0]).toMatchObject({ answers: 5, saved: 5 });
  });

  it("takes in-turn for every call of a tool, and keeps a result that only looks like it", () => {
    const gives = (mocks: string) => parseSuite(`prompt: Hi\ntools: [{ name: a }]\ncases: [{ name: x, mock-tools: { a: ${mocks} }, expect: [{ contains: a }] }]`, "a.yaml").cases[0].mocks!.map((m) => m.gives.map((g) => g.result));
    expect(gives("{ in-turn: [{ result: 1 }, { result: { in-turn: 2 } }] }")).toEqual([["1", '{"in-turn":2}']]);
    expect(gives("{ in-turn: x, other: 1 }")).toEqual([['{"in-turn":"x","other":1}']]);
    for (const bad of ["{ in-turn: [] }", "{ in-turn: [pending, done] }", "{ in-turn: [{ args: { a: 1 }, result: 1 }] }"]) expect(() => gives(bad), bad).toThrow(/mock-tools a: "in-turn" must be a list/);
  });

  it("lets a tool fail, once or always", async () => {
    const model = says({ toolCalls: [call("find")] }, { toolCalls: [call("find")] }, { toolCalls: [call("refund")] }, "Sorry.");
    const c = await only(`[{ name: a, vars: { q: x, id: 7 }, mock-tools: { find: { in-turn: [{ fails: "timed out on {{q}}" }, { result: 7 }] }, refund: { fails: no access } }, expect: [{ contains: Sorry }] }]`, model);
    expect(c.toolCalls!.map(({ result, failed }) => [result, failed])).toEqual([["timed out on x", true], ["7", undefined], ["no access", true]]);
    const shown = formatAnswers({ version: 1, ranAt: "", quality: 1, passed: 1, total: 1, suites: [{ name: "a", file: "a", model: "m", quality: 1, passed: 1, total: 1, ms: 1, cases: [c] }] });
    expect(shown).toContain("refund({}) -> failed: no access");
    const request = { ...model.sent[3], temperature: 0 };
    // Claude is told which results are errors
    const bodies: Anthropic.MessageCreateParams[] = [];
    const client = { messages: { create: async (body: Anthropic.MessageCreateParams) => (bodies.push(body), { content: [], usage: {} }) } } as unknown as Anthropic;
    await anthropicProvider("claude-haiku-5-5", client).complete(request);
    expect(bodies[0].messages.flatMap((m) => m.content).filter((b) => typeof b !== "string" && b.type === "tool_result").map((b) => (b as Anthropic.ToolResultBlockParam).is_error)).toEqual([true, undefined, true]);
    expect(judgeRequest("r", "q", "a", [], [], request.toolResults).prompt).toContain("refund({}) failed with:\nno access");
  });

  it("refuses what can't work", () => {
    const one = (mocks: string) => () => parseSuite(`prompt: Hi\ntools: [{ name: a }]\ncases: [{ name: x, mock-tools: ${mocks}, expect: [{ contains: a }] }]`, "a.yaml");
    expect(one("{ b: 1 }")).toThrow(/names "b", but the file's tools are a/);
    expect(one("[a]")).toThrow(/must be a map/);
    expect(one("{ a: { file: nope.json } }")).toThrow(/nope.json, which could not be read/);
    expect(one("{ a: [{ args: 1, result: 2 }] }")).toThrow(/result 1: "args" must be a map/);
    expect(one('{ a: [{ args: { b: { regex: "(" } }, result: 2 }] }')).toThrow(/regex is not valid/);
    expect(one("{ a: { fails: { code: 500 } } }")).toThrow(/mock-tools a: "fails" must be the error/);
    expect(() => parseSuite("prompt: Hi\ntools: [{ name: a }]\ncases: [{ tool-results: [{ call: a, result: 1, fails: x }], expect: [{ contains: a }] }]", "a.yaml")).toThrow(/"tool-results" must be a list/);
    expect(parseSuite("prompt: Hi\ntools: [{ name: a }]\ncases: [{ tool-results: [{ call: a, fails: x }], expect: [{ contains: a }] }]", "a.yaml").cases[0].toolResults).toEqual([{ name: "a", input: {}, result: "x", failed: true }]);
    expect(one('{ a: "{{who}}" }')).toThrow(/no var called "who"/);
  });
});

describe("the model's own message goes back with the results", () => {
  const cases = `[{ name: a, vars: { q: x, id: 7 }, expect: [{ contains: Rome }], then: [{ user: Sure?, expect: [{ contains: Rome }] }] }]`;

  it("to Claude, with its thinking and ids", async () => {
    const content = [{ type: "thinking", thinking: "hm", signature: "s1" }, { type: "tool_use", id: "toolu_1", name: "find", input: {} }];
    const bodies: Anthropic.MessageCreateParams[] = [];
    const client = {
      messages: {
        create: async (body: Anthropic.MessageCreateParams) => {
          bodies.push(body);
          return { content: bodies.length === 1 ? content : [{ type: "text", text: "Rome" }], usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: "end_turn" };
        },
      },
    } as unknown as Anthropic;
    const result = await run([suite(cases)], { providerFor: () => anthropicProvider("claude-haiku-5-5", client) });
    expect(result.passed).toBe(1);
    const round = [
      { role: "user", content: "x" },
      { role: "assistant", content },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: '[{"id":7}]' }] },
    ];
    expect(bodies[1].messages).toEqual(round);
    expect(bodies[2].messages).toEqual([...round, { role: "assistant", content: "Rome" }, { role: "user", content: "Sure?" }]);
  });

  it("to an OpenAI-compatible server, with what it adds to a call, and an id when it gave none", async () => {
    const calls = [{ id: "c1", type: "function", function: { name: "find", arguments: "{}" }, extra_content: { signature: "s" } }, { type: "function", function: { name: "find", arguments: "" } }];
    const bodies: { messages: unknown[] }[] = [];
    const fake = (async (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      return Response.json({ choices: [{ message: bodies.length === 1 ? { role: "assistant", content: "Looking.", reasoning_content: "hm", tool_calls: calls } : { content: "Rome" } }] });
    }) as unknown as typeof fetch;
    await run([suite(cases)], { providerFor: () => openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", fake) });
    expect(bodies[1].messages.slice(1)).toEqual([
      { role: "assistant", content: "Looking.", reasoning_content: "hm", tool_calls: [calls[0], { ...calls[1], id: "call_2" }] },
      { role: "tool", tool_call_id: "c1", content: '[{"id":7}]' },
      { role: "tool", tool_call_id: "call_2", content: '[{"id":7}]' },
    ]);
  });
});

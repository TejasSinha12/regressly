import Anthropic from "@anthropic-ai/sdk";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { azureUrl, anthropicProvider, echoProvider, ollamaUrl, openaiCompatibleProvider, priceOf, providerFor, ProviderError, retryAfter } from "../src/providers.js";

const request = { system: "Be brief.", prompt: "Hi", temperature: 0, maxTokens: 100 };

/** A stand-in for the Claude API that records what it was sent. */
let lastBody: Record<string, unknown> = {};
let reply: { status: number; body: unknown } = { status: 200, body: {} };
const server = createServer((req: IncomingMessage, res) => {
  let data = "";
  req.on("data", (chunk) => (data += chunk));
  req.on("end", () => {
    lastBody = JSON.parse(data || "{}");
    if (lastBody.stream && reply.status === 200) {
      // the same answer as server-sent events, the text in two pieces
      const { content, stop_reason, usage, ...rest } = reply.body as ReturnType<typeof message>;
      const text = content[0].text;
      const half = text.length >> 1;
      const delta = (t: string) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } });
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of [
        { type: "message_start", message: { ...rest, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        delta(text.slice(0, half)),
        delta(text.slice(half)),
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } },
        { type: "message_stop" },
      ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      return res.end();
    }
    res.writeHead(reply.status, { "content-type": "application/json" });
    res.end(JSON.stringify(reply.body));
  });
});
let client: Anthropic;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  client = new Anthropic({ apiKey: "test-key", baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, maxRetries: 0 });
});
afterAll(() => server.close());

const message = (text: string, stop_reason = "end_turn") => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-5",
  content: [{ type: "text", text }],
  stop_reason,
  stop_sequence: null,
  usage: { input_tokens: 1000, output_tokens: 500 },
});

describe("anthropic provider", () => {
  it("sends system, effort and no temperature, and prices the answer", async () => {
    reply = { status: 200, body: message("Hello!") };
    const out = await anthropicProvider("claude-opus-5-5", client).complete({ ...request, effort: "low" });
    expect(out.text).toBe("Hello!");
    expect(out.cost).toBeCloseTo((1000 * 4 + 500 * 20) / 1e6);
    expect(lastBody.system).toBe("Be brief.");
    expect(lastBody.output_config).toEqual({ effort: "low" });
    expect(lastBody).not.toHaveProperty("temperature");
  });

  it("sends images and PDFs before the text", async () => {
    reply = { status: 200, body: message("A lamp.") };
    await anthropicProvider("claude-opus-5-5", client).complete({ ...request, attachments: [{ name: "a.png", type: "image/png", data: "AAAA" }, { name: "c.pdf", type: "application/pdf", data: "BBBB" }] });
    expect(lastBody.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: "BBBB" } },
          { type: "text", text: "Hi" },
        ],
      },
    ]);
  });

  it("streams long answers, which the SDK won't wait for in one piece", async () => {
    reply = { status: 200, body: message("A very long report.") };
    const out = await anthropicProvider("claude-opus-5-5", client).complete({ ...request, maxTokens: 64_000 });
    expect(lastBody).toMatchObject({ stream: true, max_tokens: 64_000 });
    expect(out).toMatchObject({ text: "A very long report.", inputTokens: 1000, outputTokens: 500 });
    expect(out.cost).toBeCloseTo((1000 * 4 + 500 * 20) / 1e6);
    reply = { status: 200, body: message("Long", "max_tokens") };
    expect((await anthropicProvider("claude-opus-5-5", client).complete({ ...request, maxTokens: 64_000 })).truncated).toBe(true);
    reply = { status: 401, body: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } } };
    await expect(anthropicProvider("claude-opus-5-5", client).complete({ ...request, maxTokens: 64_000 })).rejects.toThrow(/ANTHROPIC_API_KEY/);
    // below the SDK's limit nothing changes
    reply = { status: 200, body: message("Hi") };
    await anthropicProvider("claude-opus-5-5", client).complete({ ...request, maxTokens: 21_000 });
    expect(lastBody).not.toHaveProperty("stream");
  });

  it("leaves effort out for the models that refuse it, so they can be judges", async () => {
    reply = { status: 200, body: message("PASS") };
    for (const model of ["claude-haiku-4-5", "claude-haiku-4-5-20251001"]) {
      await anthropicProvider(model, client).complete({ ...request, effort: "low" });
      expect(lastBody).not.toHaveProperty("output_config");
    }
    await anthropicProvider("claude-haiku-5-5", client).complete({ ...request, effort: "low" });
    expect(lastBody.output_config).toEqual({ effort: "low" });
  });

  it("sends earlier chat turns before the prompt", async () => {
    reply = { status: 200, body: message("Order 123 ships today.") };
    const history = [
      { role: "user" as const, content: "Where is my lamp?" },
      { role: "assistant" as const, content: "What's the order number?" },
    ];
    await anthropicProvider("claude-opus-5-5", client).complete({ ...request, history, prompt: "It's 123." });
    expect(lastBody.messages).toEqual([...history, { role: "user", content: "It's 123." }]);
  });

  it("flags refusals and cut-off answers", async () => {
    reply = { status: 200, body: message("", "refusal") };
    expect((await anthropicProvider("claude-opus-5-5", client).complete(request)).refused).toBe(true);
    reply = { status: 200, body: message("Long", "max_tokens") };
    expect((await anthropicProvider("claude-opus-5-5", client).complete(request)).truncated).toBe(true);
  });

  it("says when Claude could not fit its answer into the schema", async () => {
    reply = { status: 200, body: message('{"priority": "hi', "schema_enforcement_failed") };
    const out = await anthropicProvider("claude-opus-5-6", client).complete(request);
    expect(out).toMatchObject({ offSchema: true, outputTokens: 500 });
    reply = { status: 200, body: message("{}") };
    expect(await anthropicProvider("claude-opus-5-6", client).complete(request)).not.toHaveProperty("offSchema");
  });

  it("offers tools and returns the calls the model made, with their arguments", async () => {
    const tools = [{ name: "get_order", description: "Look up an order", schema: { type: "object", properties: { order_id: { type: "string" } } } }];
    reply = {
      status: 200,
      body: {
        ...message("Let me look that up."),
        content: [
          { type: "text", text: "Let me look that up." },
          { type: "tool_use", id: "toolu_1", name: "get_order", input: { order_id: "123" } },
        ],
        stop_reason: "tool_use",
      },
    };
    const out = await anthropicProvider("claude-opus-5-5", client).complete({ ...request, tools });
    expect(lastBody.tools).toEqual([{ name: "get_order", description: "Look up an order", input_schema: tools[0].schema }]);
    expect(out.text).toBe("Let me look that up.");
    expect(out.toolCalls).toEqual([{ name: "get_order", input: { order_id: "123" } }]);
    reply = { status: 200, body: message("Hi") };
    const plain = await anthropicProvider("claude-opus-5-5", client).complete(request);
    expect(lastBody).not.toHaveProperty("tools");
    expect(plain).not.toHaveProperty("toolCalls");
  });

  it("sends tool calls already made and their results after the prompt", async () => {
    reply = { status: 200, body: message("It ships Friday.") };
    await anthropicProvider("claude-opus-5-5", client).complete({
      ...request,
      toolResults: [
        { name: "find", input: { q: "lamp" }, result: "123" },
        { name: "get_order", input: { id: "123" }, result: '{"eta":"Friday"}' },
      ],
    });
    expect(lastBody.messages).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "find", input: { q: "lamp" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "123" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "call_2", name: "get_order", input: { id: "123" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call_2", content: '{"eta":"Friday"}' }] },
    ]);
  });

  it("sends the tool calls of earlier messages where they were made, each with an id of its own", async () => {
    reply = { status: 200, body: message("ok") };
    const toolResults = [{ name: "find", input: {}, result: "1" }];
    const history = [{ role: "user" as const, content: "a", toolResults }, { role: "assistant" as const, content: "b" }, { role: "user" as const, content: "c", toolResults }, { role: "assistant" as const, content: "d" }];
    await anthropicProvider("claude-opus-5-5", client).complete({ ...request, history, toolResults });
    const ids = (lastBody.messages as { content: string | { id?: string; tool_use_id?: string }[] }[]).map((m) => (typeof m.content === "string" ? m.content : (m.content[0].id ?? m.content[0].tool_use_id)));
    expect(ids).toEqual(["a", "call_1_1", "call_1_1", "b", "c", "call_3_1", "call_3_1", "d", "Hi", "call_1", "call_1"]);
  });

  it("sends tools called at once in one message, as Claude asks for them", async () => {
    reply = { status: 200, body: message("Both ship Friday.") };
    const toolResults = [
      { name: "get_order", input: { id: "1" }, result: "Friday" },
      { name: "get_order", input: { id: "2" }, result: "Friday", together: true as const },
      { name: "notify", input: {}, result: "sent" },
    ];
    await anthropicProvider("claude-opus-5-5", client).complete({ ...request, toolResults });
    expect((lastBody.messages as { role: string; content: { id?: string; tool_use_id?: string }[] }[]).slice(1).map((m) => [m.role, m.content.map((c) => c.id ?? c.tool_use_id)])).toEqual([
      ["assistant", ["call_1", "call_2"]],
      ["user", ["call_1", "call_2"]],
      ["assistant", ["call_3"]],
      ["user", ["call_3"]],
    ]);

    let body: { messages: { role: string; tool_calls?: { id: string }[]; tool_call_id?: string }[] } = { messages: [] };
    const fake = (async (_: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    }) as unknown as typeof fetch;
    await openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", fake).complete({ ...request, system: undefined, toolResults });
    expect(body.messages.slice(1).map((m) => m.tool_calls?.map((c) => c.id) ?? m.tool_call_id)).toEqual([["call_1", "call_2"], "call_1", "call_2", ["call_3"], "call_3"]);
  });

  it("asks for an answer in the app's schema, next to the effort setting", async () => {
    reply = { status: 200, body: message("{}") };
    const outputSchema = { name: "answer", schema: { type: "object", properties: {} }, strict: true };
    const format = { type: "json_schema", schema: outputSchema.schema };
    const adapted = { type: "object", additionalProperties: false };
    await anthropicProvider("claude-opus-5-5", client).complete({ ...request, effort: "low", outputSchema });
    expect(lastBody.output_config).toEqual({ effort: "low", format });
    await anthropicProvider("claude-haiku-4-5", client).complete({ ...request, effort: "low", outputSchema });
    expect(lastBody.output_config).toEqual({ format });
    await anthropicProvider("claude-opus-5-5", client).complete({ ...request, outputSchema: { ...outputSchema, claude: adapted } });
    expect(lastBody.output_config).toEqual({ format: { type: "json_schema", schema: adapted } });
  });

  it("explains API errors in plain words", async () => {
    reply = { status: 401, body: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } } };
    await expect(anthropicProvider("claude-opus-5-5", client).complete(request)).rejects.toThrow(/ANTHROPIC_API_KEY/);
    reply = { status: 404, body: { type: "error", error: { type: "not_found_error", message: "model" } } };
    await expect(anthropicProvider("claude-nope", client).complete(request)).rejects.toThrow(/no model called "claude-nope"/);
  });
});

describe("openai-compatible provider", () => {
  it("retries rate limits, then reads the answer and token counts", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    let n = 0;
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(init.body as string) });
      if (n++ === 0) return new Response("slow down", { status: 429 });
      return Response.json({ choices: [{ message: { content: "Hey" }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 2 } });
    }) as unknown as typeof fetch;
    const out = await openaiCompatibleProvider("ollama:llama3.2", "llama3.2", "http://127.0.0.1:11434/v1/", undefined, fake).complete(request);
    expect(out).toMatchObject({ text: "Hey", inputTokens: 7, outputTokens: 2 });
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(calls[0].body.messages).toEqual([{ role: "system", content: "Be brief." }, { role: "user", content: "Hi" }]);
    expect(calls[0].body.temperature).toBe(0);
  });

  it("sends earlier chat turns after the system message", async () => {
    let body: Record<string, unknown> = {};
    const fake = (async (_: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    }) as unknown as typeof fetch;
    const history = [
      { role: "user" as const, content: "a" },
      { role: "assistant" as const, content: "b" },
    ];
    await openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", fake).complete({ ...request, history });
    expect(body.messages).toEqual([{ role: "system", content: "Be brief." }, ...history, { role: "user", content: "Hi" }]);
  });

  it("sends tool calls already made and their results after the prompt", async () => {
    let body: Record<string, unknown> = {};
    const fake = (async (_: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    }) as unknown as typeof fetch;
    await openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", fake).complete({ ...request, system: undefined, toolResults: [{ name: "get_order", input: { id: "123" }, result: "shipped" }] });
    expect(body.messages).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_order", arguments: '{"id":"123"}' } }] },
      { role: "tool", tool_call_id: "call_1", content: "shipped" },
    ]);
  });

  it("sends the app's schema as response_format", async () => {
    let body: Record<string, unknown> = {};
    const fake = (async (_: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return Response.json({ choices: [{ message: { content: "{}" } }] });
    }) as unknown as typeof fetch;
    const outputSchema = { name: "ticket", schema: { type: "object" }, strict: false };
    await openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", fake).complete({ ...request, outputSchema });
    expect(body.response_format).toEqual({ type: "json_schema", json_schema: outputSchema });
    // a model read from code also carries Claude's version, which must not reach another API
    await openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", fake).complete({ ...request, outputSchema: { ...outputSchema, claude: { type: "object" } } });
    expect(body.response_format).toEqual({ type: "json_schema", json_schema: outputSchema });
    await openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", fake).complete(request);
    expect(body).not.toHaveProperty("response_format");
  });

  it("offers tools as functions and reads tool_calls, keeping broken arguments as text", async () => {
    let body: Record<string, unknown> = {};
    const fake = (async (_: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return Response.json({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { id: "c1", type: "function", function: { name: "get_order", arguments: '{"order_id":"123"}' } },
                { id: "c2", type: "function", function: { name: "refund", arguments: "{order: 1" } },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      });
    }) as unknown as typeof fetch;
    const schema = { type: "object", properties: {} };
    const out = await openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", fake).complete({ ...request, tools: [{ name: "get_order", schema }] });
    expect(body.tools).toEqual([{ type: "function", function: { name: "get_order", parameters: schema } }]);
    expect(out.text).toBe("");
    expect(out.toolCalls).toEqual([
      { name: "get_order", input: { order_id: "123" } },
      { name: "refund", input: "{order: 1" },
    ]);
  });

  it("switches to max_completion_tokens and drops the temperature when a reasoning model refuses them, once per model", async () => {
    const bodies: Record<string, unknown>[] = [];
    const refuse = (param: string, code: string, message: string) => Response.json({ error: { message, type: "invalid_request_error", param, code } }, { status: 400 });
    const fake = (async (_: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      bodies.push(body);
      if ("max_tokens" in body) return refuse("max_tokens", "unsupported_parameter", "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.");
      if ("temperature" in body) return refuse("temperature", "unsupported_value", "Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported.");
      return Response.json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });
    }) as unknown as typeof fetch;
    const provider = openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", fake);
    expect((await provider.complete(request)).text).toBe("ok");
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toMatchObject({ max_completion_tokens: 100 });
    // the next case doesn't repeat the refused calls
    await provider.complete(request);
    expect(bodies).toHaveLength(4);
    // several cases start at once, before the first refusal is back
    bodies.length = 0;
    const fresh = openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", fake);
    expect((await Promise.all([1, 2, 3].map(() => fresh.complete(request)))).map((a) => a.text)).toEqual(["ok", "ok", "ok"]);
  });

  it("reports any other 400 as it is, without trying again", async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return Response.json({ error: { message: "max_tokens is too large: 16000", param: "max_tokens", code: "invalid_value" } }, { status: 400 });
    }) as unknown as typeof fetch;
    await expect(openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", fake).complete(request)).rejects.toThrow(/returned 400: .*too large/);
    expect(calls).toBe(1);
  });

  const answering = (body: string) => openaiCompatibleProvider("openai:x", "x", "http://x/v1", "k", (async () => new Response(body)) as unknown as typeof fetch);

  it("flags OpenAI's refusals and filtered answers as refused, keeping what the model said", async () => {
    const refusal = await answering('{"choices":[{"message":{"content":null,"refusal":"I can\'t help with that."},"finish_reason":"stop"}]}').complete(request);
    expect(refusal).toMatchObject({ refused: true, text: "I can't help with that." });
    expect((await answering('{"choices":[{"message":{"content":""},"finish_reason":"content_filter"}]}').complete(request)).refused).toBe(true);
    expect((await answering('{"choices":[{"message":{"content":"Hi","refusal":null},"finish_reason":"stop"}]}').complete(request)).refused).toBeUndefined();
  });

  it("reports a reply with no answer in it as a failed call, not as an empty answer", async () => {
    await expect(answering('{"error":{"message":"upstream is down","code":502}}').complete(request)).rejects.toThrow(/openai:x sent no answer: upstream is down/);
    await expect(answering("<html>Sign in</html>").complete(request)).rejects.toThrow(ProviderError);
  });

  it("waits as long as a rate-limited server asks, and doesn't count the wait as answer time", async () => {
    let n = 0;
    const limited = (times: number, wait: string) =>
      (async () => (n++ < times ? new Response("slow down", { status: 429, headers: { "retry-after": wait } }) : Response.json({ choices: [{ message: { content: "Hey" } }] }))) as unknown as typeof fetch;
    const call = (fake: typeof fetch) => openaiCompatibleProvider("groq:x", "x", "https://api.example", "k", fake).complete(request);
    const out = await call(limited(1, "0.3"));
    expect(out.text).toBe("Hey");
    expect(out.ms).toBeLessThan(200);
    n = 0;
    expect((await call(limited(4, "0"))).text).toBe("Hey");
    n = 0;
    await expect(call(limited(99, "0"))).rejects.toThrow(/rate limit hit, even after retries. Run with a lower --concurrency/);
    expect(n).toBe(5);
    n = 0;
    await expect(call(limited(99, "3600"))).rejects.toThrow(/asks to wait 3600 seconds/);
    expect(n).toBe(1);
  });

  it("asks again when the connection drops in the middle of an answer", async () => {
    let n = 0;
    const cut = () => new Response(new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode('{"choices":[{"mess')); c.error(new TypeError("terminated")); } }));
    const fake = (times: number) => (async () => (n++ < times ? cut() : Response.json({ choices: [{ message: { content: "Hey" } }] }))) as unknown as typeof fetch;
    const call = (times: number) => openaiCompatibleProvider("openai:a", "a", "http://x/v1", "k", fake(times)).complete(request);
    expect((await call(1)).text).toBe("Hey");
    expect(n).toBe(2);
    n = 0;
    // one case without an answer, not a run that stops with a stack trace
    await expect(call(9)).rejects.toThrow(/Could not reach http:\/\/x\/v1\/chat\/completions: terminated/);
    expect(n).toBe(3);
  });

  it("reads Retry-After as seconds or as a date", () => {
    const now = Date.parse("2026-12-23T10:00:00Z");
    expect(retryAfter("2.5", now)).toBe(2500);
    expect(retryAfter("Wed, 23 Dec 2026 10:00:07 GMT", now)).toBe(7000);
    expect(retryAfter("Wed, 23 Dec 2026 09:00:00 GMT", now)).toBe(0);
    expect(retryAfter("soon", now)).toBeUndefined();
    expect(retryAfter(null, now)).toBeUndefined();
  });

  it("does not retry a bad key", async () => {
    const fake = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    await expect(openaiCompatibleProvider("openai:x", "x", "https://api.example", "k", fake).complete(request)).rejects.toThrow(/rejected the API key/);
  });
});

describe("choosing a provider", () => {
  it("parses provider:model", () => {
    expect(providerFor("echo").id).toBe("echo");
    expect(providerFor("anthropic:claude-opus-5-5", {}).id).toBe("anthropic:claude-opus-5-5");
    expect(providerFor("ollama:llama3.2", {}).id).toBe("ollama:llama3.2");
    expect(() => providerFor("gpt", {})).toThrow(/provider:model/);
    expect(() => providerFor("cohere:large", {})).toThrow(/Unknown provider "cohere"/);
    expect(() => providerFor("openai:gpt-x", {})).toThrow(ProviderError);
  });

  it("sends models of the hosted providers to their own address with their own key", async () => {
    const seen: string[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      seen.push(`${url} ${(init.headers as Record<string, string>).authorization} ${JSON.parse(init.body as string).model}`);
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    }) as unknown as typeof fetch;
    const env = { GEMINI_API_KEY: "g", GROQ_API_KEY: "q", MISTRAL_API_KEY: "m", DEEPSEEK_API_KEY: "d", XAI_API_KEY: "x", TOGETHER_API_KEY: "t", OPENROUTER_API_KEY: "r", CEREBRAS_API_KEY: "c", FIREWORKS_API_KEY: "f", NVIDIA_API_KEY: "n", PERPLEXITY_API_KEY: "p", HF_TOKEN: "h" };
    // a model name may hold slashes and colons of its own
    for (const spec of ["gemini:some-model", "groq:some-model", "mistral:some-model", "deepseek:some-model", "xai:some-model", "together:vendor/some-model", "openrouter:vendor/some-model:free", "cerebras:a", "fireworks:accounts/fireworks/models/a", "nvidia:vendor/a", "perplexity:a", "huggingface:vendor/a"]) {
      const provider = providerFor(spec, env, fake);
      expect(provider.id).toBe(spec);
      await provider.complete(request);
    }
    expect(seen).toEqual([
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions Bearer g some-model",
      "https://api.groq.com/openai/v1/chat/completions Bearer q some-model",
      "https://api.mistral.ai/v1/chat/completions Bearer m some-model",
      "https://api.deepseek.com/v1/chat/completions Bearer d some-model",
      "https://api.x.ai/v1/chat/completions Bearer x some-model",
      "https://api.together.xyz/v1/chat/completions Bearer t vendor/some-model",
      "https://openrouter.ai/api/v1/chat/completions Bearer r vendor/some-model:free",
      "https://api.cerebras.ai/v1/chat/completions Bearer c a",
      "https://api.fireworks.ai/inference/v1/chat/completions Bearer f accounts/fireworks/models/a",
      "https://integrate.api.nvidia.com/v1/chat/completions Bearer n vendor/a",
      "https://api.perplexity.ai/chat/completions Bearer p a",
      "https://router.huggingface.co/v1/chat/completions Bearer h vendor/a",
    ]);
    // never falls back to another provider's key
    expect(() => providerFor("groq:some-model", { OPENAI_API_KEY: "k" })).toThrow("Set GROQ_API_KEY to use groq: models.");
  });

  it("asks an Azure deployment at the resource's own address", async () => {
    const seen: string[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      seen.push(`${url} ${(init.headers as Record<string, string>).authorization} ${JSON.parse(init.body as string).model}`);
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    }) as unknown as typeof fetch;
    const env = { AZURE_OPENAI_API_KEY: "k\n", AZURE_OPENAI_ENDPOINT: "https://res.openai.azure.com/" };
    const provider = providerFor("azure:my-deployment", env, fake);
    await provider.complete(request);
    expect(seen).toEqual(["https://res.openai.azure.com/openai/v1/chat/completions Bearer k my-deployment"]);
    expect(provider.server).toBe("https://res.openai.azure.com/openai/v1");
    for (const same of ["res.openai.azure.com", "https://res.openai.azure.com/openai/v1/", "https://res.openai.azure.com/openai/deployments/x/chat/completions?api-version=2024-10-21"]) {
      expect(azureUrl(same), same).toBe("https://res.openai.azure.com/openai/v1");
    }
    expect(azureUrl("https://gateway.example.com/ai")).toBe("https://gateway.example.com/ai/openai/v1");
    expect(() => providerFor("azure:x", { OPENAI_API_KEY: "k", AZURE_OPENAI_API_KEY: "k" })).toThrow(/^Set AZURE_OPENAI_ENDPOINT \(e\.g\. .*\) to use azure: models\.$/);
  });

  it("echo returns the prompt", async () => {
    expect((await echoProvider().complete(request)).text).toBe("Hi");
  });

  it("prices only models it knows", () => {
    expect(priceOf("claude-haiku-5-5", 50_000, 0)).toBeCloseTo(0.005);
    expect(priceOf("claude-opus-5-6", 1_000_000, 1_000_000)).toBeCloseTo(24);
    expect(priceOf("claude-haiku-4-5-20251001", 1_000_000, 0)).toBeCloseTo(1);
    // Haiku 5.5 has a second price for prompts over 100K tokens
    expect(priceOf("claude-haiku-5-5", 100_000, 1000)).toBeCloseTo(0.0105);
    expect(priceOf("claude-haiku-5-5", 100_001, 1000)).toBeCloseTo(0.0525);
    expect(priceOf("someone-elses-model", 10, 10)).toBeUndefined();
  });
});

/** A server that gives these replies, one after the other (the last one from then on), and keeps what it was asked. */
function replies(...list: { status?: number; body: unknown; headers?: Record<string, string> }[]) {
  const asked: { url: string; headers: Headers; body: Record<string, any> }[] = [];
  const fetchImpl = (async (url: unknown, init: RequestInit) => {
    asked.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    const { status = 200, body, headers } = list[Math.min(asked.length, list.length) - 1];
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
  }) as typeof fetch;
  return { asked, fetchImpl };
}
const answer = (message: unknown) => ({ body: { choices: [{ message }] } });

describe("OLLAMA_HOST", () => {
  it("is read as Ollama reads it", () => {
    const urls = ["", "0.0.0.0", "0.0.0.0:8080", ":8080", "gpu-box", "192.168.1.5:11434", "https://ollama.example.com/", "http://localhost:11434", "https://example.com/ollama"].map(ollamaUrl);
    expect(urls).toEqual([
      "http://127.0.0.1:11434", "http://127.0.0.1:11434", "http://127.0.0.1:8080", "http://127.0.0.1:8080", "http://gpu-box:11434",
      "http://192.168.1.5:11434", "https://ollama.example.com", "http://localhost:11434", "https://example.com/ollama",
    ]);
  });
});

describe("answers in parts", () => {
  it("joins the text of an answer sent as a list, without the model's thinking", async () => {
    const { fetchImpl } = replies(answer({ content: [{ type: "thinking", thinking: [{ type: "text", text: "hmm" }] }, { type: "text", text: "30 " }, { type: "text", text: "days" }] }));
    expect((await openaiCompatibleProvider("openai:x", "x", "http://test", undefined, fetchImpl).complete(request)).text).toBe("30 days");
  });
});

describe("thinking inside the answer", () => {
  const text = async (content: string) => (await openaiCompatibleProvider("ollama:r1", "r1", "http://test", undefined, replies(answer({ content })).fetchImpl).complete(request)).text;
  it("is left out when it opens the answer", async () => {
    expect(await text("<think>\nThe user wants...\n</think>\n\nPASS")).toBe("PASS");
    expect(await text("<think>cut off here")).toBe("");
    expect(await text("Use a <think> tag.</think>")).toBe("Use a <think> tag.</think>");
    expect(await text("plain")).toBe("plain");
  });
});

describe("API keys", () => {
  it("may end in a line break, as keys read from a file do", async () => {
    const { asked, fetchImpl } = replies(answer({ content: "ok" }));
    await providerFor("openai:x", { OPENAI_API_KEY: "test-key\n" }, fetchImpl).complete(request);
    await providerFor("groq:x", { GROQ_API_KEY: " test-key " }, fetchImpl).complete(request);
    expect(asked.map((a) => a.headers.get("authorization"))).toEqual(["Bearer test-key", "Bearer test-key"]);
    expect(() => providerFor("groq:x", { GROQ_API_KEY: " \n" }, fetchImpl)).toThrow(/Set GROQ_API_KEY/);
  });
});

describe("a server's error", () => {
  const fail = (status: number, body: unknown) => openaiCompatibleProvider("openai:x", "x", "http://test", undefined, replies({ status, body }).fetchImpl).complete(request);
  it("is shown as its message, whatever the body looks like", async () => {
    await expect(fail(404, { error: { message: "The model `x` does not exist", type: "invalid_request_error" } })).rejects.toThrow("openai:x returned 404: The model `x` does not exist");
    await expect(fail(400, [{ error: { code: 400, message: "API key not valid." } }])).rejects.toThrow("openai:x returned 400: API key not valid.");
    await expect(fail(400, { error: "invalid format" })).rejects.toThrow("openai:x returned 400: invalid format");
    await expect(fail(403, "<html><h1>Forbidden</h1></html>")).rejects.toThrow("openai:x returned 403: Forbidden");
  });
});

describe("Ollama that isn't ready", () => {
  it("says how to start it, and how to get a model it doesn't have", async () => {
    // a port nothing listens on
    const spare = createServer();
    await new Promise<void>((done) => spare.listen(0, "127.0.0.1", done));
    const { port } = spare.address() as AddressInfo;
    await new Promise((done) => spare.close(done));
    await expect(providerFor("ollama:llama3.2", { OLLAMA_HOST: `127.0.0.1:${port}` }).complete(request)).rejects.toThrow(/fetch failed \(ECONNREFUSED\)\. Is Ollama running\? Start it with: ollama serve/);
    const { fetchImpl } = replies({ status: 404, body: { error: { message: 'model "llama3.2" not found' } } });
    await expect(providerFor("ollama:llama3.2", {}, fetchImpl).complete(request)).rejects.toThrow('model "llama3.2" not found. Download it with: ollama pull llama3.2');
  });
});

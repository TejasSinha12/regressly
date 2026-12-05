import Anthropic from "@anthropic-ai/sdk";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anthropicProvider, echoProvider, openaiCompatibleProvider, priceOf, providerFor, ProviderError } from "../src/providers.js";

const request = { system: "Be brief.", prompt: "Hi", temperature: 0, maxTokens: 100 };

/** A stand-in for the Claude API that records what it was sent. */
let lastBody: Record<string, unknown> = {};
let reply: { status: number; body: unknown } = { status: 200, body: {} };
const server = createServer((req: IncomingMessage, res) => {
  let data = "";
  req.on("data", (chunk) => (data += chunk));
  req.on("end", () => {
    lastBody = JSON.parse(data || "{}");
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
    expect(() => providerFor("mistral:large", {})).toThrow(/Unknown provider "mistral"/);
    expect(() => providerFor("openai:gpt-x", {})).toThrow(ProviderError);
  });

  it("echo returns the prompt", async () => {
    expect((await echoProvider().complete(request)).text).toBe("Hi");
  });

  it("prices only models it knows", () => {
    expect(priceOf("claude-haiku-5-5", 1_000_000, 0)).toBeCloseTo(0.1);
    expect(priceOf("someone-elses-model", 10, 10)).toBeUndefined();
  });
});

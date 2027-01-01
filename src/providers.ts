import Anthropic from "@anthropic-ai/sdk";
import type { Attachment } from "./attach.js";
import { bedrockProvider, vertexProvider } from "./clouds.js";
import { execProvider } from "./exec.js";
import type { Effort, Turn } from "./suite.js";

/** What every model call returns, whichever provider ran it. */
export interface Completion {
  text: string;
  inputTokens?: number;
  outputTokens?: number;
  /** Cost in US dollars, when the model's price is known. */
  cost?: number;
  ms: number;
  /** The model declined to answer (Claude's "refusal" stop reason). Its checks fail, and the report says why. */
  refused?: boolean;
  /** The answer hit the token limit and was cut off. */
  truncated?: boolean;
  /** The model never got its answer into the output schema, and the API gave up on it (Claude's "schema_enforcement_failed"). */
  offSchema?: boolean;
  /** The tools the model asked to call, in order, with the arguments it chose. */
  toolCalls?: ToolCall[];
  /**
   * With tool calls: the model's whole message as its API sent it. It goes back unchanged with the results, since it can hold
   * more than the calls, such as signed thinking, that the model needs to go on.
   */
  message?: unknown;
}

/** A tool (function) the app offers the model, from the test file's `tools:` list. */
export interface Tool {
  name: string;
  description?: string;
  /** JSON Schema of the tool's arguments (Claude's input_schema, OpenAI's parameters). */
  schema: Record<string, unknown>;
}

/** One tool call in an answer: which tool, and the arguments as JSON (or the raw text when it was not valid JSON). */
export interface ToolCall {
  name: string;
  input: unknown;
}

/** The JSON Schema the app asks the model to answer in (structured outputs). */
export interface OutputSchema {
  /** OpenAI wants a name for it; Claude has none. */
  name: string;
  schema: Record<string, unknown>;
  /** OpenAI's strict mode. Claude always holds the answer to the schema. */
  strict: boolean;
  /** The schema for Claude, when it differs: one read from a Pydantic or zod model is adapted as Anthropic's SDK does. */
  claude?: Record<string, unknown>;
}

/** A tool the model already called in this turn, and what the app gave back. */
export interface ToolResult extends ToolCall {
  result: string;
  /** The tool did not work, and the result is its error. Claude is told so; OpenAI's API has no mark for it, only the text. */
  failed?: true;
  /** Called in the same message as the entry before it: models often ask for several tools at once. */
  together?: true;
  /** On the first call of a message the model itself wrote in this run: that message, see Completion. */
  message?: unknown;
}

/** The earlier tool calls grouped into the model's messages, each call with the id that ties it to its result. */
function steps(results: ToolResult[] = [], prefix = "call"): (ToolResult & { id: string })[][] {
  const out: (ToolResult & { id: string })[][] = [];
  results.forEach((r, i) => {
    const call = { ...r, id: `${prefix}_${i + 1}` };
    if (r.together && out.length) out[out.length - 1].push(call);
    else out.push([call]);
  });
  return out;
}

export interface Request {
  system?: string;
  /** Earlier turns of the chat, before the prompt. */
  history?: Turn[];
  prompt: string;
  /** Images and PDFs in the same message as the prompt, before its text. */
  attachments?: Attachment[];
  temperature: number;
  maxTokens: number;
  effort?: Effort;
  /** Tools the model may call. The calls are returned, not run: regressly tests the model's choice. */
  tools?: Tool[];
  /** After the prompt: the calls the model made and their results, in order. The answer is what it says or calls next. */
  toolResults?: ToolResult[];
  outputSchema?: OutputSchema;
}

export interface Provider {
  /** "provider:model", as written in the test file, e.g. "anthropic:claude-opus-5-5". */
  id: string;
  /** The server's address, when the user chose it: the same model name on another server is another model. */
  server?: string;
  /** Its answers are not saved for the next run: they are free, or can change though the question didn't. */
  neverSaved?: true;
  complete(request: Request): Promise<Completion>;
}

export class ProviderError extends Error {}

/** Claude prices in US dollars per million tokens (input, output), from Anthropic's pricing page. */
export const CLAUDE_PRICES: Record<string, [number, number]> = {
  "claude-fable-5-2": [8, 40],
  "claude-fable-5-1": [10, 50],
  "claude-fable-5": [10, 50],
  "claude-opus-5-6": [4, 20],
  "claude-opus-5-5": [4, 20],
  "claude-opus-5": [5, 25],
  "claude-opus-4-8": [5, 25],
  "claude-opus-4-7": [5, 25],
  "claude-opus-4-6": [5, 25],
  "claude-sonnet-5-6": [2, 10],
  "claude-sonnet-5-5": [2, 10],
  "claude-sonnet-5": [2, 10],
  "claude-sonnet-4-6": [3, 15],
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-haiku-4-5": [1, 5],
};

/** Models that charge more for the whole call when the prompt is longer than `above` tokens. */
const LONG_PROMPT_PRICES: Record<string, { above: number; price: [number, number] }> = {
  "claude-haiku-5-5": { above: 100_000, price: [0.5, 2.5] },
};

export function priceOf(model: string, inputTokens?: number, outputTokens?: number): number | undefined {
  // a dated name (claude-haiku-4-5-20251001) is the same model at the same price
  const name = model.replace(/-20\d{6}$/, "");
  const long = LONG_PROMPT_PRICES[name];
  const price = long && inputTokens !== undefined && inputTokens > long.above ? long.price : CLAUDE_PRICES[name];
  if (!price || inputTokens === undefined || outputTokens === undefined) return undefined;
  return (inputTokens * price[0] + outputTokens * price[1]) / 1_000_000;
}

/**
 * Returns the prompt it was given. It needs no key and no network, so it's how regressly tests itself and how
 * you can check a new test file's checks before spending money on a real model.
 */
export function echoProvider(): Provider {
  return {
    id: "echo",
    neverSaved: true,
    async complete(request) {
      const start = performance.now();
      return { text: request.prompt, ms: Math.round(performance.now() - start) };
    },
  };
}

/** Claude models that refuse the effort setting. Judge calls always ask for low effort, so it is left out for them. */
const NO_EFFORT = /^claude-(haiku|sonnet)-4-5(-20\d{6})?$/;

/** Above this many max tokens the SDK refuses to wait for the whole answer at once (it could take over 10 minutes), so it is streamed. */
const STREAM_ABOVE = 21_000;

/** An attached file as Claude takes it. */
function claudeFile({ type, data }: Attachment): Anthropic.ImageBlockParam | Anthropic.DocumentBlockParam {
  return type === "application/pdf" ? { type: "document", source: { type: "base64", media_type: type, data } } : { type: "image", source: { type: "base64", media_type: type, data } };
}

/** The same for OpenAI's chat API, which takes files as data: addresses. */
function openaiFile({ name, type, data }: Attachment) {
  const url = `data:${type};base64,${data}`;
  return type === "application/pdf" ? { type: "file", file: { filename: name, file_data: url } } : { type: "image_url", image_url: { url } };
}

/** A message's content: its files, then its text, or only the text when it has no files. */
function withText<T>(files: Attachment[] | undefined, block: (file: Attachment) => T, text: string): string | (T | { type: "text"; text: string })[] {
  return files?.length ? [...files.map(block), { type: "text", text }] : text;
}

/** Tool calls and their results as Claude's messages. A message the model wrote in this run goes back as it was. */
function claudeSteps(results?: ToolResult[], prefix?: string): Anthropic.MessageParam[] {
  return steps(results, prefix).flatMap((step): Anthropic.MessageParam[] => {
    const written = step[0].message as Anthropic.ContentBlockParam[] | undefined;
    const ids = written?.flatMap((block) => (block.type === "tool_use" ? [block.id] : [])) ?? step.map((t) => t.id);
    return [
      { role: "assistant", content: written ?? step.map((t) => ({ type: "tool_use", id: t.id, name: t.name, input: t.input })) },
      { role: "user", content: step.map((t, i) => ({ type: "tool_result", tool_use_id: ids[i], content: t.result, ...(t.failed ? { is_error: true } : {}) })) },
    ];
  });
}

/** A tool call as OpenAI's chat API sends it. */
interface OpenaiCall {
  id?: string;
  function?: { name?: string; arguments?: string };
}

/** The same for OpenAI's chat API. */
function openaiSteps(results?: ToolResult[], prefix?: string) {
  return steps(results, prefix).flatMap((step) => {
    const written = step[0].message as { tool_calls: OpenaiCall[] } | undefined;
    // some servers send calls without an id, and then want one with the result
    const calls = written?.tool_calls.map((call, i) => ({ ...call, id: call.id || step[i].id })) ?? step.map((t) => ({ id: t.id, type: "function", function: { name: t.name, arguments: JSON.stringify(t.input) } }));
    return [
      { ...(written ?? { content: null }), role: "assistant", tool_calls: calls },
      ...step.map((t, i) => ({ role: "tool", tool_call_id: calls[i].id, content: t.result })),
    ];
  });
}

/** The part of Anthropic's client that is used. The clouds' clients have it too. */
export type Client = { messages: Pick<Anthropic["messages"], "create" | "stream"> };

/** Where Claude is asked: Anthropic's own API or a cloud's. Each has its own client, credentials and prices. */
export interface ClaudeAt {
  /** As in "anthropic:claude-opus-5-5". */
  kind: string;
  /** Who answers, in error messages. */
  name: string;
  connect(): Promise<Client>;
  /** What to do when the credentials are refused, and when there are none. */
  rejected: string;
  missing: string;
}

const ANTHROPIC: ClaudeAt = {
  kind: "anthropic",
  name: "Claude",
  connect: async () => new Anthropic(),
  rejected: "Set ANTHROPIC_API_KEY to a valid key.",
  missing: "If no key is set, set ANTHROPIC_API_KEY or run `ant auth login`.",
};

/** Claude, through Anthropic's official SDK. Credentials come from ANTHROPIC_API_KEY (or an `ant auth login` profile). */
export function anthropicProvider(model: string, client?: Client, at = ANTHROPIC): Provider {
  let connected: Promise<Client> | undefined;
  const { name } = at;
  // a cloud's name for the model has more around it: "us.anthropic.claude-haiku-4-5-20251001-v1:0", "claude-haiku-4-5@20251001"
  const plain = /claude-[a-z0-9-]+/.exec(model)?.[0].replace(/-v\d+$/, "") ?? model;
  return {
    id: `${at.kind}:${model}`,
    async complete(request) {
      const start = performance.now();
      try {
        // created on first use, so a missing key is reported as a clear error for this model only
        const { messages } = client ?? (await (connected ??= at.connect()));
        // No temperature: current Claude models reject it. Thinking is left at the model's default (adaptive).
        const outputConfig = {
          ...(request.effort && !NO_EFFORT.test(plain) ? { effort: request.effort } : {}),
          ...(request.outputSchema ? { format: { type: "json_schema" as const, schema: request.outputSchema.claude ?? request.outputSchema.schema } } : {}),
        };
        const params: Anthropic.MessageCreateParamsNonStreaming = {
          model,
          max_tokens: request.maxTokens,
          ...(request.system ? { system: request.system } : {}),
          ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
          ...(request.tools?.length
            ? { tools: request.tools.map((t) => ({ name: t.name, ...(t.description ? { description: t.description } : {}), input_schema: t.schema as Anthropic.Tool.InputSchema })) }
            : {}),
          messages: [
            ...(request.history ?? []).flatMap((t, i): Anthropic.MessageParam[] => [{ role: t.role, content: withText(t.attachments, claudeFile, t.content) }, ...claudeSteps(t.toolResults, `call_${i + 1}`)]),
            { role: "user", content: withText(request.attachments, claudeFile, request.prompt) },
            ...claudeSteps(request.toolResults),
          ],
        };
        const response = request.maxTokens > STREAM_ABOVE ? await messages.stream(params).finalMessage() : await messages.create(params);
        const text = response.content.map((block) => (block.type === "text" ? block.text : "")).join("");
        const toolCalls = response.content.flatMap((block) => (block.type === "tool_use" ? [{ name: block.name, input: block.input }] : []));
        const { input_tokens: inputTokens, output_tokens: outputTokens } = response.usage;
        return {
          text,
          inputTokens,
          outputTokens,
          // a cloud has prices of its own
          ...(at === ANTHROPIC ? { cost: priceOf(model, inputTokens, outputTokens) } : {}),
          ms: Math.round(performance.now() - start),
          refused: response.stop_reason === "refusal" || undefined,
          truncated: response.stop_reason === "max_tokens" || response.stop_reason === "model_context_window_exceeded" || undefined,
          ...(response.stop_reason === "schema_enforcement_failed" ? { offSchema: true } : {}),
          ...(toolCalls.length ? { toolCalls, message: response.content } : {}),
        };
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        // by status, not by class: a cloud's client can come with its own copy of the SDK, whose classes are others
        const { status, message: said } = error as { status?: unknown; message: string };
        if (status === 401) throw new ProviderError(`${name} rejected the ${at === ANTHROPIC ? "API key" : "credentials"}. ${at.rejected}`);
        if (status === 403 && at !== ANTHROPIC) throw new ProviderError(`${name} does not let you use "${model}": ${said}. ${at.rejected}`);
        if (status === 404) throw new ProviderError(`${name} has no model called "${model}". Check the model name in your test file${at === ANTHROPIC ? "" : ", and that it is offered in your region"}.`);
        if (status === 400) throw new ProviderError(`${name} rejected the request: ${said}`);
        if (status === 429) throw new ProviderError(`${name} rate limit hit, even after retries. Run with a lower --concurrency.`);
        if (typeof status === "number" || (at === ANTHROPIC && error instanceof Anthropic.APIError)) throw new ProviderError(`${name} API error ${status ?? ""}: ${said}`);
        // the SDK reports missing credentials with a plain Error, before any request is sent
        throw new ProviderError(`Could not call ${name}: ${said.replace(/\.$/, "")}. ${at.missing}`);
      }
    },
  };
}

/**
 * Any OpenAI-compatible chat API: OpenAI itself, Ollama, LM Studio, vLLM, OpenRouter and others.
 * Retries network and server errors twice, with a growing pause. A rate limit is retried up to four times, after the
 * pause the server asks for: free tiers often allow only a few calls a minute.
 */
export function openaiCompatibleProvider(id: string, model: string, baseUrl: string, apiKey?: string, fetchImpl: typeof fetch = fetch, server?: string): Provider {
  const url = baseUrl.replace(/\/+$/, "") + "/chat/completions";
  // OpenAI's reasoning models refuse max_tokens (they want max_completion_tokens) and any temperature but their own.
  // Other servers know only max_tokens. So the first refusal decides, and later calls to this model start out right.
  let limitField: "max_tokens" | "max_completion_tokens" = "max_tokens";
  let sendTemperature = true;
  return {
    id,
    ...(server ? { server: server.replace(/\/+$/, "") } : {}),
    async complete(request) {
      const messages = [
        ...(request.system ? [{ role: "system", content: request.system }] : []),
        ...(request.history ?? []).flatMap((t, i) => [{ role: t.role, content: withText(t.attachments, openaiFile, t.content) }, ...openaiSteps(t.toolResults, `call_${i + 1}`)]),
        { role: "user", content: withText(request.attachments, openaiFile, request.prompt) },
        ...openaiSteps(request.toolResults),
      ];
      const tools = request.tools?.length
        ? { tools: request.tools.map((t) => ({ type: "function", function: { name: t.name, ...(t.description ? { description: t.description } : {}), parameters: t.schema } })) }
        : {};
      const { claude: _, ...schema } = request.outputSchema ?? {};
      const format = request.outputSchema ? { response_format: { type: "json_schema", json_schema: schema } } : {};
      for (let attempt = 0; ; attempt++) {
        // timed per attempt: waiting out a rate limit says nothing about how fast the model answers
        const start = performance.now();
        const sent = { limitField, sendTemperature };
        const body = JSON.stringify({ model, messages, ...(sendTemperature ? { temperature: request.temperature } : {}), [limitField]: request.maxTokens, ...tools, ...format });
        let response: Response;
        let reply: string;
        try {
          response = await fetchImpl(url, {
            method: "POST",
            headers: { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
            body,
            signal: AbortSignal.timeout(300_000),
          });
          // read in here as well: a connection can drop in the middle of an answer
          reply = await response.text();
        } catch (error) {
          if (attempt < 2) {
            await sleep(1000 * 2 ** attempt);
            continue;
          }
          const { message, cause } = error as Error & { cause?: { code?: string; message?: string } };
          // fetch only says "fetch failed"; the reason is one level down
          const why = cause?.code ?? cause?.message;
          const hint = id.startsWith("ollama:") && cause?.code === "ECONNREFUSED" ? ". Is Ollama running? Start it with: ollama serve" : "";
          throw new ProviderError(`Could not reach ${url}: ${why ? `${message} (${why})` : message}${hint}`);
        }
        if (response.status === 429 || response.status >= 500) {
          const asked = retryAfter(response.headers.get("retry-after"));
          // a longer wait is a used-up daily quota, not a busy minute: say so now instead of hanging
          if (asked !== undefined && asked > MAX_WAIT) throw new ProviderError(`${id} returned ${response.status} and asks to wait ${Math.ceil(asked / 1000)} seconds before the next call.`);
          if (attempt < (response.status === 429 ? 4 : 2)) {
            await sleep(asked ?? 1000 * 2 ** attempt);
            continue;
          }
          if (response.status === 429) throw new ProviderError(`${id} rate limit hit, even after retries. Run with a lower --concurrency. ${errorMessage(reply)}`.trim());
        }
        if (!response.ok) {
          const refused = response.status === 400 ? refusedSetting(reply) : undefined;
          // checked against what this call sent: another call may have switched the setting meanwhile
          if (refused === "max_tokens" && sent.limitField === "max_tokens") {
            limitField = "max_completion_tokens";
            attempt--;
            continue;
          }
          if (refused === "temperature" && sent.sendTemperature) {
            sendTemperature = false;
            attempt--;
            continue;
          }
          const detail = errorMessage(reply);
          if (response.status === 401) throw new ProviderError(`${id} rejected the API key (401).`);
          const pull = id.startsWith("ollama:") && response.status === 404 ? `. Download it with: ollama pull ${model}` : "";
          throw new ProviderError(`${id} returned ${response.status}: ${detail}${pull}`);
        }
        let data: {
          choices?: { message?: { content?: unknown; refusal?: string | null; tool_calls?: OpenaiCall[] }; finish_reason?: string }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
          error?: { message?: string };
        };
        try {
          data = JSON.parse(reply);
        } catch {
          throw new ProviderError(`${id} sent an answer that is not JSON: ${reply.slice(0, 200)}`);
        }
        const choice = data?.choices?.[0];
        // some servers report a failed call with status 200; without this it would be graded as an empty answer
        if (!choice) throw new ProviderError(`${id} sent no answer: ${data?.error?.message ?? reply.slice(0, 200)}`);
        const named = (choice.message?.tool_calls ?? []).filter((call) => call.function?.name);
        const toolCalls = named.map((call) => ({ name: call.function!.name!, input: parseArguments(call.function!.arguments) }));
        return {
          text: contentText(choice.message?.content ?? choice.message?.refusal),
          inputTokens: data.usage?.prompt_tokens,
          outputTokens: data.usage?.completion_tokens,
          ms: Math.round(performance.now() - start),
          refused: !!choice.message?.refusal || choice.finish_reason === "content_filter" || undefined,
          truncated: choice.finish_reason === "length" || undefined,
          ...(toolCalls.length ? { toolCalls, message: { ...choice.message, tool_calls: named } } : {}),
        };
      }
    },
  };
}

/** The longest pause a server may ask for before the call is given up, in ms. */
const MAX_WAIT = 90_000;

/** A Retry-After header in ms: it holds seconds or a date. undefined when there is none, or it can't be read. */
export function retryAfter(header: string | null, now = Date.now()): number | undefined {
  if (!header?.trim()) return undefined;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now;
  return Number.isNaN(ms) ? undefined : Math.max(0, ms);
}

/** What went wrong, from a server's error body: { error: { message } }, Gemini's list of these, Ollama's { error }, or plain text. */
function errorMessage(body: string): string {
  let data: any;
  try {
    data = JSON.parse(body);
  } catch {
    return body.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
  }
  const first = Array.isArray(data) ? data[0] : data;
  const message = first?.error?.message ?? first?.error ?? first?.message ?? first?.detail;
  return (typeof message === "string" ? message.replace(/\s+/g, " ").trim() : body).slice(0, 300);
}

/** The setting a 400 answer says this model doesn't take, from OpenAI's { error: { param, code } } body. */
function refusedSetting(body: string): "max_tokens" | "temperature" | undefined {
  let error: { param?: unknown; code?: unknown; message?: unknown } | undefined;
  try {
    error = JSON.parse(body)?.error;
  } catch {
    return undefined;
  }
  const message = typeof error?.message === "string" ? error.message : "";
  if (!/^unsupported_(parameter|value)$/.test(String(error?.code)) && !/unsupported (parameter|value)/i.test(message)) return undefined;
  const param = error?.param ?? /'(max_tokens|temperature)'/.exec(message)?.[1];
  return param === "max_tokens" || param === "temperature" ? param : undefined;
}

/** The text of an answer: most servers send a string, some (Mistral's reasoning models) a list of parts. */
function contentText(content: unknown): string {
  // a reasoning model on a local server often puts its thinking at the start of the answer; apps strip it, and a check
  // for a banned word or a word limit is about what the user sees. Cut off while thinking, there is no answer at all
  if (typeof content === "string") return content.replace(/^\s*<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>\s*|$)/i, "");
  if (!Array.isArray(content)) return "";
  return content.map((part) => (typeof part === "string" ? part : part?.type === "text" && typeof part.text === "string" ? part.text : "")).join("");
}

/** OpenAI sends tool arguments as a JSON string. Keep the raw text if a model wrote broken JSON, so checks can say so. */
function parseArguments(text: string | undefined): unknown {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The address of an Ollama server from OLLAMA_HOST, read as Ollama itself reads it: "0.0.0.0", "myhost" and ":8080" are
 * all valid there. Without a port it is 11434, and 0.0.0.0 (listen everywhere) is reached at 127.0.0.1.
 */
export function ollamaUrl(host = ""): string {
  const [, scheme, rest] = /^(?:(https?):\/\/)?(.*?)\/*$/.exec(host.trim())!;
  if (!rest) return "http://127.0.0.1:11434";
  const slash = rest.indexOf("/");
  const [address, path] = slash < 0 ? [rest, ""] : [rest.slice(0, slash), rest.slice(slash)];
  const [, name, port] = /^(.*?)(?::(\d+))?$/.exec(address)!;
  // with a scheme, no port means the usual one of that scheme, e.g. https://ollama.example.com
  const at = port ? `:${port}` : scheme ? "" : ":11434";
  return `${scheme ?? "http"}://${!name || name === "0.0.0.0" ? "127.0.0.1" : name}${at}${path}`;
}

/**
 * The address of an Azure OpenAI resource's v1 API, from AZURE_OPENAI_ENDPOINT. The portal shows the resource's address, and
 * people also paste the one of a call, with its path and api-version. A gateway in front of Azure can have a path of its own.
 */
export function azureUrl(endpoint = ""): string | undefined {
  const address = endpoint.trim().replace(/[?#].*$/, "").replace(/\/openai(?:\/.*)?$/, "").replace(/\/+$/, "");
  if (!address) return undefined;
  return `${/^https?:\/\//.test(address) ? address : `https://${address}`}/openai/v1`;
}

/** Hosted models that speak OpenAI's chat API, each with its own address and key. */
export const HOSTED: Record<string, { url: string; key: string }> = {
  gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai", key: "GEMINI_API_KEY" },
  groq: { url: "https://api.groq.com/openai/v1", key: "GROQ_API_KEY" },
  mistral: { url: "https://api.mistral.ai/v1", key: "MISTRAL_API_KEY" },
  deepseek: { url: "https://api.deepseek.com/v1", key: "DEEPSEEK_API_KEY" },
  xai: { url: "https://api.x.ai/v1", key: "XAI_API_KEY" },
  together: { url: "https://api.together.xyz/v1", key: "TOGETHER_API_KEY" },
  openrouter: { url: "https://openrouter.ai/api/v1", key: "OPENROUTER_API_KEY" },
  cerebras: { url: "https://api.cerebras.ai/v1", key: "CEREBRAS_API_KEY" },
  fireworks: { url: "https://api.fireworks.ai/inference/v1", key: "FIREWORKS_API_KEY" },
  nvidia: { url: "https://integrate.api.nvidia.com/v1", key: "NVIDIA_API_KEY" },
  perplexity: { url: "https://api.perplexity.ai", key: "PERPLEXITY_API_KEY" },
  huggingface: { url: "https://router.huggingface.co/v1", key: "HF_TOKEN" },
};

/**
 * Turn "provider:model" into a provider.
 *   exec:<command>               the app itself: what the command prints is the answer (see exec.ts)
 *   echo                         no model, returns the prompt (free, for trying out checks)
 *   anthropic:claude-opus-5-5    Claude (ANTHROPIC_API_KEY)
 *   openai:<model>               OpenAI (OPENAI_API_KEY; OPENAI_BASE_URL for compatible servers)
 *   gemini: / groq: / mistral: ...   the other hosted ones in HOSTED, through their OpenAI-compatible APIs (GEMINI_API_KEY and so on)
 *   azure:<deployment>           OpenAI models on Azure (AZURE_OPENAI_API_KEY and AZURE_OPENAI_ENDPOINT)
 *   bedrock:<model id>           Claude and others on Amazon Bedrock (AWS_REGION, and AWS credentials or AWS_BEARER_TOKEN_BEDROCK)
 *   vertex:<claude model>        Claude on Google Vertex AI (Google credentials, ANTHROPIC_VERTEX_PROJECT_ID)
 *   ollama:<model>               a local Ollama (OLLAMA_HOST, default http://127.0.0.1:11434)
 */
export function providerFor(spec: string, env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Provider {
  if (spec === "echo") return echoProvider();
  // a key from a file or a CI secret often ends in a line break, which no request header can hold
  const secret = (name: string) => env[name]?.trim() || undefined;
  const colon = spec.indexOf(":");
  const kind = colon > 0 ? spec.slice(0, colon) : "";
  const model = colon > 0 ? spec.slice(colon + 1) : "";
  if (!kind || !model) throw new ProviderError(`"${spec}" is not a model. Write it as provider:model, e.g. anthropic:claude-opus-5-5`);
  if (Object.hasOwn(HOSTED, kind)) {
    const { url, key } = HOSTED[kind];
    if (!secret(key)) throw new ProviderError(`Set ${key} to use ${kind}: models.`);
    return openaiCompatibleProvider(spec, model, url, secret(key), fetchImpl);
  }
  switch (kind) {
    case "exec":
      return execProvider(model.trim());
    case "anthropic":
      return anthropicProvider(model);
    case "openai": {
      const key = secret("OPENAI_API_KEY");
      const base = env.OPENAI_BASE_URL || "https://api.openai.com/v1";
      if (!key && !env.OPENAI_BASE_URL) throw new ProviderError("Set OPENAI_API_KEY to use openai: models.");
      return openaiCompatibleProvider(spec, model, base, key, fetchImpl, env.OPENAI_BASE_URL);
    }
    case "azure": {
      const url = azureUrl(env.AZURE_OPENAI_ENDPOINT);
      const missing = [!secret("AZURE_OPENAI_API_KEY") && "AZURE_OPENAI_API_KEY", !url && "AZURE_OPENAI_ENDPOINT (e.g. https://my-resource.openai.azure.com)"].filter(Boolean);
      if (missing.length) throw new ProviderError(`Set ${missing.join(" and ")} to use azure: models.`);
      // two resources can have a deployment of the same name, so the address is part of what a saved answer is found by
      return openaiCompatibleProvider(spec, model, url!, secret("AZURE_OPENAI_API_KEY"), fetchImpl, url);
    }
    case "bedrock":
      return bedrockProvider(model, env, fetchImpl);
    case "vertex":
      return vertexProvider(model, env, fetchImpl);
    case "ollama": {
      return openaiCompatibleProvider(spec, model, `${ollamaUrl(env.OLLAMA_HOST)}/v1`, undefined, fetchImpl, env.OLLAMA_HOST);
    }
    default:
      throw new ProviderError(`Unknown provider "${kind}". Use anthropic, openai, azure, bedrock, vertex, ${Object.keys(HOSTED).join(", ")}, ollama, exec or echo. For another OpenAI-compatible server, use openai: with OPENAI_BASE_URL.`);
  }
}

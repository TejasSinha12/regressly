// Write the JSON Schema real libraries send for the zod tools in test/fixtures/zod/: the Vercel AI SDK's tool()
// (tools.mjs), LangChain JS's tool(fn, { schema }) (langchain.mjs) and the OpenAI Agents SDK's tool({ name,
// parameters }) (agents.mjs), and Anthropic's own betaZodTool() and betaTool() (anthropic.mjs),
// and what an MCP server lists for the tools it is given (mcp.mjs), and
// what a Mastra agent sends for createTool() (mastra.mjs).
//
// test/zod-real.test.ts compares regressly's schemas with this file, so regressly's zod reader is checked against
// real library output, not against what their docs say. CI has none of these packages, so the output is saved.
// Run it from any folder where they are installed:
//
//   mkdir /tmp/zodcheck && cd /tmp/zodcheck && npm init -y && npm install zod ai @langchain/core @openai/agents @anthropic-ai/sdk @modelcontextprotocol/sdk @mastra/core
//   node /path/to/regressly/scripts/zod-schemas.mjs > /path/to/regressly/test/fixtures/zod/schemas.json
//
// The fixtures are copied next to that folder's node_modules so their imports resolve. The "$schema" line the
// libraries add is left out: regressly doesn't write it.
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(join(process.cwd(), "package.json"));
const version = (name) => JSON.parse(readFileSync(join(process.cwd(), "node_modules", name, "package.json"), "utf8")).version;
const load = async (file) => {
  const copy = join(process.cwd(), `regressly-fixture-${file}`);
  copyFileSync(new URL(`../test/fixtures/zod/${file}`, import.meta.url), copy);
  return import(pathToFileURL(copy).href);
};
const withoutSchemaLine = ({ $schema, ...schema }) => schema;

// asSchema() is what the AI SDK calls before it puts a tool's schema in the request
const { asSchema } = await import(pathToFileURL(require.resolve("ai")).href);
const ai = {};
for (const [name, tool] of Object.entries(await load("tools.mjs"))) {
  ai[name] = { description: tool.description, input_schema: withoutSchemaLine(await asSchema(tool.inputSchema).jsonSchema) };
}

// convertToOpenAITool() is what LangChain's chat models call in bindTools()
const { convertToOpenAITool } = await import(pathToFileURL(require.resolve("@langchain/core/utils/function_calling")).href);
const langchain = {};
for (const [name, tool] of Object.entries(await load("langchain.mjs"))) {
  const { function: f } = convertToOpenAITool(tool);
  langchain[name] = { description: f.description, input_schema: withoutSchemaLine(f.parameters) };
}

// the Agents SDK works out the strict schema when the tool is made; it's the parameters it sends
const agents = {};
for (const [name, tool] of Object.entries(await load("agents.mjs"))) {
  agents[name] = { description: tool.description, input_schema: withoutSchemaLine(tool.parameters) };
}

// Anthropic's SDK makes the input_schema when the tool is made
const anthropic = {};
for (const tool of Object.values(await load("anthropic.mjs"))) {
  anthropic[tool.name] = { description: tool.description, input_schema: withoutSchemaLine(tool.input_schema) };
}

// what a client gets when it asks the server for its tools, over a real connection inside this process
const { Client } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js")).href);
const { InMemoryTransport } = await import(pathToFileURL(require.resolve("@modelcontextprotocol/sdk/inMemory.js")).href);
const [ours, theirs] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: "check", version: "1.0.0" });
await Promise.all([(await load("mcp.mjs")).makeServer({}).connect(theirs), client.connect(ours)]);
const mcp = {};
for (const tool of (await client.listTools()).tools) {
  mcp[tool.name] = { description: tool.description, input_schema: withoutSchemaLine(tool.inputSchema) };
}
await client.close();

// a Mastra agent with a stand-in model that keeps the tools it is sent. Mastra words limits differently for OpenAI,
// Anthropic and Google models; a provider it doesn't know gets the schema before that
const { Agent } = await import(pathToFileURL(require.resolve("@mastra/core/agent")).href);
let sent;
const model = {
  specificationVersion: "v2",
  provider: "stand-in",
  modelId: "stand-in",
  supportedUrls: {},
  doGenerate: async ({ tools }) => {
    sent = tools;
    return { content: [{ type: "text", text: "ok" }], finishReason: "stop", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, warnings: [] };
  },
};
model.doStream = async ({ tools }) => {
  sent = tools;
  throw new Error("only the tools are needed");
};
await new Agent({ id: "check", name: "check", instructions: "x", model, tools: { ...(await load("mastra.mjs")) } }).generate("hi", { maxRetries: 0 }).catch(() => {});
const mastra = {};
for (const tool of sent) mastra[tool.name] = { description: tool.description, input_schema: withoutSchemaLine(tool.inputSchema) };

console.log(
  JSON.stringify({ zod: version("zod"), ai: version("ai"), "@langchain/core": version("@langchain/core"), "@openai/agents": version("@openai/agents"), "@anthropic-ai/sdk": version("@anthropic-ai/sdk"), "@modelcontextprotocol/sdk": version("@modelcontextprotocol/sdk"), "@mastra/core": version("@mastra/core"), tools: ai, langchain, agents, anthropic, mcp, mastra }, null, 2),
);
process.exit(0);

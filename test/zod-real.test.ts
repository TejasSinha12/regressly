import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSuite } from "../src/suite.js";

// Real zod + AI SDK, LangChain JS, OpenAI Agents SDK and Anthropic SDK output, saved by scripts/zod-schemas.mjs (only the "$schema" line removed).
const dir = new URL("./fixtures/zod/", import.meta.url);
const files: Record<string, string> = {
  "tools.mjs": readFileSync(new URL("tools.mjs", dir), "utf8"),
  "langchain.mjs": readFileSync(new URL("langchain.mjs", dir), "utf8"),
  "agents.mjs": readFileSync(new URL("agents.mjs", dir), "utf8"),
  "mcp.mjs": readFileSync(new URL("mcp.mjs", dir), "utf8"),
  "mastra.mjs": readFileSync(new URL("mastra.mjs", dir), "utf8"),
  "anthropic.mjs": readFileSync(new URL("anthropic.mjs", dir), "utf8"),
};
const saved = JSON.parse(readFileSync(new URL("schemas.json", dir), "utf8")) as {
  zod: string;
  ai: string;
  "@langchain/core": string;
  "@openai/agents": string;
  "@anthropic-ai/sdk": string;
  "@modelcontextprotocol/sdk": string;
  "@mastra/core": string;
  mastra: Record<string, { description: string; input_schema: Record<string, unknown> }>;
  mcp: Record<string, { description: string; input_schema: Record<string, unknown> }>;
  anthropic: Record<string, { description: string; input_schema: Record<string, unknown> }>;
  agents: Record<string, { description: string; input_schema: Record<string, unknown> }>;
  langchain: Record<string, { description: string; input_schema: Record<string, unknown> }>;
  tools: Record<string, { description: string; input_schema: Record<string, unknown> }>;
};

function check(file: string, sent: typeof saved.tools, constants = Object.keys(sent)) {
  // read the way a test file in the app would point at them
  const names = constants;
  const suite = parseSuite(`model: echo\nprompt: hi\ntools: { file: ../app/${file}, name: [${names.join(", ")}] }\ncases:\n  - name: a\n    expect:\n      - contains: x\n`, join("tests", "t.yaml"), {
    read: (p: string) => {
      if (p === join("app", file)) return files[file];
      throw new Error(`missing ${p}`);
    },
  });
  for (const [name, schema] of Object.entries(sent)) {
    it(name, () => {
      const tool = suite.tools.find((t) => t.name === name)!;
      expect({ description: tool.description, input_schema: tool.schema }).toEqual(schema);
    });
  }
}

describe(`zod tools match what AI SDK ${saved.ai} sends with zod ${saved.zod}`, () => check("tools.mjs", saved.tools));
describe(`zod tools match what LangChain JS (@langchain/core ${saved["@langchain/core"]}) sends with zod ${saved.zod}`, () => check("langchain.mjs", saved.langchain));
describe(`zod tools match what the OpenAI Agents SDK (@openai/agents ${saved["@openai/agents"]}) sends with zod ${saved.zod}`, () => check("agents.mjs", saved.agents));
describe(`tools made with Anthropic's SDK (${saved["@anthropic-ai/sdk"]}) match what it sends with zod ${saved.zod}`, () => check("anthropic.mjs", saved.anthropic, ["bookFlight", "search"]));
describe(`tools of an MCP server (@modelcontextprotocol/sdk ${saved["@modelcontextprotocol/sdk"]}) match what it lists with zod ${saved.zod}`, () => check("mcp.mjs", saved.mcp));
describe(`tools of a Mastra agent (@mastra/core ${saved["@mastra/core"]}) match what it sends with zod ${saved.zod}`, () => check("mastra.mjs", saved.mastra));

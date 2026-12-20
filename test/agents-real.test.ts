import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractData } from "../src/literal.js";

// What the real OpenAI Agents SDK sends (FunctionTool.params_json_schema), saved by scripts/agents-schemas.py.
const dir = new URL("./fixtures/agents/", import.meta.url);
const source = readFileSync(new URL("tools.py", dir), "utf8");
const saved = JSON.parse(readFileSync(new URL("tools.json", dir), "utf8")) as {
  "openai-agents": string;
  pydantic: string;
  tools: Record<string, { name: string; description: string | null; input_schema: Record<string, unknown> }>;
};

describe(`Python OpenAI Agents SDK tools match what openai-agents ${saved["openai-agents"]} sends (pydantic ${saved.pydantic})`, () => {
  for (const [name, sent] of Object.entries(saved.tools)) {
    it(name, () => {
      const tool = JSON.parse(JSON.stringify(extractData(source, name, "tools.py").value)) as Record<string, unknown>;
      expect(tool).toEqual({ name: sent.name, ...(sent.description !== null ? { description: sent.description } : {}), input_schema: sent.input_schema });
    });
  }
});

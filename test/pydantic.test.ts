import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractData } from "../src/literal.js";
import { pythonTool } from "../src/pytools.js";

// Real pydantic output, saved by scripts/pydantic-schemas.py (titles and $defs/$ref removed, as regressly does).
const dir = new URL("./fixtures/pydantic/", import.meta.url);
const source = readFileSync(new URL("models.py", dir), "utf8");
const saved = JSON.parse(readFileSync(new URL("schemas.json", dir), "utf8")) as {
  pydantic: string;
  openai: string;
  schemas: Record<string, Record<string, unknown>>;
  pydantic_function_tool: Record<string, { name: string; description?: string; parameters: Record<string, unknown> }>;
};

describe(`Pydantic tools match pydantic ${saved.pydantic}'s own schemas`, () => {
  for (const [name, schema] of Object.entries(saved.schemas)) {
    it(name, () => {
      const tool = pythonTool(source, name, "models.py")!;
      // pydantic puts the docstring inside the schema; a tool keeps it beside the schema, as its description
      const { description, ...rest } = schema;
      expect(tool.input_schema).toEqual(rest);
      expect(tool.description).toEqual(description);
    });
  }
});

describe(`pydantic_function_tool() matches openai-python ${saved.openai}`, () => {
  for (const [name, sent] of Object.entries(saved.pydantic_function_tool)) {
    it(name, () => {
      const code = `${source}\nTOOLS = [openai.pydantic_function_tool(${name})]\n`;
      const [tool] = JSON.parse(JSON.stringify(extractData(code, "TOOLS", "models.py").value)) as Record<string, unknown>[];
      expect(tool).toEqual({ name: sent.name, description: sent.description, input_schema: sent.parameters });
    });
  }
});

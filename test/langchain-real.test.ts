import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractData } from "../src/literal.js";

// What real langchain-core sends (convert_to_openai_tool, as bind_tools() calls it), saved by scripts/langchain-schemas.py.
const dir = new URL("./fixtures/langchain/", import.meta.url);
const source = readFileSync(new URL("tools.py", dir), "utf8");
const saved = JSON.parse(readFileSync(new URL("tools.json", dir), "utf8")) as {
  "langchain-core": string;
  pydantic: string;
  tools: Record<string, { name: string; description: string | null; input_schema: Record<string, unknown> }>;
};

describe(`Python LangChain tools match what langchain-core ${saved["langchain-core"]} sends (pydantic ${saved.pydantic})`, () => {
  for (const [name, sent] of Object.entries(saved.tools)) {
    it(name, () => {
      const tool = JSON.parse(JSON.stringify(extractData(source, name, "tools.py").value)) as Record<string, unknown>;
      expect(tool).toEqual({ name: sent.name, ...(sent.description !== null ? { description: sent.description } : {}), input_schema: sent.input_schema });
    });
  }

  it("covers every way of making a tool regressly reads", () => {
    expect(Object.keys(saved.tools)).toEqual(expect.arrayContaining(["get_weather", "search", "flexible", "refund", "HandOff", "stock", "refund_async", "calculator", "calc_from", "ResumeExtractorTool", "SearchTool", "NarrowSearch", "Loose", "RawSchema", "resume_tool", "docs_search", "typeless_tool"]));
  });
});

// The same, for a package whose tools use Pydantic models and Enums imported from its other files (app.json).
const appSaved = JSON.parse(readFileSync(new URL("app.json", dir), "utf8")) as typeof saved;
const appPath = "test/fixtures/langchain/app/tools.py";
const files = {
  path: appPath,
  read: (p: string) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return undefined;
    }
  },
};

describe(`Python LangChain tools with models imported from other files match langchain-core ${appSaved["langchain-core"]}`, () => {
  for (const [name, sent] of Object.entries(appSaved.tools)) {
    it(name, () => {
      const tool = JSON.parse(JSON.stringify(extractData(readFileSync(appPath, "utf8"), name, appPath, files).value)) as Record<string, unknown>;
      expect(tool).toEqual({ name: sent.name, ...(sent.description !== null ? { description: sent.description } : {}), input_schema: sent.input_schema });
    });
  }

  it("covers a relative import, an absolute one through a package, a parent model in another file and from_function", () => {
    expect(Object.keys(appSaved.tools)).toEqual(["search", "open_ticket", "OrderTool", "find_customer"]);
  });
});

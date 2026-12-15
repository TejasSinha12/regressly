import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pythonTool } from "../src/pytools.js";

// Real pydantic output, saved by scripts/pydantic-schemas.py (titles and $defs/$ref removed, as regressly does).
const dir = new URL("./fixtures/pydantic/", import.meta.url);
const source = readFileSync(new URL("models.py", dir), "utf8");
const saved = JSON.parse(readFileSync(new URL("schemas.json", dir), "utf8")) as { pydantic: string; schemas: Record<string, Record<string, unknown>> };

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

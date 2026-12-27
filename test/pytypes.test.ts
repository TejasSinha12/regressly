import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pythonTool } from "../src/pytools.js";

// Real pydantic output, saved by scripts/pydantic-types.py (titles and $defs/$ref removed, as regressly does).
const saved = JSON.parse(readFileSync(new URL("./fixtures/pydantic/types.json", import.meta.url), "utf8")) as { pydantic: string; types: Record<string, unknown>; fields: Record<string, { schema: unknown; required: boolean }> };
const field = (type: string, before = "") =>
  (pythonTool(`from pydantic import BaseModel\n${before}\nclass Model(BaseModel):\n    value: ${type}\n`, "Model", "models.py")!.input_schema as { properties: { value: unknown } }).properties.value;

describe(`Types a field can have match pydantic ${saved.pydantic}`, () => {
  for (const [type, schema] of Object.entries(saved.types)) it(type, () => expect(field(type)).toEqual(schema));

  for (const [code, { schema, required }] of Object.entries(saved.fields)) {
    it(code, () => {
      const model = pythonTool(`class Model(BaseModel):\n    value: ${code}\n`, "Model", "models.py")!.input_schema as { properties: { value: unknown }; required?: string[] };
      expect(model.properties.value).toEqual(schema);
      expect(model.required ?? []).toEqual(required ? ["value"] : []);
    });
  }

  it("skips a ClassVar, whatever its value is", () => {
    const code = `class Model(BaseModel):
    KEYS: ClassVar[frozenset[str]] = frozenset(
        {"a", "b"}
    )
    PATTERN: ClassVar = re.compile(r"x")
    value: int = Field(exclude_if=lambda v: v is None)

    def f(self):
        return {k: v for k, v in self.items()}
`;
    expect(pythonTool(code, "Model", "models.py")!.input_schema).toEqual({ type: "object", properties: { value: { type: "integer" } }, required: ["value"] });
  });

  it("reads the app's own class of the same name, not pydantic's or Python's", () => {
    expect(field("Path", "class Path(BaseModel):\n    steps: int\n")).toMatchObject({ type: "object", properties: { steps: { type: "integer" } } });
  });
});

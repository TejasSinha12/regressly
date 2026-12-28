import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answerSchema } from "../src/answer.js";
import { pythonTool } from "../src/pytools.js";

// Real pydantic output, saved by scripts/pydantic-types.py (titles and $defs/$ref removed, as regressly does).
const saved = JSON.parse(readFileSync(new URL("./fixtures/pydantic/types.json", import.meta.url), "utf8")) as { pydantic: string; types: Record<string, unknown>; fields: Record<string, { schema: unknown; required: boolean }> };
const PETS = 'class Cat(BaseModel):\n    kind: Literal["cat"]\n    lives: int\n\nclass Dog(BaseModel):\n    kind: Literal["dog"]\n    good: bool = True\n\n';
const field = (type: string, before = "") =>
  (pythonTool(`from pydantic import BaseModel\n${before}\nclass Model(BaseModel):\n    value: ${type}\n`, "Model", "models.py")!.input_schema as { properties: { value: unknown } }).properties.value;

describe(`Types a field can have match pydantic ${saved.pydantic}`, () => {
  for (const [type, schema] of Object.entries(saved.types)) it(type, () => expect(field(type)).toEqual(schema));

  for (const [code, { schema, required }] of Object.entries(saved.fields)) {
    it(code, () => {
      const model = pythonTool(`${PETS}class Model(BaseModel):\n    value: ${code}\n`, "Model", "models.py")!.input_schema as { properties: { value: unknown }; required?: string[] };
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

describe("a choice of models told apart by a field", () => {
  const { accepts, asked } = answerSchema(`${PETS}class Answer(BaseModel):\n    pet: Union[Cat, Dog] = Field(discriminator="kind", description="The pet")\n`, "Answer", "m.py", { read: () => undefined } as never);
  const pet = (s: unknown) => (s as { properties: { pet: Record<string, unknown> } }).properties.pet;
  it("is sent to OpenAI as anyOf with every object closed, as the Agents SDK does", () => {
    expect(pet(accepts).oneOf).toHaveLength(2);
    const sent = pet(asked!.schema);
    expect(sent.oneOf).toBeUndefined();
    expect(sent.discriminator).toEqual({ propertyName: "kind" });
    expect(sent.anyOf).toEqual([
      { type: "object", properties: { kind: { type: "string", const: "cat" }, lives: { type: "integer" } }, required: ["kind", "lives"], additionalProperties: false },
      { type: "object", properties: { kind: { type: "string", const: "dog" }, good: { type: "boolean", default: true } }, required: ["kind", "good"], additionalProperties: false },
    ]);
  });
  it("is sent to Claude as anyOf, with the field's name in the description, as Anthropic's SDK does", () => {
    const sent = pet(asked!.claude);
    expect(sent.anyOf).toHaveLength(2);
    expect(sent.description).toBe("The pet\n\n{discriminator: {'propertyName': 'kind'}}");
  });
});

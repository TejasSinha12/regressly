import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCheck } from "../src/checks.js";
import { parseSuite } from "../src/suite.js";

const fixture = (path: string) => readFileSync(new URL(`./fixtures/${path}`, import.meta.url), "utf8");
type Sent = { openai: Record<string, unknown>; claude: Record<string, any> };

/** A test file whose output-schema and json-schema check point into the app's code, given as path -> text. */
function suiteOf(files: Record<string, string>, output: string, check = output) {
  return parseSuite(`prompt: hi\noutput-schema: ${output}\nexpect: [{ json-schema: ${check} }]\ncases: [{ name: a }]\n`, "tests/t.yaml", {
    read: (p) => {
      const text = files[p.split("\\").join("/")];
      if (text === undefined) throw new Error("missing");
      return text;
    },
  });
}

const python: Sent & Record<string, any> = JSON.parse(fixture("answers/pydantic.json"));
describe(`a Pydantic answer is asked for as openai-python and anthropic do (saved output of the real libraries)`, () => {
  const code = fixture("pydantic/models.py");
  for (const name of Object.keys(python.openai)) {
    it(name, () => {
      const { claude, ...asked } = suiteOf({ "app/models.py": code }, `{ file: ../app/models.py, name: ${name} }`).outputSchema!;
      expect(asked).toEqual(python.openai[name]);
      // the one known difference: the default of a field typed with an Enum class, which the SDK drops with its $ref
      if (name === "Nested") {
        expect((claude as any).properties.size.description).toBe("{default: 1}");
        delete (claude as any).properties.size.description;
      }
      expect(claude).toEqual(python.claude[name]);
    });
  }
});

const js: Sent & Record<string, any> = JSON.parse(fixture("answers/zod.json"));
describe(`a zod answer is asked for as openai-node ${js.openai_sdk} and Anthropic's SDK ${js.anthropic} do`, () => {
  for (const name of Object.keys(js.openai)) {
    it(name, () => {
      const { claude, ...asked } = suiteOf({ "app/schemas.mjs": fixture("answers/schemas.mjs") }, `{ file: ../app/schemas.mjs, name: ${name} }`).outputSchema!;
      expect(asked).toEqual(js.openai[name]);
      expect(claude).toEqual(js.claude[name]);
    });
  }
});

describe("answer schemas in the app's code", () => {
  const answer = (suite: ReturnType<typeof suiteOf>, value: unknown) => runCheck(suite.expect[0], JSON.stringify(value));

  it("checks an answer the way the app's own code would accept it", () => {
    const files = { "app/schemas.mjs": fixture("answers/schemas.mjs") };
    const suite = suiteOf(files, "{ file: ../app/schemas.mjs, name: Ticket }");
    const ticket = { category: "bug", priority: 2, summary: "Login fails", order: null, tags: [] };
    // zod fills in a default and drops keys it doesn't know, so neither fails the check
    expect(answer(suite, { ...ticket, extra: 1 }).pass).toBe(true);
    expect(answer(suite, { ...ticket, priority: 9 }).reason).toBe("$.priority is 9, above 5");
  });

  it("follows an import to a model in another file", () => {
    const files = { "app/main.py": "from .models import Ticket\n", "app/models.py": "from pydantic import BaseModel\n\nclass Ticket(BaseModel):\n    n: int\n" };
    expect(suiteOf(files, "{ file: ../app/main.py, name: Ticket }").outputSchema).toMatchObject({ name: "Ticket", schema: { required: ["n"], additionalProperties: false } });
  });

  it("reads a JSON Schema constant and a schema file as they are, wrapped or not", () => {
    const schema = { type: "object", properties: { n: { type: "integer" } }, required: ["n"] };
    const format = { type: "json_schema", json_schema: { name: "count", schema, strict: true } };
    const files = { "app/s.py": `FORMAT = ${JSON.stringify(format).replace("true", "True")}\n`, "app/s.json": JSON.stringify(format) };
    for (const ref of ["{ file: ../app/s.py, name: FORMAT }", "{ file: ../app/s.json }"]) {
      const suite = suiteOf(files, ref);
      expect(suite.outputSchema).toEqual({ name: "count", schema, strict: true });
      expect(answer(suite, { n: "x" }).reason).toBe("$.n must be an integer, got string");
    }
  });

  it("says what is wrong with a reference", () => {
    const files = { "app/m.py": 'from pydantic import BaseModel\n\ndef f():\n    pass\n\nclass Plain:\n    pass\n\n@tool\ndef search(q: str):\n    """Search."""\n', "app/s.json": "{}" };
    const load = (ref: string) => () => suiteOf(files, ref);
    expect(load("{ file: ../app/m.py }")).toThrow(/is code, so add the name of the model/);
    expect(load("{ file: ../app/s.json, name: X }")).toThrow(/is not code. Leave it out/);
    expect(load("{ file: ../app/m.py, name: Gone }")).toThrow(/no top-level constant called Gone/);
    expect(load("{ file: ../app/m.py, name: f }")).toThrow(/is a function, not a Pydantic model/);
    expect(load("{ file: ../app/m.py, name: search }")).toThrow(/is a tool. Point at the model/);
    expect(load("{ file: ../app/m.py, name: Plain }")).toThrow(/neither a Pydantic model/);
    expect(load("{ file: ../app/none.py, name: X }")).toThrow(/could not be read/);
  });
});

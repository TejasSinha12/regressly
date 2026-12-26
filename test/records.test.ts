import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answerSchema } from "../src/answer.js";
import { pythonRecord, pythonTool } from "../src/pytools.js";
import { scanSource } from "../src/scan.js";

// Real output of pydantic and the OpenAI Agents SDK, saved by scripts/record-schemas.py.
const dir = new URL("./fixtures/pydantic/", import.meta.url);
const source = readFileSync(new URL("records.py", dir), "utf8");
type Schemas = Record<string, Record<string, unknown>>;
const saved = JSON.parse(readFileSync(new URL("records.json", dir), "utf8")) as { pydantic: string; agents: string; accepts: Schemas; asked: Schemas };
const files = (all: Record<string, string>, path: string) => ({ path, read: (p: string) => all[p] });
const plainFiles = files({}, "records.py");

describe(`dataclasses and TypedDicts match pydantic ${saved.pydantic}`, () => {
  for (const [name, schema] of Object.entries(saved.accepts)) {
    if (name === "Order") continue; // a Pydantic model, checked below as an answer
    it(name, () => expect(pythonRecord(source, name, "records.py", plainFiles)?.schema).toEqual(schema));
  }
});

describe(`as answers they match the OpenAI Agents SDK ${saved.agents}`, () => {
  for (const name of ["Address", "Filters", "PagedFilters", "Order", "Reply"]) {
    it(name, () => {
      const { accepts, asked } = answerSchema(source, name, "records.py", plainFiles);
      expect(accepts).toEqual(saved.accepts[name]);
      expect(asked).toMatchObject({ name, strict: true });
      expect(asked!.schema).toEqual(saved.asked[name]);
    });
  }

  it("a dataclass goes in a wrapper there, so it is refused with the way to write it", () => {
    expect(Object.keys(saved.asked.Line.properties as object)).toEqual(["response"]);
    expect(() => answerSchema(source, "Line", "records.py", plainFiles)).toThrow(/is a dataclass.*class Answer\(TypedDict\) with the one field "response: Line"/);
  });
});

describe("dataclasses and TypedDicts in an app", () => {
  it("a tool can take them as arguments, also from another file", () => {
    const app = "from agents import function_tool\nfrom .records import Line, Address\n\n@function_tool\ndef buy(line: Line, to: Address):\n    '''Buy it.'''\n";
    const tool = pythonTool(app, "buy", "app/tools.py", undefined, files({ "app/records.py": source }, "app/tools.py"))!;
    const { properties } = tool.input_schema as { properties: Schemas };
    expect(properties.to).toMatchObject({ description: "Where it goes.", properties: { street: { type: "string" } } });
    expect(Object.keys(properties.line.properties as object)).toEqual(["sku", "qty", "tags", "note", "price", "status"]);
  });

  it("are not tools themselves: LangChain reads a TypedDict tool by its own rules", () => {
    expect(() => pythonTool(source, "Address", "records.py")).toThrow(/neither a Pydantic model/);
  });

  it("refuses what it would have to guess", () => {
    const read = (code: string) => () => pythonRecord(code, "A", "a.py");
    expect(read("@dataclass\nclass A(Base):\n    x: int\n")).toThrow(/a parent class that isn't a dataclass/);
    expect(read("@dataclass(config=dict(extra='forbid'))\nclass A:\n    x: int\n")).toThrow(/@dataclass\(config=...\)/);
    expect(read("@dataclass\nclass A:\n    x: int = field(metadata={'description': 'd'})\n")).toThrow(/field\(metadata=...\)/);
    expect(read("class A(TypedDict):\n    __pydantic_config__ = ConfigDict(extra='forbid')\n    x: int\n")).toThrow(/__pydantic_config__/);
    expect(read("class A:\n    x: int\n")()).toBeUndefined();
  });

  it("scan lists a TypedDict an agent answers in, and says why a dataclass isn't", () => {
    const app = "class Out(TypedDict):\n    x: int\n\n@dataclass\nclass Data:\n    x: int\n\na = Agent(name='a', output_type=Out)\nb = Agent(name='b', output_type=Data)\n";
    const found = scanSource(app, "app.py").filter((p) => p.answer);
    expect(found.map((p) => [p.name, p.unreadable])).toEqual([["Out", undefined], ["Data", "a dataclass, which SDKs ask for in different ways"]]);
  });
});

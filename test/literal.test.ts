import { describe, expect, it } from "vitest";
import { extractData } from "../src/literal.js";

const python = `
import json

# the tools the support bot offers the model
TOOLS = [
    {
        "name": "get_order",
        "description": "Look up an order "
                       'by its number.',  # joined strings
        "input_schema": {
            "type": "object",
            "properties": {"order_id": {"type": "string"}, "limit": {"type": "integer", "maximum": 1_000}},
            "required": ["order_id"],
            "additionalProperties": False,
        },
    },
    {"name": "escalate", "description": """Hand the chat
to a human.""", "input_schema": {"type": "object", "properties": {}, "x": None, "y": True, "z": -1.5e2}},
]

SINGLE: dict = {"name": "a", "tags": ("x", "y"), "note": f"no {{code}} here"}
BUILT = [make_tool("x")]
FILLED = {"name": f"tool_{prefix}"}
SPREAD = [*make_tools()]

def build():
    TOOLS = []
`;

const ts = `
import { z } from "zod";

/* tools for the planner */
export const tools: Tool[] = [
  {
    name: 'search_flights',
    description: "Find flights " +
      "between two cities", // joined with +
    input_schema: { type: "object", properties: { from: { type: "string" } }, required: ["from"] },
  },
  { "name": "book", description: \`Book a seat\`, input_schema: { type: "object" as const, properties: {} satisfies Record<string, Schema>, }, } as Anthropic.Tool,
] as const;
const shorthand = [{ name, description: "x" }];
const templated = [{ name: \`tool_\${id}\` }];
`;

describe("reading data constants from code", () => {
  it("reads a Python list of tool dicts, with joined strings, comments, tuples, numbers and True/False/None", () => {
    const { value, line } = extractData(python, "TOOLS", "app/tools.py");
    expect(line).toBe(5);
    const tools = value as Record<string, any>[];
    expect(tools.map((t) => t.name)).toEqual(["get_order", "escalate"]);
    expect(tools[0].description).toBe("Look up an order by its number.");
    expect(tools[0].input_schema.properties.limit.maximum).toBe(1000);
    expect(tools[0].input_schema.additionalProperties).toBe(false);
    expect(tools[1].description).toBe("Hand the chat\nto a human.");
    expect(tools[1].input_schema).toMatchObject({ x: null, y: true, z: -150 });
    expect(extractData(python, "SINGLE", "t.py").value).toEqual({ name: "a", tags: ["x", "y"], note: "no {code} here" });
  });

  it("reads a JS/TS constant with bare keys, + joins, backticks, trailing commas, a type annotation, as const and satisfies", () => {
    const tools = extractData(ts, "tools", "lib/tools.ts").value as Record<string, any>[];
    expect(tools.map((t) => t.name)).toEqual(["search_flights", "book"]);
    expect(tools[0].description).toBe("Find flights between two cities");
    expect(tools[1].description).toBe("Book a seat");
    expect(tools[1].input_schema).toEqual({ type: "object", properties: {} });
  });

  it("refuses values built with code, naming the line and what it found", () => {
    expect(() => extractData(python, "BUILT", "t.py")).toThrow(/BUILT in t.py is built with code at line 22 \("make_tool" is a name, not a value/);
    expect(() => extractData(python, "FILLED", "t.py")).toThrow(/an f-string that fills in code/);
    expect(() => extractData(python, "SPREAD", "t.py")).toThrow(/items spread in from elsewhere/);
    expect(() => extractData(ts, "shorthand", "t.ts")).toThrow(/a shorthand key that names a variable/);
    expect(() => extractData(ts, "templated", "t.ts")).toThrow(/a template that fills in code/);
    expect(() => extractData(python, "MISSING", "t.py")).toThrow(/no top-level constant called MISSING/);
    expect(() => extractData("x = 1", "x", "t.md")).toThrow(/not Python or JS\/TS code/);
  });
});

describe("values imported from another file of the app", () => {
  const files: Record<string, string> = {
    "src/agent.ts": `import { tool } from "ai";
import { z } from "zod";
import { SearchInput, limits as LIMITS } from "./schemas.js";
import { weather } from "./tools";
import type { Thing } from "./types";

export const search = tool({
  description: "Search the docs",
  inputSchema: SearchInput.extend({ page: z.number().int() }),
});

export const tools = { search, weather };
export const settings = { limits: LIMITS };
export const broken = { thing: Missing };
`,
    "src/schemas.ts": `import { z } from "zod";
export const SearchInput = z.object({ query: z.string().describe("What to look for") });
export const limits = { max: 3 };
`,
    // an index file that passes everything on
    "src/tools/index.ts": `export * from "./other";
export * from "./weather";
`,
    "src/tools/other.ts": `export const unrelated = 1;
`,
    "src/tools/weather.ts": `import { tool } from "ai";
import { z } from "zod";
export const weather = tool({ description: "Get the weather", inputSchema: z.object({ city: z.string() }) });
`,
    "app/agent.py": `from .tools import search, weather
from app.text import DESCRIPTION

tools = [search, weather]
`,
    "app/tools/__init__.py": `from .search import search
from .weather import weather
`,
    "app/tools/search.py": `from langchain_core.tools import tool


@tool
def search(query: str) -> str:
    """Search the docs."""
    return ""
`,
    "app/tools/weather.py": `from langchain_core.tools import StructuredTool
from ..text import DESCRIPTION


def _weather(city: str) -> str:
    return ""


weather = StructuredTool.from_function(func=_weather, name="weather", description=DESCRIPTION)
`,
    "app/text.py": `DESCRIPTION = "Get the weather"
`,
  };
  const read = (p: string) => files[p.split("\\").join("/")];
  const data = (file: string, name: string) => extractData(files[file], name, file, { path: file, read }).value as Record<string, Record<string, unknown>>;

  it("reads a zod schema imported from ./schemas.js (the .ts file), with more calls on it", () => {
    expect(data("src/agent.ts", "search").input_schema).toMatchObject({
      type: "object",
      properties: { query: { type: "string", description: "What to look for" }, page: { type: "integer" } },
      required: ["query", "page"],
    });
  });

  it("reads a tool passed on by an index file with export *, and a renamed import", () => {
    const tools = data("src/agent.ts", "tools");
    expect(Object.keys(tools)).toEqual(["search", "weather"]);
    expect(tools.weather).toMatchObject({ description: "Get the weather", input_schema: { properties: { city: { type: "string" } } } });
    expect(data("src/agent.ts", "settings")).toEqual({ limits: { max: 3 } });
  });

  it("reads a Python tools list whose tools come from a package, and a description constant imported in turn", () => {
    const tools = data("app/agent.py", "tools") as unknown as Record<string, unknown>[];
    expect(tools.map((t) => [t.name, t.description])).toEqual([
      ["search", "Search the docs."],
      ["weather", "Get the weather"],
    ]);
  });

  it("never follows import type (a type, not a value), and only passes a name on when the file re-exports it", () => {
    const types = { ...files, "src/types.ts": `import type { SearchInput } from "./schemas";\nimport { weather } from "./tools";\nexport const x = { s: SearchInput };\n` };
    const readT = (p: string) => types[p as keyof typeof types];
    expect(() => extractData(types["src/types.ts"], "x", "src/types.ts", { path: "src/types.ts", read: readT })).toThrow(/"SearchInput" is imported from another file/);
    // weather is imported here, not passed on: the file has no weather of its own
    expect(() => extractData(types["src/types.ts"], "weather", "src/types.ts", { path: "src/types.ts", read: readT })).toThrow(/has no top-level constant called weather/);
  });

  it("still names a name that isn't imported from a file it can find", () => {
    expect(() => data("src/agent.ts", "broken")).toThrow(/broken in src\/agent.ts is built with code/);
    expect(() => extractData(files["src/agent.ts"], "search", "src/agent.ts", { path: "src/agent.ts", read: () => undefined })).toThrow(/"SearchInput" is imported from another file/);
  });
});

describe("path aliases from tsconfig.json (@/lib/x)", () => {
  const files: Record<string, string> = {
    "web/tsconfig.json": `{
  // comments and trailing commas are fine, as in tsconfig.json
  "compilerOptions": {
    "baseUrl": ".",
    /* the Next.js default */
    "paths": { "@/*": ["./*"], "#kinds": ["lib/kinds.ts"], },
  },
}`,
    "web/lib/kinds.ts": `export const artifactKinds = ["text", "code", "sheet"] as const;\n`,
    "web/lib/ai/tools/create.ts": `import { tool } from "ai";
import { z } from "zod";
import { artifactKinds } from "@/lib/kinds";
import { artifactKinds as again } from "#kinds";
import { something } from "some-package";

export const create = tool({ description: "Create a document", inputSchema: z.object({ kind: z.enum(artifactKinds), also: z.enum(again) }) });
export const broken = { s: something };
`,
  };
  const read = (p: string) => files[p.split("\\").join("/")];
  const at = (name: string) => extractData(files["web/lib/ai/tools/create.ts"], name, "web/lib/ai/tools/create.ts", { path: "web/lib/ai/tools/create.ts", read }).value as Record<string, Record<string, Record<string, unknown>>>;

  it("follows @/... and an exact alias through the nearest tsconfig.json's paths", () => {
    const props = at("create").input_schema.properties;
    expect(props.kind).toEqual({ type: "string", enum: ["text", "code", "sheet"] });
    expect(props.also).toEqual({ type: "string", enum: ["text", "code", "sheet"] });
  });

  it("leaves a package import refused by name", () => {
    expect(() => at("broken")).toThrow(/"something" is imported from another file/);
  });
});

describe("constants spread into others", () => {
  it("follows them in JS lists and objects, the later key winning", () => {
    const code = `import { shared } from "./shared";
const base = [{ name: "a" }];
const field = { type: "string", description: "Old" };
export const list = [...base, { name: "b" }, ...shared];
export const props = { ...field, description: "New", };
export const built = [...makeTools(), 1];
export const some = [...(on ? base : [])];
export const wrong = [...field];
`;
    const files: Record<string, string> = { "shared.ts": 'export const shared = [{ name: "c" }];' };
    const read = (name: string) => extractData(code, name, "t.ts", { path: "t.ts", read: (p) => files[p] }).value;
    expect(read("list")).toEqual([{ name: "a" }, { name: "b" }, { name: "c" }]);
    expect(read("props")).toEqual({ type: "string", description: "New" });
    expect(() => read("built")).toThrow(/items spread in from elsewhere/);
    expect(() => read("some")).toThrow(/items spread in from elsewhere/);
    expect(() => read("wrong")).toThrow(/"field" is spread into a list but isn't one/);
  });
  it("follows them in Python lists, tuples and dicts", () => {
    const code = `BASE = ["a", "b"]
FIELD = {"type": "string"}
NAMES = [*BASE, "c"]  # all
PAIR = (*BASE, "d")
PROPS = {**FIELD, "enum": [*NAMES]}
CALLED = [*names(), "a"]
`;
    const read = (name: string) => extractData(code, name, "t.py").value;
    expect(read("NAMES")).toEqual(["a", "b", "c"]);
    expect(read("PAIR")).toEqual(["a", "b", "d"]);
    expect(read("PROPS")).toEqual({ type: "string", enum: ["a", "b", "c"] });
    expect(() => read("CALLED")).toThrow(/items spread in from elsewhere/);
  });
});

it("says why a value goes on where it should end", () => {
  const read = (value: string, path = "t.ts") => () => extractData(path === "t.ts" ? `const T = [{ d: ${value} }];` : `T = [{"d": ${value}}]`, "T", path);
  expect(read('"Icons: " + Object.keys(x).join(", ")')).toThrow(/line 1 \(text joined to a value made by code: `\+ Object/);
  expect(read('"a" ? 1 : 2')).toThrow(/a value chosen when the app runs/);
  expect(read('"a" if x else "b"', "t.py")).toThrow(/a value chosen when the app runs/);
  expect(read('"a".trim()')).toThrow(/a value changed by a call/);
  expect(read('1 2')).toThrow(/expected , or }/);
});

describe("constants in the middle of a text", () => {
  it("are filled in: templates and + in JS", () => {
    const code = "const RULE = 'Absolute.';\nconst MAX = 50;\nexport const T = [`Path \\`p\\`. ${RULE} Max ${ MAX }\\n\\${x}`, 'At most ' + MAX + ' rows. ' + RULE, `n ${count()}`];\n";
    const at = (n: number) => code.replace(/, `n \$\{count\(\)\}`/, n ? "" : "$&");
    expect(extractData(at(1), "T", "t.ts").value).toEqual(["Path `p`. Absolute. Max 50\n${x}", "At most 50 rows. Absolute."]);
    expect(() => extractData(at(0), "T", "t.ts")).toThrow(/a template that fills in code/);
  });
  it("are filled in: f-strings and + in Python", () => {
    const code = `RULE = "Absolute."
MAX = 50  # rows
RATE = 1.0
OK = [f"Path {{p}}. {RULE} Max {MAX}\\n", "Rule: " + RULE, "a " + RULE + " b", RULE + " c"]
FLOAT = f"{RATE}"
SPEC = f"{MAX:>5}"
CALL = f"{len(RULE)}"
SUM = ["a" + MAX]
`;
    const read = (name: string) => () => extractData(code, name, "t.py").value;
    expect(read("OK")()).toEqual(["Path {p}. Absolute. Max 50\n", "Rule: Absolute.", "a Absolute. b", "Absolute. c"]);
    for (const name of ["FLOAT", "SPEC", "CALL"]) expect(read(name), name).toThrow(/an f-string that fills in code/);
    expect(read("SUM")).toThrow(/text joined to a value made by code/);
  });
});

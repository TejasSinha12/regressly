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
SPREAD = [*TOOLS]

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

import { describe, expect, it } from "vitest";
import { extractData } from "../src/literal.js";
import { pythonDefinition } from "../src/pytools.js";
import { parseSuite } from "../src/suite.js";

const agent = `from enum import Enum
from typing import Annotated, Literal, Optional
from langchain_core.tools import tool, InjectedToolArg
from langchain_core.runnables import RunnableConfig
from pydantic import BaseModel, ConfigDict, Field
from .models import Customer


class Units(str, Enum):
    CELSIUS = "c"
    FAHRENHEIT = "f"


@tool
def get_weather(city: str, units: Units = Units.CELSIUS, config: RunnableConfig = None) -> str:
    """Get the current weather for a city.

    Use it before planning anything outdoors.
    """
    return "sunny"


@tool("search_docs", parse_docstring=True)
def search(
    query: str,  # what the user typed
    limit: Annotated[int, Field(ge=1, le=10)] = 5,
    tags: Optional[list[str]] = None,
    user_id: Annotated[str, InjectedToolArg] = "",
) -> list[str]:
    """Search the help center.

    Args:
        query: What to look for.
        limit: How many results
            to return.

    Returns:
        Matching article ids.
    """
    return []


def helper(x: int) -> int:
    return x


class Address(BaseModel):
    street: str
    city: str = Field(description="City name")


class Base(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ticket_id: str


class CreateTicket(Base):
    """Open a support ticket."""

    title: str = Field(..., description="Short title", max_length=80)
    priority: Literal["low", "high"] = "low"
    address: Address | None = None
    labels: list[str] = Field(default_factory=list)
    reply_to: str = Field(alias="replyTo")
    kind: ClassVar[str] = "ticket"


class Lookup(BaseModel):
    customer: Customer


class Seen(BaseModel):
    when: datetime = Field(default_factory=datetime.now)
    at: str = make_default()


TOOLS = [get_weather, search, CreateTicket]
`;

const read = (name: string) => {
  const { value, line } = extractData(agent, name, "app/agent.py");
  return { value: JSON.parse(JSON.stringify(value)), line };
};

describe("Python tools in code", () => {
  it("reads a @tool function: name, whole docstring, typed parameters, defaults, Enum values; skips RunnableConfig", () => {
    const { value, line } = read("get_weather");
    expect(line).toBe(15);
    expect(value).toEqual({
      name: "get_weather",
      description: "Get the current weather for a city.\n\nUse it before planning anything outdoors.",
      input_schema: {
        type: "object",
        properties: {
          city: { type: "string" },
          units: { type: "string", enum: ["c", "f"], default: "c" },
        },
        required: ["city"],
      },
    });
  });

  it("reads @tool(name, parse_docstring=True): Args descriptions, Annotated limits, Optional, injected args left out", () => {
    const tool = read("search").value as Record<string, any>;
    expect(tool.name).toBe("search_docs");
    expect(tool.description).toBe("Search the help center.");
    expect(tool.input_schema.properties).toEqual({
      query: { type: "string", description: "What to look for." },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 10,
        default: 5,
        description: "How many results to return.",
      },
      tags: {
        anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }],
        default: null,
      },
    });
    expect(tool.input_schema.required).toEqual(["query"]);
  });

  it("reads a Pydantic model: docstring, Field, Literal, nested model, alias, parent fields, extra=forbid; skips ClassVar", () => {
    const tool = read("CreateTicket").value as Record<string, any>;
    expect(tool.name).toBe("CreateTicket");
    expect(tool.description).toBe("Open a support ticket.");
    const schema = tool.input_schema;
    expect(Object.keys(schema.properties)).toEqual(["ticket_id", "title", "priority", "address", "labels", "replyTo"]);
    expect(schema.properties.title).toEqual({
      type: "string",
      description: "Short title",
      maxLength: 80,
    });
    expect(schema.properties.priority).toEqual({
      enum: ["low", "high"],
      type: "string",
      default: "low",
    });
    expect(schema.properties.address.anyOf[0].properties.city).toEqual({
      type: "string",
      description: "City name",
    });
    expect(schema.properties.address.anyOf[1]).toEqual({ type: "null" });
    expect(schema.properties.labels).toEqual({
      type: "array",
      items: { type: "string" },
    });
    expect(schema.required).toEqual(["ticket_id", "title", "replyTo"]);
    expect(schema.additionalProperties).toBe(false);
  });

  it("reads a list of names that are tools and models in the same file", () => {
    const tools = read("TOOLS").value as Record<string, any>[];
    expect(tools.map((t) => t.name)).toEqual(["get_weather", "search_docs", "CreateTicket"]);
  });

  it("makes strict schemas for the OpenAI Agents SDK's @function_tool, skips its run context, reads Args", () => {
    const code = `@function_tool(name_override="fetch")
async def fetch_page(ctx: RunContextWrapper[Ctx], url: str, max_chars: int = 2000) -> str:
    """Fetch a web page.

    Args:
        url: The page to fetch.
    """
`;
    const tool = JSON.parse(JSON.stringify(extractData(code, "fetch_page", "tools.py").value));
    expect(tool).toEqual({
      name: "fetch",
      description: "Fetch a web page.",
      input_schema: {
        type: "object",
        properties: {
          url: { type: "string", description: "The page to fetch." },
          max_chars: { type: "integer", default: 2000 },
        },
        required: ["url", "max_chars"],
        additionalProperties: false,
      },
    });
  });

  it("makes nested objects strict too for the Agents SDK, and drops default None", () => {
    const code = `class Item(BaseModel):
    sku: str
    qty: int = 1


@function_tool
def order(items: list[Item], note: Optional[str] = None) -> str:
    """Place an order."""
`;
    const schema = (JSON.parse(JSON.stringify(extractData(code, "order", "tools.py").value)) as Record<string, any>).input_schema;
    expect(schema.properties.items.items).toEqual({
      type: "object",
      properties: { sku: { type: "string" }, qty: { type: "integer", default: 1 } },
      required: ["sku", "qty"],
      additionalProperties: false,
    });
    expect(schema.properties.note).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
    expect(schema.required).toEqual(["items", "note"]);
  });

  it("sends an Agents SDK tool's *args as a list field and **kwargs as an object field, and refuses **kwargs when strict", () => {
    const tool = (decorator: string, params: string) => () => extractData(`from agents import function_tool\n\n${decorator}\ndef search(${params}) -> str:\n    """Search."""\n    return ""\n`, "search", "a.py").value;
    expect(tool("@function_tool", "query: str, *tags: str")()).toMatchObject({
      input_schema: { properties: { tags: { type: "array", items: { type: "string" } } }, required: ["query", "tags"], additionalProperties: false },
    });
    expect(tool("@function_tool(strict_mode=False)", "query: str, **weights: float")()).toMatchObject({
      input_schema: { properties: { weights: { type: "object", additionalProperties: { type: "number" } } }, required: ["query"], additionalProperties: false },
    });
    expect(tool("@function_tool", "query: str, **options")).toThrow(/\*\*options in search, which the OpenAI Agents SDK refuses in strict mode/);
  });

  it("reads pydantic_function_tool() and convert_to_openai_tool() inside a tools list", () => {
    const code = `class Lookup(BaseModel):
    """Look up an order."""
    order_id: str
    note: Optional[str] = None


@tool
def search(query: str) -> str:
    """Search the help pages."""


TOOLS = [
    openai.pydantic_function_tool(Lookup, name="lookup_order", description="Find one order."),
    convert_to_openai_tool(search),
    convert_to_openai_tool(Lookup, strict=False),
]
`;
    const tools = JSON.parse(JSON.stringify(extractData(code, "TOOLS", "agent.py").value)) as Record<string, any>[];
    expect(tools[0]).toEqual({
      name: "lookup_order",
      description: "Find one order.",
      input_schema: {
        type: "object",
        description: "Look up an order.",
        properties: { order_id: { type: "string" }, note: { anyOf: [{ type: "string" }, { type: "null" }] } },
        required: ["order_id", "note"],
        additionalProperties: false,
      },
    });
    expect(tools[1].name).toBe("search");
    expect(tools[2].input_schema.required).toEqual(["order_id"]);
  });

  it("refuses wrapper calls it can't read, by name", () => {
    const read = (line: string) => () => extractData(`from .models import Order\n\n@tool\ndef search(q: str) -> str:\n    """Search."""\n\n${line}\n`, "TOOLS", "agent.py");
    expect(read("TOOLS = [pydantic_function_tool(search)]")).toThrow(/"search" isn't a Pydantic model in this file/);
    expect(read("TOOLS = [pydantic_function_tool(Order)]")).toThrow(/"Order" is imported from another file/);
    expect(read("TOOLS = [convert_to_openai_tool(search, strict=True)]")).toThrow(/strict=True, which regressly doesn't read yet/);
    expect(read("TOOLS = [convert_to_openai_tool(make_tool())]")).toThrow(/isn't a tool of this file/);
  });

  it("uses args_schema= when @tool gives one", () => {
    const code = `class Query(BaseModel):
    q: str


@tool(args_schema=Query)
def find(q: str) -> str:
    """Find things."""
`;
    expect((extractData(code, "find", "t.py").value as Record<string, any>).input_schema).toEqual({
      type: "object",
      properties: { q: { type: "string" } },
      required: ["q"],
    });
  });

  it("refuses what it can't read, naming the reason and line", () => {
    expect(() => read("Lookup")).toThrow(/Lookup in app\/agent.py is built with code at line 70 \("Customer" is imported from another file/);
    expect(() => read("Seen")).toThrow(/a default that is code/);
    expect(() => read("helper")).toThrow(/a function without @tool or @function_tool/);
    expect(() => read("Units")).toThrow(/neither a Pydantic model/);
    expect(() => extractData("class A(BaseModel):\n    x: str = Field(json_schema_extra={})\n", "A", "a.py")).toThrow(
      /Field\(json_schema_extra=...\), which regressly doesn't know/,
    );
  });

  it("tells scan which names are tools, classes or plain functions", () => {
    expect(pythonDefinition(agent, "search")).toBe("tool");
    expect(pythonDefinition(agent, "helper")).toBe("function");
    expect(pythonDefinition(agent, "CreateTicket")).toBe("class");
    expect(pythonDefinition(agent, "TOOLS")).toBeUndefined();
  });

  it("works in a test file: tools: { file: agent.py, name: [get_weather, CreateTicket] } with tool-call checks", () => {
    const yaml = `prompt: Weather in {{city}}?
tools: { file: ../app/agent.py, name: [get_weather, CreateTicket] }
cases:
  - vars: { city: Oslo }
    expect:
      - tool-call: { name: get_weather, args: { city: Oslo } }
`;
    const suite = parseSuite(yaml, "tests/weather.yaml", { read: () => agent });
    expect(suite.tools?.map((t) => t.name)).toEqual(["get_weather", "CreateTicket"]);
    expect(suite.tools?.[1].schema.additionalProperties).toBe(false);
  });
  it("reads a description kept in a constant, joined strings in brackets included (found on open_deep_research)", () => {
    const code = `SEARCH_DESCRIPTION = (
    "A search engine for current events. "
    "Use it for news."
)

@tool(description=SEARCH_DESCRIPTION)
async def web_search(queries: List[str], config: RunnableConfig = None) -> str:
    """Fetch and summarize search results."""
`;
    const tool = extractData(code, "web_search", "utils.py").value as Record<string, any>;
    expect(tool.description).toBe("A search engine for current events. Use it for news.");
    expect(tool.input_schema).toEqual({ type: "object", properties: { queries: { type: "array", items: { type: "string" } } }, required: ["queries"] });
    expect(extractData('ONE = ("a",)\n', "ONE", "a.py").value).toEqual(["a"]);
  });
  it("treats @tool imported from the Agents SDK like @function_tool, skips ToolContext, reads type aliases (found on openai-agents-python)", () => {
    const code = `from typing import Literal
from agents.decorators import tool
from agents.tool_context import ToolContext

Sku = Literal["desk-lamp", "usb-c-dock"]


@tool(needs_approval=True)
def get_inventory(ctx: ToolContext[Any], sku: Sku, warehouse: str = "main") -> int:
    """Return the units in stock for one SKU.

    Args:
        warehouse: Which warehouse to look in.
    """
`;
    const tool = JSON.parse(JSON.stringify(extractData(code, "get_inventory", "inventory.py").value));
    expect(tool).toEqual({
      name: "get_inventory",
      description: "Return the units in stock for one SKU.",
      input_schema: {
        type: "object",
        properties: {
          sku: { enum: ["desk-lamp", "usb-c-dock"], type: "string" },
          warehouse: { type: "string", default: "main", description: "Which warehouse to look in." },
        },
        required: ["sku", "warehouse"],
        additionalProperties: false,
      },
    });
    // the same function with LangChain's @tool: whole docstring, not strict
    const langchain = extractData(code.replace("from agents.decorators import tool", "from langchain_core.tools import tool"), "get_inventory", "inventory.py")
      .value as Record<string, any>;
    expect(langchain.description).toContain("Args:");
    expect(langchain.input_schema.required).toEqual(["sku"]);
    expect(langchain.input_schema.additionalProperties).toBeUndefined();
  });
});

describe("LangChain StructuredTool.from_function() and Tool()", () => {
  const app = `from langchain_core.tools import StructuredTool, Tool
from pydantic import BaseModel, Field
from .math import calculate


class RefundInput(BaseModel):
    order_id: str = Field(description="The order")


def lookup_stock(sku: str, warehouse: str = "main") -> str:
    """Look up stock for a SKU.

    Args:
        sku: The SKU.
    """


async def refund(order_id: str) -> str:
    """Refund an order."""


def undocumented(x: int) -> int:
    return x


def calc(expression: str) -> str:
    return ""


STOCK = StructuredTool.from_function(func=lookup_stock, return_direct=True)
`;
  const read = (line: string) => JSON.parse(JSON.stringify(extractData(`${app}\nT = ${line}\n`, "T", "agent.py").value));

  it("reads from_function() as @tool reads the function, with name=, description= and parse_docstring= on top", () => {
    expect(read("StructuredTool.from_function(func=lookup_stock)")).toEqual({
      name: "lookup_stock",
      description: "Look up stock for a SKU.\n\nArgs:\n    sku: The SKU.",
      input_schema: { type: "object", properties: { sku: { type: "string" }, warehouse: { type: "string", default: "main" } }, required: ["sku"] },
    });
    const named = read('StructuredTool.from_function(lookup_stock, None, "stock", "Stock levels", parse_docstring=True)');
    expect([named.name, named.description, named.input_schema.properties.sku]).toEqual(["stock", "Stock levels", { type: "string", description: "The SKU." }]);
    // an async function given as coroutine=, and args_schema= in place of the parameters
    const async = read("StructuredTool.from_function(coroutine=refund, args_schema=RefundInput)");
    expect([async.name, async.description, async.input_schema.properties]).toEqual(["refund", "Refund an order.", { order_id: { type: "string", description: "The order" } }]);
  });

  it("gives Tool() and Tool.from_function() LangChain's one text input, __arg1", () => {
    const input = { type: "object", properties: { __arg1: { title: "__arg1", type: "string" } }, required: ["__arg1"] };
    expect(read('Tool(name="calculator", func=calc, description="Do math")')).toEqual({ name: "calculator", description: "Do math", input_schema: input });
    expect(read('Tool.from_function(calculate, "calc", "Math")')).toEqual({ name: "calc", description: "Math", input_schema: input });
  });

  it("reads them inside a tools list", () => {
    const tools = JSON.parse(JSON.stringify(extractData(`${app}\nTOOLS = [STOCK, Tool("calculator", calc, "Do math")]\n`, "TOOLS", "agent.py").value));
    expect(tools.map((t: { name: string }) => t.name)).toEqual(["lookup_stock", "calculator"]);
  });

  it("refuses what it can't read, by name", () => {
    expect(() => read("StructuredTool.from_function(func=calculate)")).toThrow(/"calculate" is imported from another file/);
    expect(() => read("StructuredTool.from_function(func=undocumented)")).toThrow(/no docstring and no description=/);
    expect(() => read('StructuredTool.from_function(func=lookup_stock, args_schema={"type": "object"})')).toThrow(/args_schema that isn't a Pydantic model/);
    expect(() => read("StructuredTool.from_function(func=lookup_stock, infer_schema=False)")).toThrow(/infer_schema=False/);
    expect(() => read('Tool(name="calculator", func=calc)')).toThrow(/Tool\(\) with no description/);
  });
});

describe("LangChain tools written as a class (class X(BaseTool))", () => {
  const app = `from typing import Any, Optional, Type
from langchain_core.callbacks import CallbackManagerForToolRun
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, Field

DESCRIPTION = "Pull the text out of a resume"


class ResumeInput(BaseModel):
    """Not sent: the tool's description is."""

    path: str = Field(description="Where the PDF is")
    pages: int = 1


class ResumeExtractorTool(BaseTool):
    """Not sent either."""

    name: str = "resume_extractor"
    description: str = DESCRIPTION
    args_schema: Type[BaseModel] = ResumeInput
    return_direct: bool = False

    def _run(self, path: str, pages: int = 1) -> str:
        return ""


class SearchTool(BaseTool):
    name: str = "search"
    description: str = (
        "Search the docs. "
        "Use it first."
    )

    def _run(self, query: str, limit: int = 3, run_manager: Optional[CallbackManagerForToolRun] = None) -> str:
        """Not sent."""
        return ""

    async def _arun(self, other: str) -> str:
        return ""


class NarrowSearch(SearchTool):
    name: str = "narrow_search"


class Loose(BaseTool):
    name: str = "loose"
    description: str = "Anything goes"

    def _run(self, q, *args: Any, **kwargs: Any) -> str:
        return ""


class Raw(StructuredTool):
    name: str = "raw"
    description: str = "JSON Schema as written"
    args_schema: dict = {"type": "object", "properties": {"x": {"type": "string"}}, "required": ["x"]}

    def _run(self, x: str) -> str:
        return ""


class NoType(BaseTool):
    name = "no_type"
    description: str = "x"


class NoDescription(BaseTool):
    name: str = "no_description"

    def _run(self, q: str) -> str:
        return ""


class WithConfig(BaseTool):
    name: str = "with_config"
    description: str = "x"

    def _run(self, q: str, config: RunnableConfig) -> str:
        return ""
`;
  const read = (name: string) => JSON.parse(JSON.stringify(extractData(app, name, "tools.py").value));

  it("sends name, description and args_schema as LangChain does, not the class or model docstring", () => {
    expect(read("ResumeExtractorTool")).toEqual({
      name: "resume_extractor",
      description: "Pull the text out of a resume",
      input_schema: { type: "object", properties: { path: { type: "string", description: "Where the PDF is" }, pages: { type: "integer", default: 1 } }, required: ["path"] },
    });
    expect(read("Raw").input_schema).toEqual({ type: "object", properties: { x: { type: "string" } }, required: ["x"] });
  });

  it("builds the input from _run's parameters when there's no args_schema, leaving out run_manager", () => {
    const search = { type: "object", properties: { query: { type: "string" }, limit: { type: "integer", default: 3 } }, required: ["query"] };
    expect(read("SearchTool")).toEqual({ name: "search", description: "Search the docs. Use it first.", input_schema: search });
    // fields come from the parent tool class
    expect(read("NarrowSearch")).toEqual({ name: "narrow_search", description: "Search the docs. Use it first.", input_schema: search });
    expect(read("Loose").input_schema).toEqual({
      type: "object",
      properties: { q: {}, args: { type: "array", items: {}, default: null }, kwargs: { type: "object", additionalProperties: true, default: null } },
      required: ["q"],
    });
  });

  it("keeps a @tool function's *args and **kwargs as LangChain does, and refuses typed ones", () => {
    const src = (sig: string) => `from langchain_core.tools import tool\n\n\n@tool\ndef f(${sig}) -> str:\n    """Doc."""\n`;
    expect(JSON.parse(JSON.stringify(extractData(src("q: str, **options"), "f", "t.py").value)).input_schema.properties).toEqual({
      q: { type: "string" },
      options: { type: "object", additionalProperties: true, default: null },
    });
    expect(() => extractData(src("q: str, *rest: int"), "f", "t.py")).toThrow(/a typed \*rest in f/);
  });

  it("reads instances, with settings given to the instance on top, alone or in a tools list", () => {
    const line = (code: string) => JSON.parse(JSON.stringify(extractData(`${app}\nT = ${code}\n`, "T", "tools.py").value));
    expect(line("ResumeExtractorTool()")).toEqual(read("ResumeExtractorTool"));
    const renamed = line('SearchTool(name="docs", description="Docs only", return_direct=True)');
    expect([renamed.name, renamed.description, renamed.input_schema]).toEqual(["docs", "Docs only", read("SearchTool").input_schema]);
    expect(line("NoDescription(description=DESCRIPTION)").description).toBe("Pull the text out of a resume");
    expect(line("SearchTool(args_schema=ResumeInput)").input_schema.required).toEqual(["path"]);
    expect(line("[ResumeExtractorTool(), SearchTool()]").map((t: { name: string }) => t.name)).toEqual(["resume_extractor", "search"]);
    expect(() => line('SearchTool("docs")')).toThrow(/positional arguments/);
    // settings that don't change what the model sees are allowed, even when they're code
    expect(line("SearchTool(client=make_client(), return_direct=True)")).toEqual(read("SearchTool"));
  });

  it("refuses what LangChain or pydantic would refuse, or would send oddly, by name", () => {
    expect(() => read("NoType")).toThrow(/name = with no type/);
    expect(() => read("NoDescription")).toThrow(/no description \(LangChain refuses it\)/);
    expect(() => read("WithConfig")).toThrow(/RunnableConfig parameter in _run/);
    expect(() => extractData("class Plain:\n    x = 1\n", "Plain", "tools.py")).toThrow(/nor a LangChain tool/);
  });
});

describe("Pydantic models and Enums imported from another file of the app", () => {
  const files: Record<string, string> = {
    "app/tools.py": `from typing import Optional
from langchain_core.tools import BaseTool, tool
from pydantic import BaseModel
from .schemas import SearchInput, Units as Unit
from app.models import (
    Customer,  # a model from another folder
    Order,
)
from .loop import Loopy


@tool(args_schema=SearchInput)
def search(query: str, limit: int = 3) -> str:
    """Search the docs."""
    return ""


@tool
def weather(city: str, units: Unit = "c", buyer: Optional[Customer] = None) -> str:
    """Get the weather."""
    return ""


class OrderTool(BaseTool):
    name: str = "order"
    description: str = "Look up an order"
    args_schema: type[BaseModel] = Order

    def _run(self, id: str) -> str:
        return ""


class Lookup(BaseModel):
    """Find a customer."""

    who: Customer


@tool
def loopy(x: Loopy) -> str:
    """Never readable."""
    return ""
`,
    "app/schemas.py": `from enum import Enum
from pydantic import BaseModel, Field


class Units(str, Enum):
    """Temperature units."""

    C = "c"
    F = "f"


class SearchInput(BaseModel):
    query: str = Field(description="What to look for")
    limit: int = 3
`,
    // a package: __init__.py only passes the classes on
    "app/models/__init__.py": `from .customer import Customer
from .order import Order
`,
    "app/models/customer.py": `from pydantic import BaseModel


class Base(BaseModel):
    id: str


class Customer(Base):
    """A customer."""

    name: str
`,
    "app/models/order.py": `from ..schemas import SearchInput


class Order(SearchInput):
    id: str
`,
    "app/loop.py": `from .tools import Loopy
`,
  };
  const read = (p: string) => files[p.split("\\").join("/")];
  const at = (name: string) => extractData(files["app/tools.py"], name, "app/tools.py", { path: "app/tools.py", read }).value;

  it("reads an args_schema imported with a relative import", () => {
    expect(at("search")).toMatchObject({
      name: "search",
      input_schema: { type: "object", properties: { query: { description: "What to look for", type: "string" }, limit: { default: 3, type: "integer" } }, required: ["query"] },
    });
  });

  it("reads an imported Enum (renamed with as) and a model from a package, with its parent model from that package's own file", () => {
    const tool = at("weather") as { input_schema: { properties: Record<string, unknown> } };
    expect(tool.input_schema.properties.units).toEqual({ description: "Temperature units.", type: "string", enum: ["c", "f"], default: "c" });
    expect(tool.input_schema.properties.buyer).toMatchObject({
      anyOf: [{ type: "object", description: "A customer.", properties: { id: { type: "string" }, name: { type: "string" } }, required: ["id", "name"] }, { type: "null" }],
    });
  });

  it("reads a tool class's imported args_schema whose parent model is imported in turn", () => {
    expect(at("OrderTool")).toMatchObject({ name: "order", input_schema: { properties: { query: {}, limit: {}, id: { type: "string" } }, required: ["query", "id"] } });
  });

  it("reads a model whose field type is imported", () => {
    expect(at("Lookup")).toMatchObject({ name: "Lookup", input_schema: { properties: { who: { description: "A customer." } }, required: ["who"] } });
  });

  it("names the module when an import can't be found or goes in a circle", () => {
    expect(() => extractData(files["app/tools.py"], "search", "app/tools.py", { path: "app/tools.py", read: () => undefined })).toThrow(
      /"SearchInput"|args_schema that isn't a Pydantic model \(in this file or one it imports\)/,
    );
    expect(() => at("loopy")).toThrow(/Loopy/);
  });

  it("never reads a file outside the folder regressly runs in", () => {
    const asked: string[] = [];
    const source = "from ...outside import Secret\nfrom pydantic import BaseModel\n\nclass Ask(BaseModel):\n    s: Secret\n";
    expect(() => extractData(source, "Ask", "app/tools.py", { path: "app/tools.py", read: (p) => (asked.push(p), undefined) })).toThrow(/Secret/);
    expect(asked).toEqual([]);
  });

  it("works through a test file's tools: { file, name }", () => {
    const yaml = `model: echo
prompt: hi
tools: { file: ../app/tools.py, name: [search, OrderTool] }
cases:
  - name: a
    expect:
      - contains: hi
`;
    const suite = parseSuite(yaml, "regressly/t.yaml", { read: (p) => read(p) ?? (() => { throw new Error("missing " + p); })() });
    expect(suite.tools?.map((t) => t.name)).toEqual(["search", "order"]);
  });
});

describe("an app's own tool classes with what Claude's API takes", () => {
  const code = `from tools.base import BaseTool

SCHEMA = {"type": "object", "properties": {"q": {"type": "string"}}, "required": ["q"]}

class Folders(BaseTool):
    name = "folders"
    description = '''
    Creates folders.
    '''
    input_schema = {
        "type": "object",
        "properties": {"paths": {"type": "array", "items": {"type": "string"}, "description": "List of " "paths"}},
        "required": ["paths"],
    }

    def execute(self, **kwargs) -> str:
        name = "local"
        return name

class Search:
    name: str = "search"
    description = "Searches."
    input_schema = SCHEMA

class Built:
    description = f"Uses {MODEL}"
    name = "built"
    input_schema = {"type": "object"}

class Nameless:
    description = "x"
    input_schema = {"type": "object"}
`;
  it("reads name, description and input_schema as they are", () => {
    expect(JSON.parse(JSON.stringify(extractData(code, "Folders", "t.py").value))).toEqual({
      name: "folders",
      description: "\n    Creates folders.\n    ",
      input_schema: { type: "object", properties: { paths: { type: "array", items: { type: "string" }, description: "List of paths" } }, required: ["paths"] },
    });
    expect(extractData(code, "Search", "t.py")).toMatchObject({ value: { name: "search", input_schema: { required: ["q"] } }, line: 20 });
  });
  it("refuses one that is built with code or has no name", () => {
    expect(() => extractData(code, "Built", "t.py")).toThrow(/Built in t.py is built with code at line 26/);
    expect(() => extractData(code, "Nameless", "t.py")).toThrow("has an input_schema but no name written out in the class");
  });
});

// From the MCP Python SDK's own code (Tool.from_function and func_metadata)
describe("tools of an MCP server in Python", () => {
  const code = `from typing import Annotated
from mcp.server.fastmcp import FastMCP, Context
from pydantic import Field

mcp = FastMCP("Shop")

@mcp.tool(name="calculator", annotations=ToolAnnotations(readOnlyHint=True))
async def calc(a: float, b: Annotated[int, Field(description="Second", ge=1)] = 2, *, ctx: Context) -> str:
    """Does calculations.

    Args:
        a: First number
    """
    return ""

@mcp.tool()
def search(ctx: Context[ServerSession, None], q, page=1, tags: list[str] | None = None, db: Annotated[Db, Resolve(get_db)] = None):
    "Searches."

@mcp.tool(title="Given", description="Given.")
def given(ctx: Context | None = None) -> str:
    """Doc."""
`;
  const read = (name: string, from = code) => JSON.parse(JSON.stringify(extractData(from, name, "server.py").value));
  it("keeps the whole docstring and leaves out what the server fills in itself", () => {
    expect(read("calc")).toEqual({
      name: "calculator",
      description: "Does calculations.\n\nArgs:\n    a: First number",
      input_schema: { type: "object", properties: { a: { type: "number" }, b: { type: "integer", minimum: 1, default: 2, description: "Second" } }, required: ["a"] },
    });
    expect(read("given")).toEqual({ name: "given", description: "Given.", input_schema: { type: "object", properties: {} } });
  });
  it("sends a parameter with no type as text", () => {
    expect(read("search").input_schema).toEqual({
      type: "object",
      properties: { q: { type: "string" }, page: { type: "string", default: 1 }, tags: { anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }], default: null } },
      required: ["q"],
    });
  });
  it("does this only for an MCP server's tools", () => {
    const langchain = "from langchain_core.tools import tool\n\n@tool\ndef find(q):\n    \"\"\"Finds.\"\"\"\n";
    expect(read("find", langchain).input_schema.properties.q).toEqual({});
  });
});

describe("tools made inside a function in Python", () => {
  const code = `from langchain_core.tools import tool

def make(db):
    """Makes the tools."""
    other = 1

    @tool
    def search(query: str, limit: int = 5) -> str:
        """Search the shop.

        Newest first.
        """
        return f"{db}"

    @retry(3)
    @tool("save_note", parse_docstring=True)
    async def save(
        text: str,
    ) -> str:
        """Saves.

        Args:
            text: The note
        """

    @tool(note, description=note)
    def built(a: int):
        return a
    return [search, save]

class Kit:
    @tool
    def twice(self, a: int):
        "One."

    x = 1

class Other:
    @tool
    def twice(self, b: int):
        "Two."

    @tool
    def count(self, b: int):
        "Counts."

def search_all(q): return q
`;
  const read = (name: string) => JSON.parse(JSON.stringify(extractData(code, name, "t.py")));
  it("are read by their name, on the line they stand on", () => {
    expect(read("search")).toEqual({
      line: 8,
      value: { name: "search", description: "Search the shop.\n\nNewest first.", input_schema: { type: "object", properties: { query: { type: "string" }, limit: { type: "integer", default: 5 } }, required: ["query"] } },
    });
    expect(read("save")).toMatchObject({ line: 17, value: { name: "save_note", description: "Saves.", input_schema: { properties: { text: { type: "string", description: "The note" } }, required: ["text"] } } });
    expect(read("count").value.input_schema.properties).toEqual({ b: { type: "integer" } });
  });
  it("are refused when they depend on the function, or two have the name", () => {
    expect(() => read("built")).toThrow(/built with code at line 26/);
    expect(() => read("twice")).toThrow("t.py makes 2 tools called twice inside its functions");
  });
});

describe("f-strings in Python tools", () => {
  const code = `from langchain_core.tools import tool
from pydantic import BaseModel, Field

MAX = 20
UNIT = "rows"
RATE = 0.5

class Page(BaseModel):
    """A page."""
    size: int = Field(description=f"At most {MAX} {UNIT}, as {{n}}")

@tool(description=f"Reads up to {MAX} {UNIT}.")
def read(page: Page, n: Annotated[int, Field(description=f"Max {MAX}")] = 1): ...

@tool(description=f"Half: {RATE}")
def half(a: int): ...

def make(zone):
    @tool(description=f"In {zone}.")
    def local(a: int): ...
`;
  const read = (name: string) => JSON.parse(JSON.stringify(extractData(code, name, "t.py").value));
  it("are filled in with the file's constants", () => {
    expect(read("read")).toMatchObject({ description: "Reads up to 20 rows.", input_schema: { properties: { n: { description: "Max 20" } } } });
    expect(JSON.stringify(read("read"))).toContain("At most 20 rows, as {n}");
  });
  it("are refused when they fill in anything else", () => {
    expect(() => read("half")).toThrow(/line 15 \(an f-string that fills in code/);
    expect(() => read("local")).toThrow(/line 19 \(an f-string that fills in code/);
  });
});

# Testing the tools in your code

How regressly reads tool definitions from Python and JS/TS code, what it refuses, and how that was checked against
the real libraries. For the checks themselves (`tool-call`, `no-tool-call`), see
[Tool calls](test-files.md#tool-calls).

- [Pointing a test at your tools](#pointing-a-test-at-your-tools)
- [JavaScript and TypeScript: `tool()` and zod](#javascript-and-typescript-tool-and-zod)
- [LangChain JS tool classes](#langchain-js-tool-classes)
- [Python: `@tool`, `@function_tool` and Pydantic](#python-tool-function_tool-and-pydantic)
- [Python LangChain: `from_function()`, `Tool()` and tool classes](#python-langchain-from_function-tool-and-tool-classes)
- [OpenAI strict tools in Python](#openai-strict-tools-in-python)
- [What scan finds in real apps](#what-scan-finds-in-real-apps)

## Pointing a test at your tools

Most apps define their tools in code, not in a JSON file. When the list is a constant
written out in full, point at it by name, the same way as prompts:

```yaml
tools: { file: ../app/agent.py, name: TOOLS }                  # a list, one tool, or a request body with tools
tools: { file: ../lib/tools.ts, name: [searchTool, bookTool] } # one constant per tool
```

When the tools live in several files, list them; a list can also mix in tools written out in the test:

```yaml
tools:
  - { file: ../lib/tools/orders.ts, name: [getOrder, refund] }
  - { file: ../app/agent.py, name: TOOLS }
  - { name: escalate, description: Hand the chat over to a person }
```

Python (`True`, `None`, tuples, strings split over lines) and JS/TS (bare keys, `+` joins, trailing commas,
`as const`, `satisfies`) are read as data, and a name that is another constant in the same file is read in its
place. So is a name imported from another file of the app: JS/TS relative imports (`./schemas.js` finds
`schemas.ts`; index files with `export *` are followed), path aliases from tsconfig.json's `paths` (`@/lib/x`),
and Python's own modules (`from .schemas import X`, `from app.tools import search`, a package's `__init__.py`).
`import type` is never followed (it brings in a type, not a value), and nothing outside the folder regressly runs
in is read. A value that runs code, such as a function call or an f-string, is refused with its line number, and the
test needs a copy of the definitions instead.

## JavaScript and TypeScript: `tool()` and zod

Tools made with `tool()` and zod (Vercel AI SDK, OpenAI Agents SDK, LangChain JS) are read too. regressly takes
the name, description and zod input schema, turns the schema into the JSON Schema the model sees, and skips
`execute` and the rest of the code:

```ts
// lib/ai/tools/get-weather.ts (from vercel/ai-chatbot, shortened)
export const getWeather = tool({
  description: "Get the current weather at a location. You can provide either coordinates or a city name.",
  execute: async (input) => { /* ... */ },
  inputSchema: z.object({
    city: z.string().describe("City name (e.g., 'San Francisco', 'New York', 'London')").optional(),
    latitude: z.number().optional(),
    longitude: z.number().optional(),
  }),
});
```

```yaml
tools: { file: ../lib/ai/tools/get-weather.ts, name: getWeather }
cases:
  - name: weather in Paris
    vars: { question: What's the weather in Paris? }
    expect:
      - tool-call: { name: getWeather, args: { city: { icontains: paris } } }
```

A tool is named after its constant, or its key when `name:` points at a map of tools (`{ getWeather, search }`),
like the AI SDK does; a `name:` inside the call wins. An OpenAI Agents SDK tool (told apart by its
`import { tool } from "@openai/agents"`) is named as that SDK names it: its `name:` with spaces and dashes turned into
`_` (`"get-weather"` is sent as `get_weather`), or, with no `name:`, its `execute` function's name (`execute` for an
arrow function). A constant that is a function returning `tool(...)` (a tool that needs the session) works the same
way, and so does a zod schema kept in a constant, even with more calls on it (`sku.describe("SKU")`).

Nearly all of zod is known: texts with their rules (`min`, `regex`, `startsWith`) and formats (`email`, `uuidv4`,
`z.iso.datetime({ offset: true })`), numbers, `enum` and `literal` (an `enum` of TypeScript too), `array`, `tuple`, `record`,
`union` and `discriminatedUnion`, objects and what makes a new one of them (`extend`, `pick`, `omit`, `partial`, `required`,
`merge`, `catchall`), `optional`, `nullable`, `default` and `catch`. Anything else (`pipe`, `stringbool`, `templateLiteral`), or an
enum imported from a package, is refused by name, never guessed, so a test never offers the model a different tool
than the app does. Checks JSON Schema can't say (`refine`, `transform`) are left out; the model doesn't see them
either.

The schema is the one each library really sends, not just what zod would write:

| Library | What it sends | Checked against |
| --- | --- | --- |
| Vercel AI SDK `tool({ inputSchema })` | zod 4's input schema, with `additionalProperties: false` added to every object | real `ai` 7.1 + zod 4.6 output |
| LangChain JS `tool(fn, { schema })` and `new DynamicStructuredTool({ schema })` | zod 4's output schema made strict: a field with a `.default()` is required, every object is closed. A JSON Schema written out is sent as it is | real `@langchain/core` 1.5 + zod 4.6 output |
| LangChain JS `tool(fn, {...})` with parts left out, `new DynamicTool({...})` | no `schema`, or a `z.string()` one: one text field called `input`. `tool()` with no description sends the schema's description, or "`<name>` tool" | real `@langchain/core` 1.5 output |
| LangChain JS tool classes: `class X extends StructuredTool` / `Tool`, a `DynamicStructuredTool` subclass | the class's `schema` field, sent like `tool(fn, { schema })`; a `Tool` subclass takes one text field, `input`. No description field means none is sent | real `@langchain/core` 1.5 + zod 4.6 output |
| OpenAI Agents SDK `tool({ name, parameters })` | always strict. zod 4's schema with every field required and every object closed, when every optional field is also nullable; otherwise (a plain `.optional()`, a record, a loose object) the SDK's own converter for the whole tool: no limits, formats or defaults, integers as numbers, optional fields as `anyOf [field, null]` | real `@openai/agents` 0.25 + zod 4.6 output, both routes |
| OpenAI Agents SDK, plain JSON Schema `parameters` | strict unless `strict: false`: every object with properties closed and fully required, optional fields made nullable, limits kept. `oneOf`, `allOf` and other keywords the SDK refuses in strict mode are refused | real `@openai/agents` 0.25 output |

| Anthropic's SDK, `betaZodTool({ inputSchema })` and `betaTool({...})` | zod 4's output schema with every object closed; `betaTool()` sends its JSON Schema as it is | real `@anthropic-ai/sdk` 1.25 + zod 4.6 output |
| MCP server, `server.registerTool(name, { inputSchema })` and the older `server.tool(name, ...)` | what the server lists to a client. The tool is known by its name in the call | a real `@modelcontextprotocol/sdk` 1.32 server and client |
| Mastra `createTool({ id, inputSchema })` | like the AI SDK, and named after its key in the agent's `tools`. For OpenAI, Anthropic and Google models Mastra then moves limits such as `max(40)` into the description; regressly sends them as limits | a real `@mastra/core` 1.91 agent with a stand-in model |

A `createTool()` that isn't Mastra's is a function of the app's own. With JSON Schema written out it is read; with zod it is
refused, because only the app knows how it turns zod into JSON Schema.

Tools don't need a constant of their own. One made inside a function (`const search = tool({...})` in `makeTools(db)`)
is known by its variable, one given straight to a call (`api.registerTool(createTool({ name: "web_search", ... }))`) by
its name. Text filled in with constants (`` `At most ${MAX} results.` ``), spreads of constants (`...baseFields`), and
small functions that only return a schema (`pathArg("The file")`) are filled in.

The check lives in `test/fixtures/zod/`: a file of tools using every zod type and method regressly knows, and the
output the real libraries gave for it (saved by `scripts/zod-schemas.mjs`), and a list of single schemas with what zod and
four of the SDKs make of each (`rules.json`, saved by `scripts/zod-rules.mjs`). regressly's schemas are identical,
apart from the `$schema` line the libraries add. That check found and fixed real differences: integers get zod's
safe-integer range, string formats get zod's patterns, a union of plain types becomes a type list, `.partial({ a:
true })` makes only the fields it lists optional, and `z.date()` and `z.bigint()` are refused, because zod itself
can't write them as JSON Schema (so the app can't send that tool either).

On [OctagonAI/kalshi-trading-bot-cli](https://github.com/OctagonAI/kalshi-trading-bot-cli), whose tools are made
with `new DynamicStructuredTool({...})`, scan reads all 9 in the four files tried, and a test using three of them
from two files loads and runs:

```
  src/tools/kalshi/markets.ts:6  getMarkets  (1 tool: get_markets)
    tools: { file: ../src/tools/kalshi/markets.ts, name: getMarkets }
```

## LangChain JS tool classes

LangChain JS tools written as a class are read too. Point at the class, or at a constant or list holding an
instance:

```ts
export class LookupTool extends StructuredTool<typeof lookupSchema> {
  static lc_name() { return "LookupTool"; }
  override name = "lookup";
  description = "Look up a product. Returns stock and price.";
  schema = lookupSchema;                  // a zod schema or a JSON Schema in the file
  constructor(fields?: { client?: Db }) { super(); this.client = fields?.client ?? db; }
  async _call({ sku }) { ... }
}

export const tools = [new LookupTool({ client: db }), new CalculatorTool()];
```

The model sees the class's `name`, `description` and `schema` fields (TypeScript types and `override`/`readonly`
are fine), with what a parent tool class in the same file sets, and `this.description = "..."` in the constructor
on top. What `new LookupTool({...})` is given doesn't change the tool: LangChain sets the class's own fields after
the constructor's settings, so even a `name` given there is replaced (checked against real `@langchain/core`). A
`Tool` subclass takes one text field, `input`; a `DynamicStructuredTool` subclass is read from what its constructor
passes to `super({...})`. Refused by name: a constructor that sets `this.name` (or `description`, `schema`) from
code, a getter for one of them, a `StructuredTool` with no `schema` or a schema that isn't an object, and a parent
class imported from another file.

On eight tool files of [langchain-ai/langchainjs](https://github.com/langchain-ai/langchainjs) (file read/write,
JSON, HTTP requests, SQL, web browser, vector store, Tavily search), `regressly scan` reads 11 of the 13 tool classes.
The two it names are `TavilySearch` and `VectorStoreQATool`, whose constructors set `this.name` from the settings
they are given, so the name depends on how the app makes them:

```
  sql.ts:22  QuerySqlTool  (1 tool: query-sql)
    tools: { file: ../sql.ts, name: QuerySqlTool }

2 tool lists are built with code regressly can't read, so a test needs a copy in its tools: list:

  tavily-search.ts:312  TavilySearch: built with code (TavilySearch's constructor sets this.name from code)
```

On openai/openai-agents-js's `examples` folder, `regressly scan` reads 71 tool lists and names 6 it can't, with the reason
(three are built with `toolNamespace(...)`, two use a schema that `schemas.ts` builds with
`toStandardJsonSchema(...)`, one uses valibot). The tool
`get_inventory` there keeps its zod schema in a constant built from another one (`sku.describe(...)`), and
`docs/tools/nonStrictSchemaTools.ts` has a tool with no name and plain JSON Schema, sent as `execute`:

```
  tools/programmatic-tool-calling.ts:44  getInventory  (1 tool: get_inventory)
    tools: { file: ../tools/programmatic-tool-calling.ts, name: getInventory }

  docs/tools/nonStrictSchemaTools.ts:7  looseTool  (1 tool: execute)
    tools: { file: ../docs/tools/nonStrictSchemaTools.ts, name: looseTool }
```

## Python: `@tool`, `@function_tool` and Pydantic

Python tools are read from the code the same way: a function marked `@tool` (LangChain) or `@function_tool` /
`@tool` from the OpenAI Agents SDK, and Pydantic models the app gives the model as tools (`bind_tools([...])`,
`pydantic_function_tool(...)`). The type hints, `Field(...)`, `Annotated[...]` and the docstring become the JSON
Schema the framework would send, and parameters the framework fills in (`RunnableConfig`, `InjectedToolArg`,
`RunContextWrapper`, `ToolContext`) are left out:

```python
# src/open_deep_research/state.py (from langchain-ai/open_deep_research)
class ConductResearch(BaseModel):
    """Call this tool to conduct research on a specific topic."""
    research_topic: str = Field(
        description="The topic to research. Should be a single topic, and should be described in high detail (at least a paragraph).",
    )
```

```yaml
tools: { file: ../src/open_deep_research/state.py, name: [ConductResearch, ResearchComplete] }
cases:
  - name: delegates a broad question
    vars: { question: Compare the battery chemistries used in 2026 electric cars. }
    expect:
      - tool-call: { name: ConductResearch, args: { research_topic: { icontains: battery } } }
```

Known types are `str`, `int`, `float`, `bool`, `list[...]`, `dict[...]`, `set`, `tuple`, `Optional` and unions,
`Literal`, `datetime`/`date`/`UUID`, Enum classes, type aliases and other models in the same file. So are pydantic's own
types (`PositiveInt`, `EmailStr`, `HttpUrl`, `Decimal`, `Path`, `JsonValue` and about 50 more) and limits, however they are
written: `Field(ge=1)`, `conint(ge=1)`, `Annotated[int, Ge(1)]`, `StringConstraints(...)`. A choice of models with `Field(discriminator="kind")` is read too. `ClassVar` fields are left out,
and validators and serializers are passed over, as pydantic does in the schema it sends. Like the
LangChain and Agents SDK readers, `@tool(parse_docstring=True)` and the Agents SDK take each parameter's
description from the docstring's `Args:` section, and the Agents SDK's schemas are strict (every field required,
nothing else allowed). A model or Enum imported from another file of the app is read
there (relative and absolute imports, `as`, a package's `__init__.py`; checked against real langchain-core 1.9.6 in
[test/fixtures/langchain/app](../test/fixtures/langchain/app)). A type from a package regressly doesn't know, or a
default made by calling code, is refused by name.
Two small differences from pydantic's own output: nested models are written in place instead of `$defs`/`$ref`, and
the `title` labels pydantic adds are left out. Apart from those, the schemas are tested against real pydantic 2.12
output for models that use every type above ([test/fixtures/pydantic](../test/fixtures/pydantic); rerun
`scripts/pydantic-schemas.py` with another pydantic version to check it), and the types and limits field by field against
2.14 (`types.json`, from `scripts/pydantic-types.py`).

The Agents SDK's `@function_tool` is checked the same way, against real `openai-agents` 0.28 output
([test/fixtures/agents](../test/fixtures/agents), saved by `scripts/agents-schemas.py`): docstring `Args:`,
`name_override=` / `description_override=`, a run context left out, a Pydantic model as a parameter, and
`strict_mode=False`. A function's `*args` is sent as a list field (`*tags: str` as a list of strings). `**kwargs`
is refused in a strict tool, because the SDK itself refuses it when the app makes the tool; with
`strict_mode=False` it is sent as an object field.

## Python LangChain: `from_function()`, `Tool()` and tool classes

LangChain tools made with a call are read too. `StructuredTool.from_function(func=lookup_stock)` is read like
`@tool` on `lookup_stock` (its name, docstring and parameters), with `name=`, `description=`, `args_schema=` (a
Pydantic model in the file) and `parse_docstring=` on top; `coroutine=` works for an async function. `Tool(name=...,
func=..., description=...)` and `Tool.from_function(...)` always take one text input, which LangChain calls
`__arg1`. Point at the constant, or at a list holding it. A function imported from another file, or one with no
docstring and no `description=` (LangChain refuses it), is refused by name. A function's `*args` and `**kwargs`
are sent as LangChain sends them, as an optional list and object.

So are LangChain tools written as a class. Point at the class, or at a constant or list holding an instance:

```python
class ResumeExtractorTool(BaseTool):
    name: str = "resume_extractor"
    description: str = "Pull the text out of a resume"
    args_schema: Type[BaseModel] = ResumeInput      # left out: _run's parameters are the input

    def _run(self, path: str, run_manager: Optional[CallbackManagerForToolRun] = None) -> str: ...

TOOLS = [ResumeExtractorTool(), SearchTool(name="docs_search")]
```

The model sees `name`, `description` and `args_schema` (a Pydantic model in the file, or a JSON Schema written out),
with fields from a parent tool class in the same file and settings given to the instance on top. With no
`args_schema`, LangChain builds the input from `_run`'s parameters (leaving out `run_manager`, `callbacks` and
injected arguments; `*args` and `**kwargs` become an optional list and object), and so does regressly. The class's
and `_run`'s docstrings are not sent. Refused by name: a field written without a type (`name = "x"`, which pydantic
refuses), a missing `name` or `description` (LangChain refuses it), and a `config: RunnableConfig` parameter in
`_run` with no `args_schema` (LangChain would send the whole RunnableConfig to the model as a field). A parent
class imported from another file is not read, so a `name` or `args_schema` set there is missed.

On six tool files of [langchain-ai/langchain-community](https://github.com/langchain-ai/langchain-community)
(DuckDuckGo, Wikipedia, Tavily, file read/write, shell), `regressly scan` reads 7 of the 8 tool classes; the shell
tool's description is an f-string built with code:

```
  ddg_search_tool.py:77  DuckDuckGoSearchResults  (1 tool: duckduckgo_results_json)
    tools: { file: ../ddg_search_tool.py, name: DuckDuckGoSearchResults }

  file_management_write.py:24  WriteFileTool  (1 tool: write_file)
    tools: { file: ../file_management_write.py, name: WriteFileTool }
```

These Python LangChain tools (`@tool` with every option above, a bound Pydantic model, `from_function()`, `Tool()`,
and tool classes and their instances) are tested against what real langchain-core 1.9 sends from `bind_tools()`: 22
tools, identical ([test/fixtures/langchain](../test/fixtures/langchain); rerun `scripts/langchain-schemas.py` in a
virtualenv with another langchain-core to check it).

## OpenAI strict tools in Python

A tools list may wrap its tools in the call that sends them:

```python
TOOLS = [
    openai.pydantic_function_tool(Lookup, name="lookup_order"),   # strict, as openai-python sends it
    convert_to_openai_tool(search_help),                          # LangChain: same as bind_tools([search_help])
]
```

Point the test at `TOOLS` and it gets the strict schema `pydantic_function_tool()` makes (every field required,
no other keys, `default: None` dropped), tested against openai-python 2.21's real output. scan points at the list,
not at the model alone, for this reason. `convert_to_openai_tool(..., strict=True)` is refused for now.

When the app makes that call inside the request instead (`tools=[openai.pydantic_function_tool(Query)]`), point at
the model and add `strict: true`. scan does this for you. On
[openai/openai-python](https://github.com/openai/openai-python)'s `examples` folder:

```
  examples/parsing_tools.py:51  Query  (1 tool: Query)
    tools: { file: ../examples/parsing_tools.py, name: Query, strict: true }
```

The schema regressly sends for that `Query` (four Enums, a nested model, a union) is the same as the one
openai-python 2.21 makes from it. `strict: true` works on JSON tool files too.

On open_deep_research, scan finds the Pydantic tools in `state.py` even though they are given to the model in
another file, and reads all four tools:

```
Found 4 tool lists the app gives the model:

  src/open_deep_research/state.py:15  ConductResearch  (1 tool: ConductResearch)
    tools: { file: ../src/open_deep_research/state.py, name: ConductResearch }

  src/open_deep_research/state.py:21  ResearchComplete  (1 tool: ResearchComplete)
    tools: { file: ../src/open_deep_research/state.py, name: ResearchComplete }

  src/open_deep_research/utils.py:44  tavily_search  (1 tool: tavily_search)
    tools: { file: ../src/open_deep_research/utils.py, name: tavily_search }

  src/open_deep_research/utils.py:220  think_tool  (1 tool: think_tool)
    tools: { file: ../src/open_deep_research/utils.py, name: think_tool }
```

On [openai/openai-agents-python](https://github.com/openai/openai-agents-python)'s `examples` folder scan reads 79
tools and tool lists, and names 2 it can't read: they are built by calling a function (`tool_namespace(...)`), so a
test needs a copy of those.

A small agent with two `@tool` functions and a Pydantic tool, and a test pointing at them, is in
[examples/python-tools](../examples/python-tools).

## Answers described with Pydantic or zod

The same readers work for the answer: `output-schema: { file: ../app/models.py, name: Ticket }` and
`json-schema: { file: ../app/models.py, name: Ticket }`. What Pydantic and zod features are read is the same as for tools
above. Checked against openai-python 3.76, anthropic 2.25, openai-node 7.82 and @anthropic-ai/sdk 1.25 (saved output in
`test/fixtures/answers`). Differences left on purpose or known:

- Pydantic's `title` labels are left out, and nested models are written in place instead of as `$ref`.
- For Claude, a field typed with an Enum class or a model that has a default gets `{default: ...}` in its description,
  which the SDK leaves out.
- The name sent to OpenAI is the model's name in the code. If your app gives `zodResponseFormat` another name, paste the
  whole `response_format` instead when that matters.
- A model that holds itself, such as a comment with a list of replies, is read too (Pydantic, TypedDict or dataclass) and
  sent with `$defs` and `$ref` as the SDKs do. Checked against pydantic 2.14, openai-python 3.76, anthropic 2.25 and
  openai-agents 0.30 (`test/fixtures/pydantic/trees.json`). As a tool's input it is still refused by name, and so is a
  zod schema that holds itself.

**Dataclasses and TypedDicts.** Both are read as the type of a tool's parameter or of a field in a Pydantic model, and a
TypedDict also as the answer itself, as the OpenAI Agents SDK takes it (`output_type=Ticket`). `NotRequired`,
`total=False`, `field(default=..., default_factory=...)`, `KW_ONLY` and pydantic's own `@dataclass` with `Field(...)` work.
Checked against pydantic 2.14 and openai-agents 0.30 (`test/fixtures/pydantic/records.json`).

A dataclass as the whole answer is refused, because the Agents SDK puts it in `{"response": ...}` and other libraries
don't. For the Agents SDK, write that wrapper in the app and point the test at it:

```python
class Answer(TypedDict):
    response: Ticket      # the dataclass given as output_type
```

## What scan finds in real apps

`regressly scan` lists all of these. On [vercel/ai-chatbot](https://github.com/vercel/ai-chatbot)'s `lib/ai/tools`
it reads all 5 tools. `createDocument`'s enum, `z.enum(artifactKinds)`, comes from `@/lib/artifacts/server`, which
regressly finds through the `"@/*"` path in the app's tsconfig.json:

```
Found 5 tool lists the app gives the model:

  lib/ai/tools/create-document.ts:17  createDocument  (1 tool: createDocument)
    tools: { file: ../lib/ai/tools/create-document.ts, name: createDocument }

  lib/ai/tools/edit-document.ts:12  editDocument  (1 tool: editDocument)
    tools: { file: ../lib/ai/tools/edit-document.ts, name: editDocument }

  lib/ai/tools/get-weather.ts:32  getWeather  (1 tool: getWeather)
    tools: { file: ../lib/ai/tools/get-weather.ts, name: getWeather }

  lib/ai/tools/request-suggestions.ts:16  requestSuggestions  (1 tool: requestSuggestions)
    tools: { file: ../lib/ai/tools/request-suggestions.ts, name: requestSuggestions }

  lib/ai/tools/update-document.ts:14  updateDocument  (1 tool: updateDocument)
    tools: { file: ../lib/ai/tools/update-document.ts, name: updateDocument }
```

On [anthropics/claude-quickstarts](https://github.com/anthropics/claude-quickstarts)
scan reads 10 tool lists (`vizTools` keeps a `handler` function next to each definition, which is skipped; the six tools
of the Cloudflare worker are made with Anthropic's `betaZodTool()`) and names 1 built with code. Four of them:

```
  agents/tools/calculator_mcp.py:13  calculator  (1 tool: calculator)
    tools: { file: ../agents/tools/calculator_mcp.py, name: calculator }

  financial-data-analyst/app/api/finance/route.ts:27  tools  (1 tool: generate_graph_data)
    tools: { file: ../financial-data-analyst/app/api/finance/route.ts, name: tools }

  managed-agents/copilot-kit-ag-ui/server/src/vizTools.ts:15  vizTools  (4 tools: show_payoff_timeline, show_growth_projection, show_budget_breakdown, show_comparison)
    tools: { file: ../managed-agents/copilot-kit-ag-ui/server/src/vizTools.ts, name: vizTools }

  managed-agents/self-hosted-sandboxes/cloudflare-worker/src/tools.ts:35  read  (1 tool: read)
    tools: { file: ../managed-agents/self-hosted-sandboxes/cloudflare-worker/src/tools.ts, name: read }

1 tool list is built with code regressly can't read, so a test needs a copy in its tools: list:

  computer-use-best-practices/dev_ui/tool_panel/server.py:26  _tools: built with code ("build_tools" is a name, not a value)
```

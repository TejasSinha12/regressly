"""Write what real LangChain sends for the tools in test/fixtures/langchain/tools.py.

test/langchain-real.test.ts compares regressly's tools with this file, so regressly's reading of LangChain's
@tool functions, Pydantic models, StructuredTool.from_function(), Tool(), and tool classes (class X(BaseTool)) and
their instances is checked against real langchain-core output, not against its docs. CI has no LangChain, so the output is saved. In a scratch virtualenv:

    python3 -m venv /tmp/lc && /tmp/lc/bin/pip install langchain-core
    /tmp/lc/bin/python scripts/langchain-schemas.py > test/fixtures/langchain/tools.json
    /tmp/lc/bin/python scripts/langchain-schemas.py app > test/fixtures/langchain/app.json

With `app`, it reads test/fixtures/langchain/app/tools.py instead, a package whose tools use Pydantic models and
Enums imported from other files of it (relative imports, an absolute one, a package __init__.py, `as`).

convert_to_openai_tool() is what bind_tools() calls on every tool. Nested models come back written in place, as
regressly writes them, and the `title` labels pydantic adds are left out (regressly leaves them out too); Tool()'s
own `__arg1` title is kept, since LangChain writes that one itself.
"""

import importlib.util
import json
import pathlib
import sys

import langchain_core
import pydantic
from langchain_core.tools import BaseTool
from langchain_core.utils.function_calling import convert_to_openai_tool

fixtures = pathlib.Path(__file__).resolve().parent.parent / "test" / "fixtures" / "langchain"
if sys.argv[1:] == ["app"]:
    sys.path.insert(0, str(fixtures))
    tools = importlib.import_module("app.tools")
    own = "app.tools"
else:
    spec = importlib.util.spec_from_file_location("lctools", fixtures / "tools.py")
    tools = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tools)
    own = "lctools"


def untitled(schema, keep=False):
    if isinstance(schema, dict):
        return {k: untitled(v, k == "__arg1") for k, v in schema.items() if keep or k != "title" or not isinstance(v, str)}
    if isinstance(schema, list):
        return [untitled(x) for x in schema]
    return schema


sent = {}
for name, value in vars(tools).items():
    is_model = isinstance(value, type) and issubclass(value, pydantic.BaseModel) and value.__module__ == own
    # models are tools only when given to bind_tools(); HandOff is the one the fixture sends that way
    # a tool class of the file is sent as an instance made with no settings: SearchTool()
    is_tool_class = isinstance(value, type) and issubclass(value, BaseTool) and value.__module__ == own and name != "Typeless"
    if isinstance(value, BaseTool) or (is_model and name == "HandOff") or is_tool_class:
        function = convert_to_openai_tool(value() if is_tool_class else value)["function"]
        sent[name] = {"name": function["name"], "description": function.get("description"), "input_schema": untitled(function["parameters"])}

print(json.dumps({"langchain-core": langchain_core.__version__, "pydantic": pydantic.VERSION, "tools": sent}, indent=2))

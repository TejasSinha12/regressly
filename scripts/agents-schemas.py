"""Write what the real OpenAI Agents SDK sends for the function tools in test/fixtures/agents/tools.py.

test/agents-real.test.ts compares regressly's tools with this file, so regressly's reading of @function_tool
functions (docstring Args:, overrides, a run context, Pydantic parameters, *args/**kwargs, strict_mode=False) is
checked against real SDK output, not against its docs. CI has no Agents SDK, so the output is saved. In a scratch
virtualenv:

    python3 -m venv /tmp/oa && /tmp/oa/bin/pip install openai-agents
    /tmp/oa/bin/python scripts/agents-schemas.py > test/fixtures/agents/tools.json

params_json_schema is what the SDK puts in the request. Nested models come back written in place, as regressly
writes them, and the `title` labels pydantic adds are left out (regressly leaves them out too).
"""

import importlib.metadata
import importlib.util
import json
import pathlib

import pydantic
from agents import FunctionTool

path = pathlib.Path(__file__).resolve().parent.parent / "test" / "fixtures" / "agents" / "tools.py"
spec = importlib.util.spec_from_file_location("oatools", path)
tools = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tools)


def untitled(schema):
    if isinstance(schema, dict):
        return {k: untitled(v) for k, v in schema.items() if k != "title" or not isinstance(v, str)}
    if isinstance(schema, list):
        return [untitled(x) for x in schema]
    return schema


def inline(schema, defs=None):
    """Write $ref'd models in place, as regressly does."""
    if defs is None:
        defs = schema.get("$defs", {})
    if isinstance(schema, dict):
        if "$ref" in schema:
            return inline(defs[schema["$ref"].split("/")[-1]], defs)
        return {k: inline(v, defs) for k, v in schema.items() if k != "$defs"}
    if isinstance(schema, list):
        return [inline(x, defs) for x in schema]
    return schema


sent = {}
for name, value in vars(tools).items():
    if isinstance(value, FunctionTool):
        sent[name] = {"name": value.name, "description": value.description or None, "input_schema": untitled(inline(value.params_json_schema))}

print(json.dumps({"openai-agents": importlib.metadata.version("openai-agents"), "pydantic": pydantic.VERSION, "tools": sent}, indent=2))

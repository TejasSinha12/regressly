"""Write the schemas pydantic, openai-python, anthropic and the OpenAI Agents SDK make for models that hold themselves.

test/trees.test.ts compares regressly's answer schemas with this file. CI has none of them, so the output is saved:

    pip install pydantic openai anthropic openai-agents
    python3 scripts/tree-schemas.py > test/fixtures/pydantic/trees.json

Only pydantic's `title` labels are removed. Where a library can't make the schema at all, its error is saved.
"""

import importlib.util
import inspect
import json
import pathlib
import sys
from importlib.metadata import version

import anthropic
from agents import AgentOutputSchema
from openai.lib._parsing._completions import type_to_response_format_param
from pydantic import BaseModel, TypeAdapter

path = pathlib.Path(__file__).resolve().parent.parent / "test" / "fixtures" / "pydantic" / "trees.py"
spec = importlib.util.spec_from_file_location("trees", path)
trees = importlib.util.module_from_spec(spec)
sys.modules["trees"] = trees
spec.loader.exec_module(trees)


def untitled(schema, names=False):
    if isinstance(schema, list):
        return [untitled(x) for x in schema]
    if not isinstance(schema, dict):
        return schema
    return {k: untitled(v, k in ("properties", "$defs") and not names) for k, v in schema.items() if names or k != "title"}


def attempt(make):
    try:
        return untitled(make())
    except Exception as error:
        return {"error": type(error).__name__}


saved = {"accepts": {}, "openai": {}, "claude": {}, "agents": {}}
for name, cls in vars(trees).items():
    if not inspect.isclass(cls) or cls.__module__ != "trees":
        continue
    saved["accepts"][name] = attempt(lambda: TypeAdapter(cls).json_schema())
    saved["agents"][name] = attempt(lambda: AgentOutputSchema(cls).json_schema())
    if issubclass(cls, BaseModel):
        saved["openai"][name] = attempt(lambda: type_to_response_format_param(cls)["json_schema"]["schema"])
        saved["claude"][name] = attempt(lambda: anthropic.transform_schema(cls))

print(json.dumps({**{p: version(p) for p in ("pydantic", "openai-agents")}, "openai_sdk": version("openai"), "anthropic": version("anthropic"), **saved}, indent=2, sort_keys=True))

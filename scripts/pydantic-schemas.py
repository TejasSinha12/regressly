"""Write the JSON Schema pydantic itself makes for the models in test/fixtures/pydantic/models.py.

test/pytools.test.ts compares regressly's schemas with this file, so regressly's Python tool reader is checked
against real pydantic output, not against what its docs say. CI has no pydantic, so the output is saved:

    pip install pydantic openai
    python3 scripts/pydantic-schemas.py > test/fixtures/pydantic/schemas.json

Two known, deliberate differences are removed before saving, as regressly leaves them out too: the `title` labels
pydantic adds, and $defs/$ref (nested models are written in place; a field's own description wins, as with $ref).
"""

import importlib.util
import inspect
import json
import pathlib

import openai
import pydantic
from pydantic import BaseModel

path = pathlib.Path(__file__).resolve().parent.parent / "test" / "fixtures" / "pydantic" / "models.py"
spec = importlib.util.spec_from_file_location("models", path)
models = importlib.util.module_from_spec(spec)
spec.loader.exec_module(models)


def inline(schema, defs):
    if isinstance(schema, dict):
        if "$ref" in schema:
            target = defs[schema["$ref"].split("/")[-1]]
            rest = {k: v for k, v in schema.items() if k != "$ref"}
            return inline({**target, **rest}, defs)
        return {k: inline(v, defs) for k, v in schema.items() if k not in ("title", "$defs")}
    if isinstance(schema, list):
        return [inline(x, defs) for x in schema]
    return schema


schemas = {}
strict = {}
for name, cls in vars(models).items():
    if inspect.isclass(cls) and issubclass(cls, BaseModel) and cls is not BaseModel and cls.__module__ == "models":
        raw = cls.model_json_schema()
        schemas[name] = inline(raw, raw.get("$defs", {}))
        # what openai-python's pydantic_function_tool() sends: a strict schema
        tool = openai.pydantic_function_tool(cls)["function"]
        tool["parameters"] = inline(tool["parameters"], tool["parameters"].get("$defs", {}))
        strict[name] = tool

print(json.dumps({"pydantic": pydantic.VERSION, "openai": openai.VERSION, "schemas": schemas, "pydantic_function_tool": strict}, indent=2, sort_keys=True))

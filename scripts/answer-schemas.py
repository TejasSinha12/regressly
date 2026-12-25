"""Write the schemas openai-python and anthropic send for a Pydantic model that describes the answer.

test/answer.test.ts compares regressly's output-schema with this file, so it is checked against the real libraries.
CI has neither, so the output is saved:

    pip install pydantic openai anthropic
    python3 scripts/answer-schemas.py > test/fixtures/answers/pydantic.json

Known, deliberate differences are removed before saving: the `title` labels pydantic adds, and $defs/$ref (regressly
writes nested models in place; a field's own description wins, as with $ref).
"""

import importlib.util
import inspect
import json
import pathlib

import anthropic
import openai
import pydantic
from openai.lib._parsing._completions import type_to_response_format_param
from pydantic import BaseModel

path = pathlib.Path(__file__).resolve().parent.parent / "test" / "fixtures" / "pydantic" / "models.py"
spec = importlib.util.spec_from_file_location("models", path)
models = importlib.util.module_from_spec(spec)
spec.loader.exec_module(models)


def inline(schema, defs, field_names=False):
    if isinstance(schema, list):
        return [inline(x, defs) for x in schema]
    if not isinstance(schema, dict):
        return schema
    if field_names:
        return {k: inline(v, defs) for k, v in schema.items()}
    if "$ref" in schema:
        rest = {k: v for k, v in schema.items() if k != "$ref"}
        return inline({**defs[schema["$ref"].split("/")[-1]], **rest}, defs)
    return {k: inline(v, defs, k == "properties") for k, v in schema.items() if k not in ("title", "$defs")}


sent = {"openai": {}, "claude": {}}
for name, cls in vars(models).items():
    if inspect.isclass(cls) and issubclass(cls, BaseModel) and cls is not BaseModel and cls.__module__ == "models":
        asked = type_to_response_format_param(cls)["json_schema"]
        sent["openai"][name] = {**asked, "schema": inline(asked["schema"], asked["schema"].get("$defs", {}))}
        claude = anthropic.transform_schema(cls)
        sent["claude"][name] = inline(claude, claude.get("$defs", {}))

print(json.dumps({"pydantic": pydantic.VERSION, "openai": openai.VERSION, "anthropic": anthropic.__version__, **sent}, indent=2, sort_keys=True))

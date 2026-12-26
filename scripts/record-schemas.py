"""Write the schemas pydantic and the OpenAI Agents SDK make for the classes in test/fixtures/pydantic/records.py.

test/records.test.ts compares regressly's schemas for dataclasses and TypedDicts with this file. CI has neither
library, so the output is saved:

    pip install pydantic openai-agents
    python3 scripts/record-schemas.py > test/fixtures/pydantic/records.json

The `title` labels pydantic adds and $defs/$ref are removed before saving, as in pydantic-schemas.py.
"""

import importlib.util
import inspect
import json
import pathlib
import sys
from importlib.metadata import version

from agents import AgentOutputSchema
from pydantic import TypeAdapter

path = pathlib.Path(__file__).resolve().parent.parent / "test" / "fixtures" / "pydantic" / "records.py"
spec = importlib.util.spec_from_file_location("records", path)
records = importlib.util.module_from_spec(spec)
sys.modules["records"] = records
spec.loader.exec_module(records)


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


accepts = {}
asked = {}
for name, cls in vars(records).items():
    if inspect.isclass(cls) and cls.__module__ == "records" and name != "Status":
        raw = TypeAdapter(cls).json_schema()
        accepts[name] = inline(raw, raw.get("$defs", {}))
        sent = AgentOutputSchema(cls).json_schema()
        asked[name] = inline(sent, sent.get("$defs", {}))

print(json.dumps({"pydantic": version("pydantic"), "agents": version("openai-agents"), "accepts": accepts, "asked": asked}, indent=2, sort_keys=True))

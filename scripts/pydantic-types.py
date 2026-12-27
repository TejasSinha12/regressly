"""Write the JSON Schema pydantic makes for its ready-made types (PositiveInt, FilePath, JsonValue ...) and for types
of Python's own modules (Decimal, Path, timedelta ...), each as the type of one field.

test/pytypes.test.ts compares regressly's schemas with this file. CI has no pydantic, so the output is saved:

    pip install pydantic
    python3 scripts/pydantic-types.py > test/fixtures/pydantic/types.json

`title` labels are removed and $defs/$ref are written in place, as regressly does.
"""

import collections
import datetime
import decimal
import ipaddress
import json
import pathlib
import typing

import pydantic

READY_MADE = """JsonValue Json PositiveInt NegativeInt NonNegativeInt NonPositiveInt PositiveFloat NegativeFloat
NonNegativeFloat NonPositiveFloat FiniteFloat StrictStr StrictInt StrictFloat StrictBool SecretStr SecretBytes Base64Str
Base64Bytes AwareDatetime NaiveDatetime PastDate FutureDate PastDatetime FutureDatetime FilePath DirectoryPath NewPath
UUID1 UUID3 UUID4 UUID5 AnyHttpUrl AnyUrl HttpUrl FileUrl WebsocketUrl IPvAnyAddress ByteSize""".split()

types = {name: getattr(pydantic, name) for name in READY_MADE}
types.update(
    {
        "Decimal": decimal.Decimal,
        "Path": pathlib.Path,
        "timedelta": datetime.timedelta,
        "bytes": bytes,
        "IPv4Address": ipaddress.IPv4Address,
        "IPv6Address": ipaddress.IPv6Address,
        "frozenset": frozenset,
        "deque": collections.deque,
        "FrozenSet[str]": typing.FrozenSet[str],
        "Iterable[str]": typing.Iterable[str],
        "deque[str]": collections.deque[str],
        "Optional[PositiveInt]": typing.Optional[pydantic.PositiveInt],
        "list[JsonValue]": list[pydantic.JsonValue],
        "dict[str, JsonValue]": dict[str, pydantic.JsonValue],
    }
)
# whole fields, as they stand in a model: where limits go, and what is required
FIELDS = """
Decimal = Field(gt=1, le=99, description="The price")
Decimal | None = Field(ge=0, description="The discount")
PositiveInt = Field(le=10, description="How many")
Path = Field(description="The file")
Optional[int] = Field(ge=0, le=5)
int | None = Field(default=None, ge=0, description="d")
Optional[str] = Field(None, min_length=2, max_length=9, pattern="^a")
Optional[list[str]] = Field(None, min_length=1, max_length=3)
list[str] | None = Field(None, max_length=3, examples=[["a"]])
dict[str, int] = Field(min_length=1, max_length=2)
Optional[dict[str, int]] = Field(None, min_length=1)
Union[int, float] = Field(ge=0)
Union[str, list[str]] = Field(min_length=1)
Union[str, list[str]] = Field(pattern="^a", max_length=4)
Annotated[int | None, Field(ge=0)]
Annotated[Optional[int], Field(ge=0)] = 3
Optional[Annotated[int, Field(ge=0)]] = None
set[str] = Field(min_length=1)
tuple[int, ...] = Field(max_length=2)
float = Field(multiple_of=0.5, lt=3)
list[int] = Field(default_factory=lambda: [1, 2])
dict[str, str] = Field(default_factory=lambda: {"a": "),", 'b': f"{len('x')}"}, description="d")
int = Field(default_factory=lambda: next(iter([1])), ge=1)
""".strip().split("\n")


def plain(schema, defs):
    if isinstance(schema, dict):
        if "$ref" in schema:
            return plain(defs[schema["$ref"].split("/")[-1]], defs)
        return {k: plain(v, defs) for k, v in schema.items() if k not in ("title", "$defs")}
    return [plain(x, defs) for x in schema] if isinstance(schema, list) else schema


schemas = {}
for name, kind in types.items():
    schema = pydantic.create_model("Model", value=(kind, ...)).model_json_schema()
    schemas[name] = plain(schema["properties"]["value"], schema.get("$defs", {}))
fields = {}
for code in FIELDS:
    space = {"BaseModel": pydantic.BaseModel, "Field": pydantic.Field, "PositiveInt": pydantic.PositiveInt, "Decimal": decimal.Decimal, "Path": pathlib.Path}
    space.update({name: getattr(typing, name) for name in ("Annotated", "Optional", "Union")})
    exec(f"class Model(BaseModel):\n    value: {code}\n", space)
    schema = space["Model"].model_json_schema()
    fields[code] = {"schema": plain(schema["properties"]["value"], schema.get("$defs", {})), "required": "value" in schema.get("required", [])}
print(json.dumps({"pydantic": pydantic.VERSION, "types": schemas, "fields": fields}, indent=1))

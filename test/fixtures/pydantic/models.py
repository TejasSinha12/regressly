"""Tools written as Pydantic models, to compare regressly's schemas with pydantic's own (see scripts/pydantic-schemas.py)."""
from datetime import date, datetime
from enum import Enum
from typing import Annotated, Literal, Optional, Union
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class Color(str, Enum):
    """A paint color."""

    RED = "red"
    BLUE = "blue"


class Size(Enum):
    SMALL = 1
    LARGE = 2


Sku = Literal["basic", "pro"]


class Address(BaseModel):
    """A postal address."""

    street: str
    city: str = Field(description="City name")
    zip: Optional[str] = None


class Plain(BaseModel):
    """Every simple type."""

    text: str
    count: int
    ratio: float
    on: bool
    maybe: Optional[int] = None
    either: Union[int, str]
    newer: int | None = None
    tags: list[str] = []
    scores: dict[str, float] = {}
    pair: tuple[int, str]
    uniq: set[str]
    when: datetime
    day: date
    ref: UUID


class Limits(BaseModel):
    """Field limits and defaults."""

    name: str = Field(min_length=2, max_length=20, pattern=r"^[a-z]+$")
    qty: int = Field(default=1, ge=1, le=99)
    price: float = Field(gt=0, lt=1000)
    items: list[int] = Field(default_factory=list, min_length=1, max_length=5)
    alias_me: str = Field(alias="aliasMe", description="Has an alias")
    note: Annotated[str, Field(description="From Annotated")] = "none"
    level: Literal[1, 2, 3] = 2
    mode: Literal["fast"]


class Nested(BaseModel):
    """Models inside models."""

    home: Address
    work: Address = Field(description="Where they work")
    others: list[Address]
    maybe_home: Optional[Address] = None
    color: Color
    size: Size = Size.SMALL
    sku: Sku


class Strict(BaseModel):
    """Forbids extra keys."""

    model_config = ConfigDict(extra="forbid")
    query: str


class PlainNote(BaseModel):
    """Text beside a type is only a note to the reader: pydantic doesn't send it."""

    city: Annotated[str, "The city, as the customer wrote it"]
    days: int


class Relaxed(PlainNote):
    """A field that gets a default in the child class."""

    days: int = 3

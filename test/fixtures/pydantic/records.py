"""Dataclasses and TypedDicts, to compare regressly's schemas with pydantic's own (see scripts/record-schemas.py)."""
import dataclasses
from dataclasses import KW_ONLY, dataclass, field
from enum import Enum
from typing import Annotated, ClassVar, Literal, Optional

import pydantic.dataclasses
from pydantic import BaseModel, Field
from typing_extensions import NotRequired, Required, TypedDict


class Status(Enum):
    OPEN = "open"
    DONE = "done"


@dataclass
class Line:
    """One line of an order."""

    sku: str
    qty: int = 1
    tags: list[str] = field(default_factory=list)
    note: Optional[str] = field(default=None, repr=False)
    price: Annotated[float, Field(ge=0, description="In dollars")] = 0.5
    status: Status = Status.OPEN
    kind: ClassVar[str] = "line"

    def total(self) -> float:
        return self.qty * self.price


@dataclasses.dataclass(eq=False)
class GiftLine(Line):
    message: Annotated[str, "only a note"] = ""
    qty: int = 2


@dataclass
class Marked:
    _id: int
    _: KW_ONLY
    city: str


@pydantic.dataclasses.dataclass
class Checked:
    """Validated by pydantic."""

    x: int = Field(ge=1, description="From 1")
    y: str = "q"


class Address(TypedDict):
    """Where it goes."""

    street: str
    zip: NotRequired[str]
    floor: NotRequired[Annotated[int, Field(ge=0)]]
    door: Annotated[NotRequired[str], Field(description="Door code")]


class Filters(TypedDict, total=False):
    query: Required[str]
    limit: Annotated[int, Field(le=50)]
    sort: Literal["new", "old"]


class PagedFilters(Filters):
    page: int


class Order(BaseModel):
    """All of them in one model."""

    lines: list[Line]
    gift: Optional[GiftLine] = None
    address: Address
    filters: Filters = Field(description="What was searched")


class Reply(TypedDict):
    response: Line
    order: Order

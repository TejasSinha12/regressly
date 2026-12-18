"""LangChain tools in every shape regressly reads. scripts/langchain-schemas.py saves what real langchain-core sends
for them (convert_to_openai_tool, what bind_tools() calls) in tools.json; test/langchain-real.test.ts compares."""

from datetime import date
from enum import Enum
from typing import Annotated, Literal, Optional

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import InjectedToolArg, tool
from pydantic import BaseModel, Field


class Units(str, Enum):
    """Temperature units."""

    CELSIUS = "c"
    FAHRENHEIT = "f"


class Address(BaseModel):
    """A postal address."""

    street: str
    city: str = Field(description="City name")


@tool
def get_weather(city: str, units: Units = Units.CELSIUS, config: RunnableConfig = None) -> str:
    """Get the current weather for a city.

    Use it before planning anything outdoors.
    """
    return "sunny"


@tool("search_docs", parse_docstring=True)
def search(
    query: str,
    limit: Annotated[int, Field(ge=1, le=10)] = 5,
    tags: Optional[list[str]] = None,
    user_id: Annotated[str, InjectedToolArg] = "",
) -> list[str]:
    """Search the help center.

    Args:
        query: What to look for.
        limit: How many results
            to return.

    Returns:
        Matching article ids.
    """
    return []


@tool
def book_table(
    name: Annotated[str, "Who the table is for"],
    party: int,
    when: date,
    seating: Literal["inside", "outside"] = "inside",
    notes: str | None = None,
    extras: dict[str, int] = {},
) -> str:
    """Book a table."""
    return "booked"


@tool
def ship(to: Address, express: bool = False) -> str:
    """Ship an order to an address."""
    return "shipped"


@tool(description="Cancel an order by id.")
def cancel(order_id: str) -> str:
    """Not this docstring."""
    return "cancelled"


class RefundInput(BaseModel):
    """Refund input."""

    order_id: str = Field(description="The order")
    amount: float = Field(gt=0)


@tool(args_schema=RefundInput)
def refund(order_id: str, amount: float) -> str:
    """Refund an order."""
    return "refunded"


class HandOff(BaseModel):
    """Pass the chat to a person."""

    reason: str = Field(description="Why")
    urgent: bool = False

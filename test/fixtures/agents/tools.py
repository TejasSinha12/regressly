"""OpenAI Agents SDK function tools, one per way regressly reads them.

scripts/agents-schemas.py saves what the real SDK sends for each (FunctionTool.params_json_schema) in tools.json, and
test/agents-real.test.ts checks regressly's reading against it.
"""

from typing import Literal, Optional

from agents import RunContextWrapper, function_tool
from pydantic import BaseModel, Field


class Address(BaseModel):
    street: str
    city: str = Field(description="City name")
    zip: Optional[str] = None


@function_tool
def get_weather(city: str, units: Literal["c", "f"] = "c", days: int = 1) -> str:
    """Get the weather for a city.

    Args:
        city: The city to look up.
        units: Celsius or Fahrenheit.
        days: How many days ahead.
    """
    return city


@function_tool(name_override="lookup_order", description_override="Find an order by its number.")
async def find_order(ctx: RunContextWrapper[dict], order_id: str, include_items: bool = False) -> str:
    """Not sent: description_override wins."""
    return order_id


@function_tool
def ship_to(address: Address, express: bool = False) -> str:
    """Ship to an address."""
    return address.city


@function_tool
def tag_items(query: str, *tags: str) -> str:
    """Search, with any number of tags.

    Args:
        query: The search text.
    """
    return query


@function_tool
def any_args(query: str, *args) -> str:
    """Untyped extra arguments."""
    return query


@function_tool(strict_mode=False)
def loose_options(query: str, limit: int = 3, **options) -> str:
    """Not strict, with any keyword options."""
    return query


@function_tool(strict_mode=False)
def loose_typed(query: str, *tags: str, **weights: float) -> str:
    """Not strict, with typed extras."""
    return query


@function_tool(strict_mode=False)
def loose_plain(query: str, note: Optional[str] = None) -> str:
    """Not strict, no extras."""
    return query

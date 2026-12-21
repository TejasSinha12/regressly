"""Tools that use Pydantic models and Enums from other files of the app (checked by scripts/langchain-schemas.py app)."""

from typing import Optional

from langchain_core.tools import BaseTool, StructuredTool, tool
from pydantic import BaseModel

from app.models import Customer, Order
from .schemas import Priority as Level, SearchInput


@tool(args_schema=SearchInput)
def search(query: str, limit: int = 3) -> str:
    """Search the help center."""
    return ""


@tool
def open_ticket(title: str, level: Level = Level.LOW, customer: Optional[Customer] = None) -> str:
    """Open a support ticket."""
    return ""


class OrderTool(BaseTool):
    name: str = "order_lookup"
    description: str = "Look up an order"
    args_schema: type[BaseModel] = Order

    def _run(self, id: str, query: str, limit: int = 3) -> str:
        return ""


def _find(who: Customer) -> str:
    return ""


find_customer = StructuredTool.from_function(func=_find, name="find_customer", description="Find a customer")

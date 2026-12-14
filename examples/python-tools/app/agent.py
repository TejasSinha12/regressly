"""The support agent of a small bike shop: one prompt and three tools, as LangChain uses them."""

from typing import Annotated, Literal

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import tool
from pydantic import BaseModel, Field

SYSTEM_PROMPT = """You are the support agent for Spoke & Chain, a bike shop.
Look up orders before you talk about them. Never guess an order's status.
Hand the chat to a person when the customer is upset or asks for a refund."""


@tool
def get_order(order_id: str, config: RunnableConfig = None) -> dict:
    """Look up an order by its number, like SC-1042."""
    return {}


@tool(parse_docstring=True)
def search_help(query: str, limit: Annotated[int, Field(ge=1, le=5)] = 3) -> list[str]:
    """Search the shop's help pages.

    Args:
        query: What the customer wants to know, in a few words.
        limit: How many pages to return.
    """
    return []


class HandOff(BaseModel):
    """Hand the chat to a person on the support team."""

    reason: Literal["refund", "upset", "other"]
    summary: str = Field(description="One sentence about the problem, for the person taking over")


TOOLS = [get_order, search_help, HandOff]

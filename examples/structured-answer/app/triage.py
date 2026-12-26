"""The app: sorts the emails of a bike shop into tickets. The model answers in the shape of Ticket."""
from typing import Literal

from pydantic import BaseModel, Field

MODEL = "your-model"

SYSTEM_PROMPT = """You sort customer emails for Spoke & Chain, a bike shop.
Make one ticket per email. List every product the customer names. If they name no order number, leave it null."""


class Item(BaseModel):
    product: str = Field(description="As the customer wrote it")
    problem: Literal["broken", "missing", "wrong item", "question"]


class Ticket(BaseModel):
    """One customer email, sorted."""

    category: Literal["order", "repair", "refund", "other"]
    priority: int = Field(ge=1, le=3, description="1 is urgent")
    order_id: str | None = None
    items: list[Item]


def triage(client, email: str) -> Ticket:
    answer = client.chat.completions.parse(
        model=MODEL,
        messages=[{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": email}],
        response_format=Ticket,
    )
    return answer.choices[0].message.parsed

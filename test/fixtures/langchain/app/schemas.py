from enum import Enum

from pydantic import BaseModel, Field


class Priority(str, Enum):
    """How urgent the ticket is."""

    LOW = "low"
    HIGH = "high"


class SearchInput(BaseModel):
    query: str = Field(description="What to look for")
    limit: int = Field(default=3, ge=1, le=10)

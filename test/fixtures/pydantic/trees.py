"""Models that hold themselves, to compare regressly's answer schemas with the real libraries' (see scripts/tree-schemas.py)."""
from __future__ import annotations

from typing import Annotated, Literal, Optional, TypedDict

from pydantic import BaseModel, ConfigDict, Field


class Comment(BaseModel):
    """A comment and its replies."""

    text: str = Field(max_length=200)
    replies: list[Comment] = []


class Thread(BaseModel):
    title: str
    top: Comment
    best: Comment = Field(description="The most useful comment")
    pinned: Optional[Comment] = None


class Step(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    next: Optional[Step] = Field(None, description="What comes after")


class Folder(BaseModel):
    name: str
    files: list[File]


class File(BaseModel):
    """A file in a folder."""

    name: str
    folder: Folder | None = None


class Disk(BaseModel):
    root: Folder
    newest: File


class Box(BaseModel):
    label: str
    inside: list[Box] = Field(default_factory=list, max_length=3)


class LockedBox(Box):
    """Its own fields come after those of Box."""

    key: str


class Element(BaseModel):
    """Part of a page."""

    type: Literal["div", "button"]
    children: dict[str, Element]
    twin: Annotated[Element, Field(description="Looks the same")] | None


class Menu(TypedDict):
    title: str
    items: list[Menu]

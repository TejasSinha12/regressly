from pydantic import BaseModel, Field


class Person(BaseModel):
    name: str = Field(description="Full name")


class Customer(Person):
    """A customer of the shop."""

    email: str
    vip: bool = False

"""Prompts for a small bakery help bot. The app imports these; the tests in ../regressly read them from here."""

SYSTEM_PROMPT = (
    "You are the help bot for Maple Street Bakery. "
    "Answer in at most three sentences. "
    "Only state opening hours, prices and allergens that appear in the shop notes. "
    "If the notes don't say, tell the customer to call the shop."
)


def answer_prompt(notes: str, question: str) -> str:
    """The user message for one customer question."""
    return f"""Shop notes:
{notes}

Customer question: {question}

Reply to the customer. Do not mention these notes."""

// A tiny order bot for a bakery. A real app would send the chat to a model here. This one follows simple rules, so the example
// runs without a key.
import { readFileSync } from "node:fs";

/** How many of the last messages the bot looks at. */
const KEEP = 20;

// regressly sets this: the whole request, with the earlier messages of the chat
const { history = [], prompt } = JSON.parse(readFileSync(process.env.REGRESSLY_REQUEST, "utf8"));
const messages = [...history, { role: "user", content: prompt }].slice(-KEEP);

/** The last of these words that the customer said. */
const lastSaid = (words) => messages.filter((m) => m.role === "user").flatMap((m) => m.content.toLowerCase().match(/[a-z]+/g) ?? []).filter((word) => words.includes(word)).at(-1);

const NUMBERS = ["one", "two", "three", "four"];
const count = NUMBERS.indexOf(lastSaid(NUMBERS)) + 1 || 10;
const day = lastSaid(["friday", "saturday"]) ?? "friday";
console.log(`That is $${6 * count} for ${day[0].toUpperCase()}${day.slice(1)}. Anything else?`);

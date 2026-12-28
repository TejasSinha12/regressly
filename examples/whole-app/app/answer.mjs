// A tiny help bot for a bike shop: it finds the help page that shares the most words with the question and answers from it.
// A real app would hand the page to a model here. This one prints it, so the example runs without a key.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const SMALL_WORDS = new Set(["a", "i", "is", "it", "the", "to", "my", "do", "you", "can", "when", "for", "how"]);
const words = (text) => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => !SMALL_WORDS.has(word));

function searchHelp(question) {
  const folder = new URL("help/", import.meta.url);
  const pages = readdirSync(folder).sort().map((name) => ({ name, text: readFileSync(new URL(name, folder), "utf8").trim() }));
  const score = (page) => words(question).filter((word) => words(page.text).includes(word)).length;
  const best = pages.reduce((a, b) => (score(b) > score(a) ? b : a));
  return score(best) ? best : undefined;
}

const question = readFileSync(0, "utf8");
const page = searchHelp(question);
// only regressly sets this: tell it which tool ran, so tests can check that too
if (process.env.REGRESSLY_RESULT && page) {
  writeFileSync(process.env.REGRESSLY_RESULT, JSON.stringify({ toolCalls: [{ name: "search_help", input: { page: page.name } }] }));
}
console.log(page ? page.text : "I don't know. Please call the shop.");

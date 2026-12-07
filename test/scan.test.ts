import { describe, expect, it } from "vitest";
import { formatScan, looksLikePrompt, scanSource } from "../src/scan.js";

const python = `
import logging

LOG_FORMAT = "%(asctime)s %(levelname)s %(message)s"
API_URL = "https://api.example.com/v1/search?q={query}"
ERROR = "Could not reach the search service, try again later"

SYSTEM_PROMPT = "You are a helpful assistant for a bakery. Answer in two sentences or less."


def summarize_prompt(text, words):
    """Build the summary prompt."""
    return f"""Summarize the following article in {words} words.
Keep every number and quote exactly as written.

Article:
{text}
"""


def dated_prompt(question):
    return f"Today is {date.today()}. Answer the user's question step by step: {question}"


def greeting(name):
    return f"Hello {name}"
`;

describe("scan", () => {
  it("finds prompts in code and skips other strings", () => {
    const found = scanSource(python, "app/prompts.py");
    const names = found.map((p) => p.name);
    expect(names).toEqual(["SYSTEM_PROMPT", "summarize_prompt", "dated_prompt"]);
    expect(found[1]).toMatchObject({ line: 13, vars: ["words", "text"] });
    expect(found[1].preview).toMatch(/^Summarize the following article in \{words\} words\./);
    expect(found[2]).toMatchObject({ vars: ["date_today", "question"], filled: { date_today: "{date.today()}" } });
    expect(found[2].unreadable).toBeUndefined();
  });

  it("finds prompts in TypeScript", () => {
    const ts = `export const triage = (ticket: string) => \`Classify this support ticket as bug, question or request. Reply with JSON only.\\n\${ticket}\`;
const url = "https://example.com";`;
    expect(scanSource(ts, "src/ai.ts")).toMatchObject([{ name: "triage", line: 1, vars: ["ticket"] }]);
  });

  it("shows the parts a prompt is built from, and functions with several returns", () => {
    const ts = `const RULES = "Never share secrets. Answer the user's question in one short paragraph.";
export function systemPrompt(tools: boolean) {
  if (!tools) return \`\${RULES}\`;
  return \`\${RULES}\\nYou can call tools when the user asks for files.\`;
}`;
    const out = formatScan(scanSource(ts, "src/ai.ts"));
    expect(out).toContain("src/ai.ts:3  systemPrompt  (built from: RULES; returns a prompt in 2 places; this is the first, add return: 2 (and so on) to test another)");
  });

  it("tells prompts from other text", () => {
    expect(looksLikePrompt("Could not reach the search service, try again later", "ERROR", [])).toBe(false);
    expect(looksLikePrompt("You are a support agent. Answer the question in JSON.", "x", [])).toBe(true);
    expect(looksLikePrompt("Hello {{name}}", "greeting_prompt", ["name"])).toBe(false);
  });

  it("prints the line that points a test at each prompt", () => {
    const out = formatScan(scanSource(python, "app/prompts.py"));
    expect(out).toContain("Found 3 prompts regressly can read from the code:");
    expect(out).toContain("dated_prompt  (vars: date_today = {date.today()}, question)");
    expect(out).toContain("app/prompts.py:13  summarize_prompt  (vars: words, text)");
    expect(out).toContain("prompt: { file: ../app/prompts.py, name: summarize_prompt }");
    expect(out).not.toContain("built with code");
    expect(formatScan(scanSource(python, "app/prompts.py"), "tests/llm")).toContain("file: ../../app/prompts.py");
    expect(formatScan([])).toMatch(/^No prompts found/);
  });
});

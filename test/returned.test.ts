import { describe, expect, it } from "vitest";
import { extractPrompt } from "../src/code.js";
import { scanSource } from "../src/scan.js";

const py = `def ask(context):
    q = context["q"]
    prompt = (
        dedent("""
        You are the assistant of a bike shop. Answer in two short sentences.
        Question: {{q}}
        """)
        .replace("{{q}}", q)
    )
    return prompt

def twice(a):
    prompt = f"You are kind. {a}"
    if a:
        prompt = "You are strict and short."
    return prompt

def grows(a):
    prompt = f"You are kind. {a}"
    prompt += " Be short."
    return prompt

def either(a):
    if a:
        return a
    prompt = f"You are kind. {a}"
    return prompt
`;

describe("a function that puts its prompt in a variable first", () => {
  it("is read by the function's name, with the text it changes", () => {
    expect(extractPrompt(py, "ask", "p.py")).toMatchObject({ name: "ask", local: "prompt", vars: ["q"], template: "\nYou are the assistant of a bike shop. Answer in two short sentences.\nQuestion: {{q}}\n" });
    const js = "export function reply(name: string) {\n  const text = `You write to ${name}.`;\n  return text;\n}\n";
    expect(extractPrompt(js, "reply", "p.ts")).toMatchObject({ name: "reply", vars: ["name"], template: "You write to {{name}}." });
  });

  it("is refused when the variable can hold another text", () => {
    for (const name of ["twice", "either"]) expect(() => extractPrompt(py, name, "p.py"), name).toThrow(/not a string/);
  });

  it("is read whole when more is always added to it", () => {
    expect(extractPrompt(py, "grows", "p.py").template).toBe("You are kind. {{a}} Be short.");
  });

  it("is listed once by scan, as the function", () => {
    expect(scanSource(`${py.split("def twice")[0]}`, "p.py").map((p) => p.name)).toEqual(["ask"]);
  });
});

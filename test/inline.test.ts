import { describe, expect, it } from "vitest";
import { extractPrompt } from "../src/code.js";
import { inlinePrompts } from "../src/inline.js";
import { scanSource } from "../src/scan.js";

const python = `import openai
from textwrap import dedent

class Planner:
    """Plans research, step by step, for the user."""

    async def plan(
        self, task: str,
    ) -> dict:
        """Make a plan."""
        messages = [
            {
                "role": "system",
                "content": (
                    "You are a research planner. "
                    "Answer in JSON only, with the steps you must do."
                ),
            },
            {"role": "user", "content": f"Plan this task: {task}. Answer with the following instructions in mind."},
        ]
        return await self.client.create(messages=messages)

    def review(self, text):
        return self.client.create(system="You are an editor. You must answer with the text and the task only.", messages=[])

def outer():
    def inner(q):
        prompt = f"""
Answer the question in the following context, step by step:
{q}
"""
        return ask(prompt)
    prompt = "You are the outer assistant. Answer the user step by step, and do not guess."
    return ask(prompt)

client.create(messages=[{"role": "developer", "content": "You are a script. Answer the user in JSON, please, with context."}])
`;

const js = `import { generateText } from "ai";
export async function suggest(history: string): Promise<string> {
  const { text } = await generateText({
    model,
    system: \`You suggest questions. The user must like the following: \${history}\`,
    prompt: "Go on",
  });
  return text;
}
export const title = async (text: string) => {
  return generateText({ model, system: "You write titles. Answer with the title for the context only.", prompt: text });
};
class Agent {
  async run(input: string) {
    const options: { system: string } = on ? system : "You are not a prompt";
    return openai.chat.completions.create({ messages: [{ role: "system" as const, content: "You are an agent. Answer the user's question in JSON." }, { role: "user", content: input }] });
  }
}
`;

const template = (source: string, path: string, name: string) => extractPrompt(source, name, path).template;

describe("prompts written inside a function", () => {
  it("are read by the function and the role of the message, or the key they are given as", () => {
    expect(template(python, "a.py", "plan.system")).toBe("You are a research planner. Answer in JSON only, with the steps you must do.");
    expect(extractPrompt(python, "plan.user", "a.py")).toMatchObject({ vars: ["task"], line: 19 });
    expect(template(python, "a.py", "review.system")).toMatch(/^You are an editor/);
    expect(template(python, "a.py", "inner.prompt")).toMatch(/context, step by step:\n\{\{q\}\}/);
    expect(template(python, "a.py", "outer.prompt")).toMatch(/^You are the outer/);
    expect(template(js, "a.ts", "suggest.system")).toMatch(/^You suggest .*\{\{history\}\}$/);
    expect(template(js, "a.ts", "title.system")).toMatch(/^You write titles/);
    expect(template(js, "a.ts", "run.system")).toMatch(/^You are an agent/);
  });

  it("are read by the role alone at the top level of a script", () => {
    expect(template(python, "a.py", "developer")).toMatch(/^You are a script/);
  });

  it("leaves out docstrings, types and choices", () => {
    const names = (source: string, language: "python" | "js") => inlinePrompts(source, language).map((p) => (p.root ? `${p.root}.${p.key}` : p.key));
    expect(names(python, "python")).toEqual(["plan.role", "plan.system", "plan.role", "plan.user", "review.system", "inner.prompt", "outer.prompt", "role", "developer"]);
    expect(names(js, "js")).toEqual(["suggest.system", "suggest.prompt", "title.system", "run.role", "run.system", "run.role"]);
  });

  it("says when there is none", () => {
    expect(() => extractPrompt(python, "plan.developer", "a.py")).toThrow('a.py: no function, variable or field called "plan.developer"');
    expect(() => extractPrompt(python, "nothing.system", "a.py")).toThrow('no function, variable or field called "nothing.system"');
  });

  it("are listed by scan, each once", () => {
    const list = (source: string, path: string) => scanSource(source, path).map((f) => f.name);
    expect(list(python, "a.py")).toEqual(expect.arrayContaining(["plan.user", "outer.prompt", "developer"]));
    expect(new Set(scanSource(python, "a.py").map((f) => f.line)).size).toBe(scanSource(python, "a.py").length);
    expect(list(js, "a.ts")).toEqual(expect.arrayContaining(["title.system"]));
  });
});

describe("several agents in one file", () => {
  const agents = `from agents import Agent

triage_agent = Agent(
    name="Triage",
    instructions=(
        f"{PREFIX} "
        "You are a triage agent. Send the customer on."
    ),
)
refunds: Agent = Agent(name="Refunds", instructions="You are a refund agent.")
TASKS = [
    {"name": "a", "prompt": "Write a short report on the following task, with instructions."},
    {"name": "b", "prompt": "Write a long report on the following task, with instructions."},
]
run(system="You are a runner.")
`;
  const ts = `export const greeter = new Agent({ name: "greeter", instructions: "You are a greeter." });
export const poet: Agent = new Agent({ name: "poet", instructions: "You are a poet." });
`;
  it("are told apart by the constant they are kept in", () => {
    expect(template(agents, "a.py", "triage_agent.instructions")).toBe("{{PREFIX}} You are a triage agent. Send the customer on.");
    expect(template(agents, "a.py", "refunds.instructions")).toBe("You are a refund agent.");
    expect(template(ts, "a.ts", "poet.instructions")).toBe("You are a poet.");
  });
  it("are listed by those names, short ones too", () => {
    expect(scanSource(agents, "a.py").map((f) => f.name)).toEqual(["triage_agent.instructions", "refunds.instructions", "TASKS.prompt", "system"]);
    expect(scanSource(ts, "a.ts").map((f) => f.name)).toEqual(["greeter.instructions", "poet.instructions"]);
  });
  it("a second text under the same key is read with return: 2", () => {
    expect(extractPrompt(agents, "TASKS.prompt", "a.py")).toMatchObject({ returns: 2, template: expect.stringContaining("short") });
    expect(extractPrompt(agents, "TASKS.prompt", "a.py", 2).template).toContain("long");
    expect(() => extractPrompt(agents, "TASKS.prompt", "a.py", 3)).toThrow("asked for return 3, but it has a text in 2 places");
  });
});

describe("the docstring of a DSPy signature", () => {
  const code = `import dspy

class Polish(dspy.Signature):
    """  You are an editor.
        1. Do not   guess.

          - deeper
        2. Keep the citations.
    """

    draft = dspy.InputField(prefix="The draft:")

class Query(Signature):
    """You want to answer the question using Google. What do you type in the search box?"""
    question: str = dspy.InputField()

class Editor(BaseModel):
    """You are an editor of the text in the following context."""
`;
  it("is read as Python's cleandoc gives it to DSPy", () => {
    // the expected text is what inspect.cleandoc() returned for it
    expect(template(code, "a.py", "Polish")).toBe("You are an editor.\n1. Do not   guess.\n\n  - deeper\n2. Keep the citations.");
    expect(template(code, "a.py", "Query")).toMatch(/^You want to answer .*box\?$/);
  });
  it("is listed by scan, and that of another class isn't", () => {
    expect(scanSource(code, "a.py").map((f) => f.name)).toEqual(["Polish", "Query"]);
    expect(() => extractPrompt(code, "Editor", "a.py")).toThrow('no function, variable or field called "Editor"');
  });
});

describe("LangChain's chat prompts", () => {
  const py = `from langchain_core.prompts import ChatPromptTemplate
TRANSLATE = ChatPromptTemplate.from_messages([
    ("system", "You are a translator. Translate {text} to {language}. Answer as {{\\"text\\": ...}}."),
    ("human", "{text}"),
])
PAIRS = [("size", "You are not a message, only a pair of texts in a list.")]
`;
  const js = `const chat = ChatPromptTemplate.fromMessages([
  ["system", "You are a translator. Translate to {language}."],
  ["human", "{text}"],
]);
`;
  it("are called by their constant and the role", () => {
    expect(inlinePrompts(py, "python").map((p) => `${p.root}.${p.key}`)).toEqual(["TRANSLATE.system", "TRANSLATE.user"]);
    expect(extractPrompt(py, "TRANSLATE.system", "a.py").template).toBe('You are a translator. Translate {{text}} to {{language}}. Answer as {"text": ...}.');
    expect(extractPrompt(js, "chat.system", "a.ts")).toMatchObject({ template: "You are a translator. Translate to {{language}}.", vars: ["language"] });
    expect(extractPrompt(js, "chat.user", "a.ts").template).toBe("{{text}}");
  });
});

describe("a prompt given as blocks of text", () => {
  const ts = `export async function run(q: string) {
  return client.messages.create({
    system: [
      { type: "text", text: "You are a planner. Answer in one line.", cache_control: { type: "ephemeral" } },
      { type: "text", text: \`The rules: \${RULES}\` },
    ],
    messages: [{ role: "user", content: [{ type: "image", source: img }, { type: "text", text: \`Plan this: \${q}\` }] }],
  });
}
const button = { label: [{ kind: "x", text: "Press me." }] };
`;
  const py = 'def run(q):\n    return client.messages.create(system=[{"type": "text", "text": "You are a planner.", "cache_control": {"type": "ephemeral"}}], messages=[{"role": "user", "content": [{"type": "text", "text": f"Plan this: {q}"}]}])\n';

  it("is called by what the blocks are given as", () => {
    expect(inlinePrompts(ts, "js").filter((p) => p.root === "run" && !/^(?:type|role)$/.test(p.key)).map((p) => p.key)).toEqual(["system", "system", "user"]);
    expect(extractPrompt(ts, "run.system", "a.ts")).toMatchObject({ template: "You are a planner. Answer in one line.", returns: 2 });
    expect(extractPrompt(ts, "run.system", "a.ts", 2).template).toBe("The rules: {{RULES}}");
    expect(extractPrompt(ts, "run.user", "a.ts").template).toBe("Plan this: {{q}}");
    expect(inlinePrompts(ts, "js").filter((p) => p.root === "button").map((p) => p.key)).toEqual(["kind", "text"]);
    expect([extractPrompt(py, "run.system", "a.py").template, extractPrompt(py, "run.user", "a.py").template]).toEqual(["You are a planner.", "Plan this: {{q}}"]);
  });
});

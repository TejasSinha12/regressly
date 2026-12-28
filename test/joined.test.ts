import { describe, expect, it } from "vitest";
import { extractPrompt } from "../src/code.js";
import { scanSource } from "../src/scan.js";

const js = `const RULES = "Never guess a price.";
export const systemPrompt = [
  "You are the assistant of a bakery.",
  "",
  RULES,
  \`Today is \${new Date().toDateString()}, and \` + "the shop is open.",
].join("\\n");
export function ask(question: string, notes: string[]) {
  return [
    "Answer the question from the notes.",
    question,
  ].filter(Boolean).join("\\n");
}
const short = ["You are a poet.", "", "Write one line."].filter(Boolean).join(" ");
const listed = ["You are a poet.", ...rules, "Write one line."].join("\\n");
const chosen = ["You are a poet.", formal ? "Be formal." : "Be kind."].join("\\n");
const none = ["You are a poet.", null].join("\\n");
const fallback = [tools ?? "Use the browser.", "Never edit files.", rules.map((r) => \`- \${r}\`).join("\\n")].join("\\n");
const commas = ["You are a poet", "write one line"].join();
async function title(text: string) {
  return generateText({ model, system: ["You write titles.", "Answer with the title only."].join("\\n"), prompt: text });
}
function pick(kind: string) {
  if (kind === "a") return ["You are A.", "Answer in JSON."].join("\\n");
  return ["You are B.", "Answer in JSON."].join("\\n");
}
`;
const python = `RULES = "Never guess a price."
SYSTEM = "\\n".join([
    "You are the assistant of a bakery.",
    RULES,
    f"Today is {date.today()}, "
    "and the shop is open.",
])
PAIR = " ".join(("You are a poet.", "Write one line.")).strip()
LISTED = "\\n".join([f"- {r}" for r in rules])
CHOSEN = "\\n".join(["You are a poet.", "Be formal." if formal else "Be kind."])
def ask(question):
    return "\\n\\n".join(["Answer the question.", question])
STARRED = "\\n".join(["You are a poet.", *rules])
RULED = "\\n".join(["You are a poet.", "Rules: " + ", ".join(r for r in rules), "Write one line."])
PASSED = "\\n".join(lines)
`;
const get = (name: string, which = 1) => extractPrompt(js, name, "a.ts", which);

describe("a prompt written as a list of lines", () => {
  it("is joined as JavaScript joins it", () => {
    expect(get("systemPrompt")).toMatchObject({
      template: "You are the assistant of a bakery.\n\nNever guess a price.\nToday is {{new_Date_toDateString}}, and the shop is open.",
      inlined: ["RULES"],
      line: 3,
    });
    expect(get("short").template).toBe("You are a poet. Write one line.");
    expect(get("commas").template).toBe("You are a poet,write one line");
    expect(get("title.system").template).toBe("You write titles.\nAnswer with the title only.");
  });
  it("is joined as Python joins it", () => {
    expect(extractPrompt(python, "SYSTEM", "a.py").template).toBe("You are the assistant of a bakery.\nNever guess a price.\nToday is {{date_today}}, and the shop is open.");
    expect(extractPrompt(python, "PAIR", "a.py").template).toBe("You are a poet. Write one line.");
    expect(extractPrompt(python, "ask", "a.py")).toMatchObject({ template: "Answer the question.\n\n{{question}}", vars: ["question"] });
  });
  it("has one line to fill in for a choice or a call, as inside a template", () => {
    expect(get("chosen")).toMatchObject({ vars: [expect.stringMatching(/^formal/)], template: expect.stringMatching(/^You are a poet\.\n\{\{\w+\}\}$/) });
    expect(get("fallback").template).toMatch(/^\{\{tools\w*\}\}\nNever edit files\.\n\{\{rules_map\w*\}\}$/);
    expect(extractPrompt(python, "CHOSEN", "a.py").template).toMatch(/^You are a poet\.\n\{\{\w+\}\}$/);
    expect(extractPrompt(python, "RULED", "a.py").template).toMatch(/^You are a poet\.\n.*\{\{\w+\}\}\nWrite one line\.$/);
  });
  it("counts each return", () => {
    expect(get("pick")).toMatchObject({ returns: 2, template: "You are A.\nAnswer in JSON." });
    expect(get("pick", 2).template).toBe("You are B.\nAnswer in JSON.");
  });
  it("is refused when only the running app knows what is in it", () => {
    // a value that may be empty is dropped by filter(Boolean)
    for (const name of ["ask", "listed", "none"]) expect(() => get(name), name).toThrow("the prompt is built with code (a list with code in it, joined)");
    for (const name of ["LISTED", "STARRED", "PASSED"]) expect(() => extractPrompt(python, name, "a.py"), name).toThrow("the prompt is built with code (a string, then .join())");
  });
  it("is listed by scan", () => {
    expect(scanSource(js, "a.ts").filter((f) => !f.unreadable).map((f) => f.name)).toEqual(expect.arrayContaining(["systemPrompt", "title.system"]));
  });
  it("leaves out joined scripts and logs", () => {
    const code = `const command = ["Answer the following question in json", "echo you must exit \${x}"].join(" && ");
const errorMessage = ["You must", ...items].join("\\n");
const systemPrompt = ["You must", ...items].join("\\n");
`;
    expect(scanSource(code, "a.ts").map((f) => f.name)).toEqual(["systemPrompt"]);
  });
});

it("a line that fills in a constant or a text is read with that text", () => {
  const python = 'ROLE = "You sort {what}."\nP = " ".join((ROLE.format(what=kind), "Answer in {lang}.".format(lang=lang), "Be kind."))\nQ = " ".join([ROLE.format(what=kind) if kind else "", "Be kind."])\n';
  expect(extractPrompt(python, "P", "a.py")).toMatchObject({ template: "You sort {{what}}. Answer in {{lang}}. Be kind.", vars: ["what", "lang"], inlined: ["ROLE"] });
  // a choice stays one value the test sets
  expect(extractPrompt(python, "Q", "a.py").vars).toHaveLength(1);
  const js = 'const ROLE = "You sort {what}.";\nconst P = [ROLE.replace("{what}", kind), "Be kind."].join(" ");\n';
  expect(extractPrompt(js, "P", "a.ts")).toMatchObject({ template: "You sort {{what}}. Be kind.", vars: ["what"], inlined: ["ROLE"] });
});

it("scan leaves out variables that are joined, unless the name says prompt", () => {
  const code = 'message = "\\n".join(parts)\nerror_message = "; ".join(e.text for e in errors)\nsystem_prompt = "\\n\\n".join(parts)\ndef messages_to_prompt(messages):\n    return "\\n".join(m["content"] for m in messages)\n';
  expect(scanSource(code, "a.py").map((p) => p.name)).toEqual(["system_prompt"]);
});

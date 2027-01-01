import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { CodeError, dedent, exprVar, extractPrompt, tokenize } from "../src/code.js";
import { importsOf } from "../src/literal.js";
import { parseSuite } from "../src/suite.js";

const python = `
import textwrap

SYSTEM = "You are a careful research assistant."

LONG = (
    "Line one. "
    "Line two."
)

GREETING: str = 'Hi {name}, welcome back!'

PLAIN_TEMPLATE = """Topic: {task}
Return JSON like {{"title": "..."}} and nothing else."""

WRAPPED = PromptTemplate.from_template("Summarize {text} in {words} words")

LATER = make_prompt()
OTHER = "not this one"


class Prompts:
    @staticmethod
    def quick_summary(query: str, context: str) -> str:
        """Builds the quick summary prompt.
        Returns: str
        """
        return f"""
Answer the query using ONLY the results.
Query: "{query}"

Results:
{context}
"""

    @staticmethod
    def joined(query,
               data):
        return (
            f'{data}\\n Using the above text, answer: "{query}".\\n '
            f"Keep numbers and quotes."
        )

    def with_dedent(self, topic):
        return textwrap.dedent(f"""
            Write about {topic}.
              - be brief
        """).strip()

    def dated(self, question):
        return f"Today is {datetime.now().strftime('%B %d')}. {question}"

    def joins(self, docs):
        return "\\n".join(docs)

    def no_return(self):
        pass

    def returns_variable(self):
        prompt = "x"
        return prompt
`;

const ts = `
export const SYSTEM_PROMPT = \`You are a support agent for \${company}.
Answer in under \${maxWords} words.\`;

const plain = "Classify the ticket: ";

export function triagePrompt(ticket: { title: string }) {
  const unused = "not this one";
  return \`Ticket: \${ticket.title}\`;
}

export const reviewPrompt = (diff: string, lang = "en") => \`Review this diff:\\n\${diff}\`.trim();

const withBody = ({ question }: { question: string }) => {
  return "Q: " + \`\${question}\`;
};

class Agent {
  buildPrompt(goal: string) {
    return \`Goal: \${goal}\`;
  }
}

const built = "Hello " + name;
`;

function read(name: string, file = "app/prompts.py", source = python) {
  return extractPrompt(source, name, file);
}

describe("prompts in Python code", () => {
  it("reads a constant and turns {name} placeholders into vars", () => {
    expect(read("SYSTEM").template).toBe("You are a careful research assistant.");
    expect(read("LONG").template).toBe("Line one. Line two.");
    expect(read("GREETING")).toMatchObject({ template: "Hi {{name}}, welcome back!", vars: ["name"], line: 11 });
  });

  it("keeps doubled braces as literal braces in format templates", () => {
    const p = read("PLAIN_TEMPLATE");
    expect(p.template).toBe('Topic: {{task}}\nReturn JSON like {"title": "..."} and nothing else.');
    expect(p.vars).toEqual(["task"]);
  });

  it("reads through a wrapping call, like PromptTemplate.from_template", () => {
    expect(read("WRAPPED")).toMatchObject({ template: "Summarize {{text}} in {{words}} words", vars: ["text", "words"] });
  });

  it("reads what a function returns, skipping its docstring", () => {
    const p = read("quick_summary");
    expect(p.template).toBe('\nAnswer the query using ONLY the results.\nQuery: "{{query}}"\n\nResults:\n{{context}}\n');
    expect(p.vars).toEqual(["query", "context"]);
    expect(p.line).toBe(28);
  });

  it("joins strings written next to each other inside parentheses, with a multi-line signature", () => {
    expect(read("joined").template).toBe('{{data}}\n Using the above text, answer: "{{query}}".\n Keep numbers and quotes.');
  });

  it("applies dedent and strip like Python would", () => {
    expect(read("with_dedent").template).toBe("Write about {{topic}}.\n  - be brief");
    expect(dedent("\n    a\n      b\n")).toBe("\na\n  b\n");
  });

  it("turns code in a placeholder into a var named after the code, so the test sets its value", () => {
    expect(read("dated")).toMatchObject({
      template: "Today is {{datetime_now_strftime}}. {{question}}",
      vars: ["datetime_now_strftime", "question"],
      filled: { datetime_now_strftime: "{datetime.now().strftime('%B %d')}" },
    });
    expect(extractPrompt("P = f\"Tools: {', '.join(tools)}. Mode: {mode.upper()!r:>8} {mode.upper()}\"", "P", "a.py")).toMatchObject({
      template: "Tools: {{join_tools}}. Mode: {{mode_upper}} {{mode_upper}}",
      vars: ["join_tools", "mode_upper"],
    });
    expect(exprVar("date.today()")).toBe("date_today");
    expect(exprVar("user['name']")).toBe("user");
    expect(exprVar("1 + 2")).toBe("value");
    // a plain string's braces are not placeholders when they aren't names
    expect(read("PLAIN_TEMPLATE").filled).toEqual({});
  });

  it("explains prompts it can't read, instead of guessing", () => {
    expect(() => read("joins")).toThrow(/built with code \(a string, then \.join\(\)\)/);
    expect(() => read("no_return")).toThrow(/has no return/);
    expect(read("returns_variable").template).toBe("x");
    expect(() => read("LATER")).toThrow(/is not set to a string on the same line/);
    expect(() => read("missing")).toThrow(/no function, variable or field called "missing"/);
    expect(() => extractPrompt("X = 1", "X", "prompt.md")).toThrow(CodeError);
  });
});

describe("prompts in JavaScript and TypeScript code", () => {
  const readTs = (name: string) => read(name, "src/prompts.ts", ts);

  it("reads template literals and turns ${name} into vars", () => {
    expect(readTs("SYSTEM_PROMPT")).toMatchObject({
      template: "You are a support agent for {{company}}.\nAnswer in under {{maxWords}} words.",
      vars: ["company", "maxWords"],
    });
    expect(readTs("plain").template).toBe("Classify the ticket: ");
  });

  it("reads what functions, arrow functions and methods return", () => {
    expect(readTs("reviewPrompt").template).toBe("Review this diff:\n{{diff}}");
    expect(readTs("withBody").template).toBe("Q: {{question}}");
    expect(readTs("buildPrompt").template).toBe("Goal: {{goal}}");
  });

  it("turns code placeholders into vars and explains prompts built with code", () => {
    expect(readTs("triagePrompt")).toMatchObject({ template: "Ticket: {{ticket_title}}", filled: { ticket_title: "${ticket.title}" } });
    expect(readTs("built")).toMatchObject({ vars: ["name"] });
  });
});

describe("prompts built from other prompts in the same file", () => {
  const parts = `
export const RULES = \`Never share secrets. Answer in \${language}.\`;
const persona = "You are Ada, a support agent.";
export const hints = (city: string) => \`User is in \${city}.\`;

export const systemPrompt = ({ hints: h }: { hints: string }) => {
  const extra = makeExtra();
  return \`\${persona}\n\${RULES}\n\${extra}\n\${hints}\`;
};

export const loop = \`\${loop2}\`;
export const loop2 = \`a \${loop}\`;
`;

  it("fills in constants it uses by name, but not functions, parameters or locals", () => {
    const p = extractPrompt(parts, "systemPrompt", "prompts.ts");
    expect(p.template).toBe("You are Ada, a support agent.\nNever share secrets. Answer in {{language}}.\n{{extra}}\n{{hints}}");
    expect(p.vars).toEqual(["language", "extra", "hints"]);
    expect(p.inlined).toEqual(["persona", "RULES"]);
  });

  it("works in Python and stops at a prompt that uses itself", () => {
    const py = 'BASE = "Be kind. Reply in {language}."\n\ndef task(question):\n    return f"{BASE}\\nQ: {question}"\n';
    expect(extractPrompt(py, "task", "a.py")).toMatchObject({ template: "Be kind. Reply in {{language}}.\nQ: {{question}}", inlined: ["BASE"] });
    expect(extractPrompt(parts, "loop", "prompts.ts").template).toBe("a {{loop}}");
  });

  it("leaves locals of other functions and keyword arguments alone", () => {
    const py = `def search(question):
    task = f"{question} today"
    return f"Find: {task}"

def report(query, language):
    run(language="english")
    prompt = f"Write about {query} in {language}."
    return prompt
`;
    expect(extractPrompt(py, "prompt", "a.py")).toMatchObject({ vars: ["query", "language"], inlined: [] });
    expect(extractPrompt(py.replace("return f\"Find", "return f\"\"\"Find").replace("{task}\"", "{task}\"\"\""), "search", "a.py").vars).toEqual(["task"]);
  });

  it("says when a function returns a prompt in more than one place", () => {
    const p = extractPrompt(parts.replace("return `${persona}", "if (h) return `short`;\n  return `${persona}"), "systemPrompt", "prompts.ts");
    expect(p).toMatchObject({ template: "short", returns: 2 });
    expect(extractPrompt(parts, "systemPrompt", "prompts.ts").returns).toBeUndefined();
  });

  it("reads another return when asked, skipping returns that aren't strings", () => {
    const ts = parts.replace("return `${persona}", "if (h) return `${persona} short`;\n  if (!h) return null;\n  return `${persona}");
    const second = extractPrompt(ts, "systemPrompt", "prompts.ts", 2);
    // persona is used in the first return too; that use doesn't make it a local, so it is still filled in
    expect(second.template).toContain("You are Ada, a support agent.");
    expect(second.template).not.toContain("short");
    expect(second.returns).toBe(2);
    expect(() => extractPrompt(ts, "systemPrompt", "prompts.ts", 3)).toThrow("prompts.ts, systemPrompt: asked for return 3, but the function returns a string in 2 places");
    expect(() => extractPrompt(ts, "RULES", "prompts.ts", 2)).toThrow(/is not a function, so "return" doesn't apply/);
    const py = `def answer(q, short):\n    if short:\n        return f"Answer briefly: {q}"\n    return f\"\"\"Answer in detail: {q}\"\"\"\n`;
    expect(extractPrompt(py, "answer", "a.py", 2).template).toBe("Answer in detail: {{q}}");
  });
});

describe("test files that point at a prompt in code", () => {
  it("uses the prompt's own placeholders as vars", async () => {
    const dir = await mkdtemp(join(process.cwd(), ".tmp-code-"));
    try {
      await mkdir(join(dir, "app"));
      await mkdir(join(dir, "regressly"));
      await writeFile(join(dir, "app", "prompts.py"), python);
      const file = relative(process.cwd(), join(dir, "regressly", "summary.yaml"));
      const yaml = `prompt: { file: ../app/prompts.py, name: quick_summary }
system: { file: ../app/prompts.py, name: SYSTEM }
cases:
  - vars: { query: tides, context: "[1] The moon pulls the sea." }
    expect: [{ contains: moon }]`;
      const suite = parseSuite(yaml, file);
      expect(suite.system).toBe("You are a careful research assistant.");
      expect(suite.prompt).toContain('Query: "{{query}}"');
      expect(() => parseSuite(yaml.replace("query: tides, ", ""), file)).toThrow(/no var called "query"/);
      const dated = yaml.replace("name: quick_summary", "name: dated");
      expect(() => parseSuite(dated, file)).toThrow(
        /uses 2 vars the case doesn't set:\n  datetime_now_strftime  \(the app's code fills it with \{datetime\.now\(\)\.strftime\('%B %d'\)\}; give it a fixed value\)\n  question\n/,
      );
      expect(parseSuite(dated.replace("query: tides,", "question: tides, datetime_now_strftime: March 3,"), file).prompt).toBe(
        "Today is {{datetime_now_strftime}}. {{question}}",
      );
      expect(() => parseSuite(yaml.replace("name: SYSTEM }", "name: SYSTEM, return: 2 }"), file)).toThrow(/SYSTEM is not a function, so "return" doesn't apply/);
      expect(() => parseSuite(yaml.replace("name: SYSTEM }", "name: SYSTEM, return: 0 }"), file)).toThrow(/"return" picks which return of the function "name" to read, as a number from 1/);
      expect(() => parseSuite(yaml.replace("{ file: ../app/prompts.py, name: SYSTEM }", "{ file: ../app/prompts.py, nme: SYSTEM }"), file)).toThrow(
        /must be text, \{ file: path\/to\/system\.md \}, \{ file: app\/prompts\.py, name:/,
      );
    } finally {
      const { rm } = await import("node:fs/promises");
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("gives code placeholders that differ only in a string names of their own", () => {
    const code = `def ask(task):
    return f"{task['title']} {task['query']} {task['title']} {task}"

def joined(user):
    return (f"{user['name']} "
            f"{user['age']} {user} ")

RULES = f"Be {style['tone']}."
def whole(style):
    return f"{RULES} {style['length']}"
`;
    const get = (name: string) => extractPrompt(code, name, "p.py");
    expect(get("ask")).toMatchObject({ template: "{{task_title}} {{task_query}} {{task_title}} {{task}}", filled: { task_title: "{task['title']}", task_query: "{task['query']}" } });
    expect([...get("ask").vars].sort()).toEqual(["task", "task_query", "task_title"]);
    expect(get("joined").template).toBe("{{user_name}} {{user_age}} {{user}} ");
    expect(get("whole").template).toBe("Be {{style_tone}}. {{style}}");
    expect(get("whole").filled).toEqual({ style: "{style['length']}", style_tone: "{style['tone']}" });
    expect(extractPrompt("const P = `${a['x']} ${a['y']} ${a}`;", "P", "p.ts").template).toBe("{{a_x}} {{a_y}} {{a}}");
  });

  it("names code that runs over several lines after its first line", () => {
    const code = "const P = `Tweets:\n${state.tweets\n  .map((t) => {\n    return `<t>${t.text}</t>`;\n  })\n  .join('\\n')}`;";
    expect(extractPrompt(code, "P", "p.ts").vars).toEqual(["state_tweets"]);
    expect(exprVar("a".repeat(30) + "." + "b".repeat(60)).length).toBe(60);
  });
});

describe("prompts built from constants of other files", () => {
  /** Read `name` from the first of these files; the others are what it can import. */
  const from = (files: Record<string, string>, name: string, which = 1) => {
    const [path, source] = Object.entries(files)[0];
    return extractPrompt(source, name, path, which, importsOf({ path, read: (p) => files[p.split("\\").join("/")] }));
  };

  it("JS/TS: relative, renamed, through an index file and through a tsconfig alias", () => {
    const files = {
      "src/agent.ts": 'import { CRITERIA } from "./prompts.js";\nimport { tone as TONE } from "@/shared";\nexport const GROUP = `Group tweets.\n${CRITERIA}\n${TONE}\n${tweets}`;\n',
      "src/prompts.ts": 'import { LIMIT } from "./limits";\nexport const CRITERIA = `One topic each. ${LIMIT}`;\n',
      "src/limits.ts": "export const LIMIT = `At most ${max} groups.`;\n",
      "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
      "src/shared/index.ts": 'export * from "./tone";\n',
      "src/shared/tone.ts": 'export const tone = "Be kind.";\n',
    };
    expect(from(files, "GROUP")).toMatchObject({ template: "Group tweets.\nOne topic each. At most {{max}} groups.\nBe kind.\n{{tweets}}", inlined: ["CRITERIA", "LIMIT", "TONE"] });
    expect([...from(files, "GROUP").vars].sort()).toEqual(["max", "tweets"]);
  });

  it("Python: from .policy import RULES, and a package's __init__.py that passes it on", () => {
    const files = {
      "app/agent.py": "from .policy import RULES\nfrom .policy import ask, MISSING\n\ndef plan(topic):\n    return f\"Plan {topic}. {RULES} {ask} {MISSING}\"\n",
      "app/policy/__init__.py": "from .text import RULES, ask\n",
      "app/policy/text.py": 'RULES = "Return JSON."\n\ndef ask(q):\n    return f"Ask {q}"\n',
    };
    // a function's text depends on its arguments, and a name that can't be found is the test's to set
    expect(from(files, "plan")).toMatchObject({ template: "Plan {{topic}}. Return JSON. {{ask}} {{MISSING}}", vars: ["topic", "ask", "MISSING"], inlined: ["RULES"] });
    // the test may point at the file that passes a prompt on
    expect(from({ "app/policy/__init__.py": files["app/policy/__init__.py"], ...files }, "ask").template).toBe("Ask {{q}}");
  });

  it("leaves a parameter with the same name to the test, and survives files that import each other", () => {
    const files = {
      "a.ts": 'import { B } from "./b";\nexport const A = `a ${B}`;\nexport const own = (B: string) => `own ${B}`;\n',
      "b.ts": 'import { A } from "./a";\nexport const B = `b ${A}`;\n',
    };
    expect(from(files, "A").template).toBe("a b {{A}}");
    expect(from(files, "own").template).toBe("own {{B}}");
    expect(() => from(files, "nothing")).toThrow('a.ts: no function, variable or field called "nothing"');
  });

  it("keeps two files' placeholders of the same name but other code apart", () => {
    const files = { "a.py": "from b import B\nA = f\"{B} {user['name']}\"\n", "b.py": "B = f\"Age {user['age']}\"\n" };
    expect(from(files, "A").template).toBe("Age {{user_age}} {{user}}");
  });

  it("JS/TS: a field of an object of prompts, and a constant of a file imported whole", () => {
    const files = {
      "src/agent.ts":
        'import * as prompts from "./prompts";\nimport { SHARED as Common } from "./prompts";\nconst LOCAL = {\n  nested: { rules: "wrong one" },\n  rules: `Be ${mood}.`,\n  other: RULES,\n  "quoted": "Q",\n} as const;\nexport const P = `${LOCAL.rules} ${prompts.TASK} ${Common.end} ${user.name} ${LOCAL.other} ${LOCAL.quoted}`;\nexport const own = (LOCAL: Rules) => `own ${LOCAL.rules}`;\n',
      "src/prompts.ts": 'export const TASK = "Group the tweets.";\nexport const SHARED = { end: "Stop there." };\n',
    };
    const p = from(files, "P");
    expect(p.template).toBe("Be {{mood}}. Group the tweets. Stop there. {{user_name}} {{LOCAL_other}} Q");
    expect(p.inlined).toEqual(["LOCAL.rules", "prompts.TASK", "Common.end", "LOCAL.quoted"]);
    expect(p.filled).toEqual({ user_name: "${user.name}", LOCAL_other: "${LOCAL.other}" });
    // a parameter called like the object is the caller's
    expect(from(files, "own").template).toBe("own {{LOCAL_rules}}");
  });

  it("Python: a class or Enum of prompts, and a module imported whole", () => {
    const files = {
      "app/agent.py":
        'from app import prompts\nimport app.style as style\nfrom .kinds import Kind\n\nclass Rules(str, Enum):\n    """Rules."""\n    SAFE: str = "Be safe."\n\n    def text(self):\n        SHORT = "not this"\n        return SHORT\n\nSHORT = "nor this"\n\ndef plan(topic):\n    return f"{topic}: {Rules.SAFE.value} {prompts.TASK} {style.TONE} {Kind.A} {Rules.SHORT} {prompts.MISSING}"\n',
      "app/prompts.py": 'TASK = "Plan it."\n',
      "app/style.py": 'TONE = "Kindly."\n',
      "app/kinds.py": 'class Kind:\n    A = ("Kind "\n         "a")\n',
    };
    const p = from(files, "plan");
    expect(p.template).toBe("{{topic}}: Be safe. Plan it. Kindly. Kind a {{Rules_SHORT}} {{prompts_MISSING}}");
    expect(p.inlined).toEqual(["Rules.SAFE", "prompts.TASK", "style.TONE", "Kind.A"]);
  });

  it("reads Root.name: a field or method of one class or object, when others have the same name", () => {
    const py = `class Base:
    TONE = "Be kind."

    def ask(self, q):
        TONE = "a local"
        return f"Answer {q}"


class Short(Base):
    TONE = "Be short."

    @staticmethod
    def ask(q):
        return f"Answer {q} in one line"


PROMPTS = {
    "tone": "From a dict.",
    'ask': f"Dict {q}",
}
`;
    const get = (name: string) => extractPrompt(py, name, "p.py");
    expect(get("ask").template).toBe("Answer {{q}}");
    expect(get("Base.ask").template).toBe("Answer {{q}}");
    expect(get("Short.ask")).toMatchObject({ name: "Short.ask", template: "Answer {{q}} in one line", line: 14 });
    expect(get("Base.TONE").template).toBe("Be kind.");
    expect(get("Short.TONE").template).toBe("Be short.");
    expect(get("PROMPTS.tone").template).toBe("From a dict.");
    expect(get("PROMPTS.ask").template).toBe("Dict {{q}}");
    expect(() => get("Short.nothing")).toThrow('p.py: no function, variable or field called "Short.nothing"');
    expect(() => get("Nowhere.ask")).toThrow(/called "Nowhere.ask"/);

    const js = `export const EN = { ask: (q: string) => \`Answer \${q}\`, tone: "Kind." };
export const DE = { ask: (q: string) => \`Antworte \${q}\`, tone: "Nett." };
export class Bot {
  static tone = "Class tone.";
  ask(q: string) {
    return \`Bot \${q}\`;
  }
}
`;
    const ts = (name: string) => extractPrompt(js, name, "p.ts").template;
    expect(["EN.ask", "DE.ask", "Bot.ask", "EN.tone", "DE.tone", "Bot.tone"].map(ts)).toEqual(["Answer {{q}}", "Antworte {{q}}", "Bot {{q}}", "Kind.", "Nett.", "Class tone."]);
  });

  it("fills in a text picked with its key: PROMPTS['rules'], also from another file", () => {
    const files = {
      "agent.py": "from texts import PROMPTS\nTONES = {\"kind\": \"Be kind.\", \"deep\": {\"rules\": \"no\"}}\n\ndef ask(q, user):\n    return f\"{q} {PROMPTS['the rules']} {TONES['kind']} {TONES['rules']} {user['name']}\"\n\ndef own(TONES):\n    return f\"{TONES['kind']}\"\n",
      "texts.py": 'PROMPTS: dict[str, str] = {\n    "the rules": "Return JSON.",\n}\n',
    };
    expect(from(files, "ask")).toMatchObject({ template: "{{q}} Return JSON. Be kind. {{TONES_rules}} {{user}}", inlined: ["PROMPTS.the rules", "TONES.kind"] });
    expect(from(files, "own").template).toBe("{{TONES}}");
    expect(from({ "a.ts": 'const T = { "a-b": "Dash." };\nexport const P = `${T["a-b"]} ${T[key]}`;\n' }, "P").template).toBe("Dash. {{T_key}}");
  });
});

describe("prompts joined to a value", () => {
  const read = (code: string, path = "p.py", name = "P") => extractPrompt(code, name, path);
  it("makes the value a var, as if it was a placeholder", () => {
    expect(read('def P(rules, user):\n    return "Rules: " + rules + "\\nUser: " + user.name + "!"\n')).toMatchObject({ template: "Rules: {{rules}}\nUser: {{user_name}}!", vars: ["rules", "user_name"], filled: { user_name: "{user.name}" } });
    expect(read('P = ("Docs: " + load("a.md", n=[1, 2])[0]\n     + "\\nEnd.")\nOTHER = 1\n').template).toBe("Docs: {{load_n_1_2_0}}\nEnd.");
    // the next line is a statement of its own
    expect(read('P = "A " + b\n[x for x in y]\n').template).toBe("A {{b}}");
    expect(read("const P = 'A ' + b.c(d => ({ e: d })) + ' end';", "p.ts").vars).toEqual(["b_c_d_e_d"]);
    expect(read("const P = 'A ' + b\nconst c = 1", "p.ts").template).toBe("A {{b}}");
  });

  it("fills the value in when it is a constant that can be read", () => {
    expect(read('RULES = "Be kind."\nP = "Rules: " + RULES + " " + Style.TONE\nclass Style:\n    TONE = "Short."\n')).toMatchObject({ template: "Rules: Be kind. Short.", inlined: ["RULES", "Style.TONE"] });
  });

  it("refuses a string that is only a part of the prompt, or one of two", () => {
    const part = (then: string) => `built with code (a string, then "${then}")`;
    expect(() => read('P = ((("Before: " + a) if a else "") + "New: " + b)\n')).toThrow(part("if"));
    expect(() => read('P = ("a" if x else "") + "b"\n')).toThrow(part("if"));
    // a whole prompt the app may send: the first is read, as with a function's returns
    expect(read('P = "Formal." if formal else "Casual " + name\n').template).toBe("Formal.");
    expect(read('P = (\n    f"Use {docs}"\n    if docs\n    else ""\n)\nQ = a + b\n').template).toBe("Use {{docs}}");
    expect(() => read('P = ("a " "b") + c\n')).toThrow(part("+"));
    expect(() => read("const P = 'a' + b || c;", "p.ts")).toThrow(part("|"));
    expect(() => read("const P = 'a ' + b ? 'x' : 'y';", "p.ts")).toThrow(part("?"));
    // a new statement in Python
    expect(read('def P():\n    x = 1\n    return "Hi."\nif x:\n    pass\n').template).toBe("Hi.");
  });

  it("doesn't take the key of a looked up value for the prompt", () => {
    expect(() => read('P = state.get("messages")\n')).toThrow('P is looked up when the app runs, with get("messages"). Set it in the test instead');
    expect(() => read('P = os.getenv("SYSTEM_PROMPT", "You are kind.")\n')).toThrow(/looked up when the app runs, with getenv\("SYSTEM_PROMPT"\)/);
    expect(() => read('def P():\n    return open("prompt.md").read()\n')).toThrow('P is read from the file "prompt.md" when the app runs. Point the test at that file: { file: ... }');
    expect(() => read('const P = readFileSync("prompt.md", "utf8");', "p.ts")).toThrow(/is read from the file "prompt.md"/);
    expect(read('P = ChatPromptTemplate.from_template("Hi {name}")\n').template).toBe("Hi {{name}}");
  });

  it("keeps the {{name}} placeholders of the app's own template language", () => {
    expect(read('P = "Hi {{ name }} and {{user.id}}.\\n" "{{ name | upper }}"\n')).toMatchObject({ template: "Hi {{name}} and {{user.id}}.\n{{ name | upper }}", vars: ["name", "user.id"] });
    expect(read('P = Template("Hi {{name}} {\\"a\\": 1}")\n')).toMatchObject({ template: 'Hi {{name}} {"a": 1}', vars: ["name"] });
    expect(read("const P = `Hi {{ WHO }} and ${x}`;", "p.ts")).toMatchObject({ template: "Hi {{WHO}} and {{x}}", vars: ["x", "WHO"] });
    // .format() reads {{ as one brace, and so does LangChain's from_template()
    expect(read('P = "Set {{a}} to {x}."\n').template).toBe("Set {a} to {{x}}.");
    expect(read('P = "Set {{a}}.".format()\n').template).toBe("Set {a}.");
    expect(read('P = PromptTemplate.from_template("Set {{a}}.")\n').template).toBe("Set {a}.");
    expect(read('P = f"Set {{a}}."\n').template).toBe("Set {a}.");
    // LangChain in JS reads {name}, and {{ as one brace; ${x} is the code's own
    expect(read('const P = PromptTemplate.fromTemplate(`Hi {name} of ${x}, as {{a}}.`);', "p.ts")).toMatchObject({ template: "Hi {{name}} of {{x}}, as {a}.", vars: ["x", "name"] });
    expect(() => read('P = """Hi {{ name }}.{% if x %} Be kind.{% endif %}"""\n')).toThrow("a template with {% if x %}, which only the app fills in");
  });

  it("reads a text whose words the app replaces", () => {
    expect(read('P = """Hi {{who}}, {{ask}}.""".replace("{{who}}", user.name).replace("{{ask}}", q)\n')).toMatchObject({ template: "Hi {{who}}, {{ask}}.", vars: ["who", "ask"] });
    expect(read('const P = `Hi {who}, [ASK] ${day}. {who}`.replaceAll("{who}", name).replace("[ASK]", q).trim();', "p.ts")).toMatchObject({ template: "Hi {{who}}, {{ASK}} {{day}}. {{who}}", vars: ["day", "who", "ASK"] });
    // only the first one, as JavaScript's replace() does
    expect(read('const P = "{x} {x}".replace("{x}", "a");', "p.ts").template).toBe("a {x}");
    expect(read('P = "Hi NAME, NAME!".replace("NAME", get_name(1))\n')).toMatchObject({ template: "Hi {{get_name_1}}, {{get_name_1}}!", vars: ["get_name_1"] });
    expect(read('P = "Hi NAME!".replace("NAME", "Ada")\n').template).toBe("Hi Ada!");
    expect(read('const P = "Hi {{who}}, [ASK]. {{who}}".replace(/{{who}}/g, name).replace(/\\[ASK\\]/, q);', "p.ts")).toMatchObject({ template: "Hi {{who}}, {{ASK}}. {{who}}", vars: ["who", "ASK"] });
    // the app replaces nothing here
    expect(read('const P = "Hi {who}.".replaceAll("{who}", name).replaceAll("{code}", c);', "p.ts")).toMatchObject({ template: "Hi {{who}}.", vars: ["who"] });
    // the words aren't in the text, so something else puts them there
    expect(() => read('P = "Hi.".replace("NAME", y)\n')).toThrow("a string, then .replace()");
    expect(() => read('const P = "Hi 12".replace(/\\d+/g, y);', "p.ts")).toThrow("a string, then .replace()");
  });

  it("reads a constant that is filled in, not the words that are replaced in it", () => {
    const js = 'const RULES = "Sort {POST} for {who}.";\nconst ALL = { ask: "Ask {q}." };\n';
    expect(read(js + 'export function P(post, who) {\n  return RULES.replace("{POST}", post).replaceAll("{who}", who);\n}', "p.ts")).toMatchObject({ template: "Sort {{POST}} for {{who}}.", vars: ["POST", "who"], inlined: ["RULES"] });
    expect(read(js + 'export const P = (q) => ALL.ask.replace("{q}", q).trim();', "p.ts")).toMatchObject({ template: "Ask {{q}}.", inlined: ["ALL.ask"] });
    const py = 'RULES = "Sort {post}."\n';
    expect(read(py + 'def P(post):\n    return RULES.format(post=post) + "\\nBe kind."\n')).toMatchObject({ template: "Sort {{post}}.\nBe kind.", inlined: ["RULES"] });
    expect(read(py + 'def P(post):\n    return RULES.replace("{post}", post)\n').template).toBe("Sort {{post}}.");
    // text that is made of itself, or of a text made of it
    expect(() => read("P = P.strip()\n")).toThrow("not a string");
    expect(() => read("P = Q.strip()\nQ = P.strip()\n")).toThrow("not set to a string");
    expect(() => read("const A = { ask: A.ask.trim() }; const P = A.ask.trim();", "p.ts")).toThrow("not a string");
    // a parameter of that name is the caller's to set
    expect(() => read(py + "def P(RULES):\n    return RULES.format(post=1)\n")).toThrow("not a string");
  });

  it("reads the text added after .format() or .strip()", () => {
    expect(read('P = "Hi {x}. ".format(x=1) + "More {y}."\n')).toMatchObject({ template: "Hi {{x}}. More {{y}}.", vars: ["x", "y"] });
    expect(read('R = "Be kind."\nP = ("Hi {x}. ".format(x=1) + R).strip()\n').template).toBe("Hi {{x}}. Be kind.");
    expect(read('P = "Hi {x}. ".format(x=1)\nQ = 1 + "no"\n').template).toBe("Hi {{x}}. ");
    expect(read('const P = `Hi ${x}. `.trim() + "\\nBye.";', "p.ts").template).toBe("Hi {{x}}.\nBye.");
    expect(() => read('P = "a".strip() + " b ".strip()\n')).toThrow("a string, then .strip()");
  });

  it("doesn't take the name of a prompt file for the prompt, however the app reads it", () => {
    const from = (file: string) => `P is read from the file "${file}" when the app runs. Point the test at that file`;
    for (const [code, file] of [
      ['P = Path(__file__).with_name("system.md").read_text()', "system.md"],
      ['P = (Path(__file__).parent / "prompts" / "system.md").read_text(encoding="utf-8")', "prompts/system.md"],
      ['P = open(os.path.join(os.path.dirname(__file__), "prompts/system.md")).read().strip()', "prompts/system.md"],
      ['P = load_prompt("system.prompt")', "system.prompt"],
      ['P = env.get_template("system.md.jinja").render(x=1)', "system.md.jinja"],
      ['P = files("app.prompts").joinpath("system.md").read_text()', "app/prompts/system.md"],
      ['def P():\n    with open("prompts/a.txt") as f:\n        return f.read()', "prompts/a.txt"],
      ['def P():\n    return (HERE / "a.txt").read_text()', "a.txt"],
    ]) expect(() => read(code + "\n"), code).toThrow(from(file));
    for (const [code, file] of [
      ['const P = readFileSync(path.join(__dirname, "prompts", "system.md"), "utf8");', "prompts/system.md"],
      ['const P = await readFile(new URL("./system.md", import.meta.url), "utf8");', "system.md"],
      ['const P = () => fs.readFileSync("../system.md", "utf8");', "../system.md"],
      ['const P = await Bun.file("system.txt").text();', "system.txt"],
      ['import P from "./system.md?raw";', "system.md"],
    ]) expect(() => read(code, "p.ts"), code).toThrow(from(file));
    // a file name on its own is a text, and so is a prompt that names a file
    expect(read('P = "notes.md"\n').template).toBe("notes.md");
    expect(read('P = dedent("Write the plan to notes.md")\n').template).toBe("Write the plan to notes.md");
  });
});

it("a regular expression with quotes in it opens no string", () => {
  const code = `const fence = /^[\`'"]{3}/g;
const half = total / 2; const rest = (a + b) / 3;
const el = <p>It's</p>;
const clean = (s) => s.replace(/[/"]/, "").split(/\`/);
export const systemPrompt = \`You are \${role}.\`;
`;
  expect(extractPrompt(code, "systemPrompt", "a.tsx")).toMatchObject({ template: "You are {{role}}.", line: 5 });
  expect(tokenize(code, "js").filter((t) => t.kind === "string").map((t) => code.slice(t.start, t.end))).toEqual(["'s</p>;", '""', "`You are ${role}.`"]);
});

it("a regular expression inside ${...} opens no string either", () => {
  const code = "const arg = `-t \"${test.replace(/\"/g, '\\\\\"')}\"`;\nconst rate = `${a / b} \"x\"`;\nexport const systemPrompt = \"You are here.\";\n";
  expect(tokenize(code, "js").filter((t) => t.kind === "string").map((t) => code.slice(0, t.start).split("\n").length)).toEqual([1, 2, 3]);
  expect(extractPrompt(code, "systemPrompt", "a.ts").template).toBe("You are here.");
});

describe("a string.Template", () => {
  const source = `from string import Template

T = Template("Write a poem about $topic for \${who}. It costs $5, or $$9. Answer as {\\"poem\\": ...}, {who}.")
JSON_T = string.Template('Reply with {{"a": $a}}')

def ask(topic):
    return T.substitute(topic=topic, who="you")

def short(topic):
    return Template("A poem about $topic, please.").safe_substitute(topic=topic)
`;
  const at = (name: string) => extractPrompt(source, name, "app.py");

  it("has its $name as vars, and {name} as text", () => {
    expect(at("T")).toMatchObject({ template: 'Write a poem about {{topic}} for {{who}}. It costs $5, or $9. Answer as {"poem": ...}, {who}.', vars: ["topic", "who"] });
    expect(at("JSON_T").template).toBe('Reply with {{"a": {{a}}}}');
  });

  it("is read where substitute() fills it", () => {
    expect(at("ask")).toMatchObject({ vars: ["topic", "who"], inlined: ["T"] });
    expect(at("short").template).toBe("A poem about {{topic}}, please.");
  });

  it("is not Jinja's Template", () => {
    expect(extractPrompt('from jinja2 import Template\nT = Template("Pay $price for {{ item }}")\n', "T", "app.py").template).toBe("Pay $price for {{item}}");
  });
});

it("reads a Python prompt that goes on after a backslash to its end", () => {
  const source = 'A = "You are kind. " \\\n    "Answer in one line."\nB = "Hi. " + \\\n  f"About {x}." \\\n  " Bye."\nC = "One."\n"not C"\n\ndef d(x):\n    return "You are kind. " \\\n        f"Talk about {x}."\n';
  const text = (name: string) => extractPrompt(source, name, "app.py").template;
  expect([text("A"), text("B"), text("C"), text("d")]).toEqual(["You are kind. Answer in one line.", "Hi. About {{x}}. Bye.", "One.", "You are kind. Talk about {{x}}."]);
});

describe("a Python text filled with %", () => {
  const read = (code: string) => extractPrompt(`P = ${code}\n`, "P", "app.py");

  it("has its values as vars", () => {
    expect(read('"You help %s. Write %d lines about %s, 100%% in {json}." % (company, 3, user["topic"])')).toMatchObject({
      template: "You help {{company}}. Write 3 lines about {{user}}, 100% in {json}.",
      vars: ["company", "user"],
    });
    expect(read('"Talk about %s." % topic').template).toBe("Talk about {{topic}}.");
    expect(read('"Write %d lines." % 12 + " Bye."').template).toBe("Write 12 lines. Bye.");
    expect(read('"Talk like %s." % "a pirate"').template).toBe("Talk like a pirate.");
    expect(read('("You help %(name)s. " "Cost: %(cost).2f." % {"name": n, "cost": c}).strip() + " Bye."').template).toBe("You help {{name}}. Cost: {{cost}}. Bye.");
    expect(read('"Hi %(a)s." % values').vars).toEqual(["a"]);
  });

  it("is refused when nobody can say which value goes where", () => {
    for (const code of ['"A %s and %s." % pair', '"A %s." % (a, b)', 'f"A {x} %s." % y']) expect(() => read(code)).toThrow("a string, then %");
  });
});

describe("a prompt put together with +=", () => {
  const source = `
def report(
    user, data
) -> str:
    prompt = "You are an analyst.\\n"
    prompt += f"The user is {user['name']}. "
    prompt += RULES
    prompt += """
Data:
{data}""" + "\\nBe short."
    return prompt

def sometimes(x):
    p = "You are kind."
    if x:
        p += "Be short."
    return p

def oneline(x):
    p = "You are kind."
    if x: p += "Be short."
    return p

RULES = "Use numbers.\\n"
`;
  const text = (name: string) => extractPrompt(source, name, "a.py");

  it("is read whole when every call adds the same parts", () => {
    expect(text("report")).toMatchObject({ template: "You are an analyst.\nThe user is {{user}}. Use numbers.\n\nData:\n{{data}}\nBe short.", vars: ["user", "data"], inlined: ["RULES"] });
    const js = "function ask(q: string): string {\n  let p = `You are kind.`;\n  p += ` Answer ${q}.`;\n  return p;\n}\n";
    expect(extractPrompt(js, "ask", "a.ts").template).toBe("You are kind. Answer {{q}}.");
  });

  it("takes the indent off a part in dedent()", () => {
    const py = 'def f(x):\n    p = "You are kind.\\n"\n    p += textwrap.dedent("""\\\n        Be short.\n        Talk about it.""")\n    return p\n';
    expect(extractPrompt(py, "f", "a.py").template).toBe("You are kind.\nBe short.\nTalk about it.");
  });

  it("is refused when a part is added under a condition", () => {
    for (const name of ["sometimes", "oneline"]) expect(() => text(name)).toThrow("returns p, not a string");
    expect(() => extractPrompt("function f(x) {\n  let p = 'You are kind.';\n  for (const y of x) {\n    p += y;\n  }\n  return p;\n}\n", "f", "a.js")).toThrow("returns p, not a string");
  });
});

describe("escapes in a string", () => {
  const read = (code: string, path: string) => extractPrompt(`P = ${code}\n`, "P", path).template;

  it("are the signs they stand for, in both languages", () => {
    for (const path of ["a.py", "a.ts"]) {
      expect(read(String.raw`"Don\u2019t. \u2022 caf\xe9\tend \\ \"ok\""`, path)).toBe("Don’t. • café\tend \\ \"ok\"");
    }
    expect(read(String.raw`"\U0001F600 \101 \N{BULLET} {x}"`, "a.py")).toBe("😀 A • {{x}}");
    expect(read(String.raw`f"\u2022 {x}"`, "a.py")).toBe("• {{x}}");
    expect(read(String.raw`"\u{1F600}"`, "a.ts")).toBe("😀");
    expect(read("`\\u2022 ${x} \\${y}`", "a.ts")).toBe("• {{x}} ${y}");
  });

  it("keep their backslash in Python when it means nothing, and lose it in JS", () => {
    expect(read(String.raw`"\d \$ \*"`, "a.py")).toBe(String.raw`\d \$ \*`);
    expect(read(String.raw`"\d \$ \*"`, "a.ts")).toBe("d $ *");
    expect(read("String.raw`\\d \\u2022 ${x}`", "a.ts")).toBe(String.raw`\d \u2022 {{x}}`);
    expect(read(String.raw`r"\d \u2022"`, "a.py")).toBe(String.raw`\d \u2022`);
  });
});

it("reads a getter and an overridden method of a class", () => {
  const source = "export class Agent extends Base {\n  get system() {\n    return `You are ${this.name}. Be short.`;\n  }\n  protected override intro(x: string): string {\n    return `Hello ${x}, ask me.`;\n  }\n  override readonly title = \"Write a title.\";\n}\n";
  const text = (name: string) => extractPrompt(source, name, "a.ts").template;
  expect([text("system"), text("Agent.system"), text("Agent.intro"), text("title")]).toEqual(["You are {{name}}. Be short.", "You are {{name}}. Be short.", "Hello {{x}}, ask me.", "Write a title."].map((t) => t.replace("{{name}}", "{{this_name}}")));
});

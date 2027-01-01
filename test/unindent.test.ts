import { describe, expect, it } from "vitest";
import { extractPrompt } from "../src/code.js";

const text = "\n    You are a baker.\n      - be kind to {name}\n    Bye.\n    ";
const py = (source: string) => extractPrompt(`import textwrap, inspect\n${source}\n`, "P", "a.py").template;
const ts = (source: string, name = "P") => extractPrompt(source, name, "a.ts").template;

describe("the indent of a prompt inside code", () => {
  it("is taken off as inspect.cleandoc does", () => {
    expect(py(`P = inspect.cleandoc("""${text}""")`)).toBe("You are a baker.\n  - be kind to {{name}}\nBye.");
    expect(py(`P = textwrap.dedent("""${text}""")`)).toBe("\nYou are a baker.\n  - be kind to {{name}}\nBye.\n");
  });

  it("is taken off as the template tags of npm do", () => {
    const js = text.replace("{name}", "${name}");
    const clean = "You are a baker.\n  - be kind to {{name}}\nBye.";
    for (const tag of ["dedent", "outdent", "stripIndent"]) {
      expect(ts(`const P = ${tag}\`${js}\`;\n`), tag).toBe(clean);
      expect(ts(`function P(name: string) {\n  return ${tag}\`${js}\`;\n}\n`), tag).toBe(clean);
    }
    expect(ts(`const P = stripIndents\`${js}\`;\n`)).toBe("You are a baker.\n- be kind to {{name}}\nBye.");
    expect(ts(`const P = (name: string) => oneLine\`${js}\`;\n`)).toBe("You are a baker. - be kind to {{name}} Bye.");
  });

  it("is not read when the code adds one", () => {
    expect(() => py('P = textwrap.indent("You are a baker.\\nBe kind.", "  ")')).toThrow("a string in indent()");
  });
});

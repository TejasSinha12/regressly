import { describe, expect, it } from "vitest";
import { extractPrompt } from "../src/code.js";

const py = (body: string, before = "") => extractPrompt(`${before}def build(name, vip):\n${body.split("\n").map((l) => (l ? `    ${l}` : l)).join("\n")}\n\nOTHER = "x"\n`, "build", "a.py");
const ts = (body: string) => extractPrompt(`export function build(name: string, vip: boolean) {\n${body}\n}\n`, "build", "a.ts");

describe("a prompt gathered line by line in a list", () => {
  it("is read in Python", () => {
    const found = py('parts = ["You are a baker."]\n\nparts.append(f"You talk to {name}.")\nparts.append(\n    "Be kind. "\n    "Be brief."\n)\nreturn "\\n".join(parts)');
    expect(found.template).toBe("You are a baker.\nYou talk to {{name}}.\nBe kind. Be brief.");
    expect(found.vars).toEqual(["name"]);
    expect(py('lines: list[str] = []\nlines.append("You are a baker.")\nlines.extend(["Be kind.", "Be brief."])\nlines += ["Never guess."]\nreturn "\\n".join(lines).strip()').template).toBe("You are a baker.\nBe kind.\nBe brief.\nNever guess.");
  });

  it("is read in JS and TS", () => {
    const found = ts('  const parts: string[] = ["You are a baker."];\n  parts.push(`You talk to ${name}.`);\n  parts.push("Be kind.", "Be brief.");\n  return parts.join("\\n");');
    expect(found.template).toBe("You are a baker.\nYou talk to {{name}}.\nBe kind.\nBe brief.");
    expect(found.vars).toEqual(["name"]);
  });

  it("is read when it is joined into a variable first", () => {
    expect(py('parts = ["You are a baker."]\nparts.append(f"You talk to {name}.")\nprompt = "\\n".join(parts)\nlog(prompt)\nreturn prompt').template).toBe("You are a baker.\nYou talk to {{name}}.");
    expect(ts('  const parts = ["You are a baker."];\n  parts.push(`You talk to ${name}.`);\n  const prompt = parts.join("\\n");\n  return prompt;').template).toBe("You are a baker.\nYou talk to {{name}}.");
    expect(() => py('parts = ["You are a baker."]\nif vip:\n    parts.append("Be extra kind.")\nprompt = "\\n".join(parts)\nreturn prompt')).toThrow("built with code");
  });

  it("has the constants in it filled in, and a local of the same name left to the test", () => {
    const rules = 'RULES = "Never guess a price."\n\n';
    expect(py('parts = ["You are a baker."]\nparts.append(RULES)\nreturn "\\n".join(parts)', rules).template).toBe("You are a baker.\nNever guess a price.");
    expect(py('parts = ["You are a baker."]\nRULES = load(name)\nparts.append(RULES)\nreturn "\\n".join(parts)', rules).template).toBe("You are a baker.\n{{RULES}}");
  });

  it("is not read when a line isn't always there, or the list is changed another way", () => {
    for (const body of [
      'parts = ["You are a baker."]\nif vip:\n    parts.append("Be extra kind.")\nreturn "\\n".join(parts)',
      'parts = ["You are a baker."]\nif vip: parts.append("Be extra kind.")\nreturn "\\n".join(parts)',
      'parts = ["You are a baker."]\nfor n in name:\n    parts.append(n)\nreturn "\\n".join(parts)',
      'parts = ["You are a baker."]\nparts.insert(0, "Hi.")\nreturn "\\n".join(parts)',
      'parts = ["You are a baker."]\nadd_rules(parts)\nreturn "\\n".join(parts)',
      'parts = ["You are a baker."] + rules(name)\nreturn "\\n".join(parts)',
      'parts = [f"- {n}" for n in name]\nparts.append("Be kind to them.")\nreturn "\\n".join(parts)',
    ])
      expect(() => py(body), body).toThrow();
    expect(() => ts('  const parts = ["You are a baker."];\n  if (vip) parts.push("Be extra kind.");\n  return parts.join("\\n");')).toThrow("a list with code in it, joined");
    expect(() => ts('  const parts = ["You are a baker."];\n  names.forEach((n) => {\n    parts.push(n);\n  });\n  return parts.join("\\n");')).toThrow("a list with code in it, joined");
  });
});

describe("a prompt that is cut", () => {
  it("is not read as if it were whole", () => {
    expect(() => extractPrompt('P = "You are a baker. Be kind."[:17]\n', "P", "a.py")).toThrow("a string, then [...]");
    expect(() => extractPrompt('const P = "You are a baker"[0];\n', "P", "a.ts")).toThrow("a string, then [...]");
    expect(extractPrompt('P = "You are a baker."\n[print(x) for x in y]\n', "P", "a.py").template).toBe("You are a baker.");
  });
});

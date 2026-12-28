import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { parseSuite } from "../src/suite.js";
import { yamlProblem } from "../src/yaml-error.js";

const problem = (text: string) => {
  try {
    parse(text);
  } catch (error) {
    return yamlProblem(error, text);
  }
  throw new Error("this is valid YAML");
};

describe("a YAML mistake", () => {
  it("is shown on its line, with the line before it and how to fix it", () => {
    expect(problem("model: echo\nprompt: Note: be kind\n")).toBe('Nested mappings are not allowed in compact mappings, at line 2 (a ": " inside a text starts a new key; put quotes around the text)\n\n  1 | model: echo\n> 2 | prompt: Note: be kind\n');
    expect(problem("cases:\n\t- name: x\n")).toContain("(indent with spaces)");
    expect(problem("cases:\n  - name: x\n    vars: { q: 1 }\n   expect: []\n")).toContain(">  4 |    expect: []".replace(">  4", "> 4"));
    expect(problem("a: { path: items[0].sku }\n")).toContain('put quotes around that text, e.g. path: "items[0].sku"');
  });

  it("points at the quote or bracket that was opened, not at the end of the file", () => {
    const rest = "cases:\n  - name: it's fine\n    vars: { q: \"yes\" }\n";
    expect(problem(`model: echo\nprompt: "Say hi\n${rest.replaceAll('"', "")}`)).toContain('a " is never closed, at line 2\n\n  1 | model: echo\n> 2 | prompt: "Say hi');
    expect(problem(`model: echo # [ or {\nexpect: [{ contains: "]" }\n${rest}`)).toContain("a [ is never closed, at line 2");
    expect(problem("vars: { a: 1\n")).toContain("a { is never closed, at line 1");
  });

  it("is told the same way for tests and for the settings", () => {
    expect(() => parseSuite("cases: [\n", "a.yaml")).toThrow("a.yaml is not valid YAML: a [ is never closed, at line 1");
    expect(() => parseConfig("model: a: b\n", ".regressly.yaml")).toThrow("> 1 | model: a: b");
    // a very long line is cut
    expect(problem(`a: b: ${"x".repeat(500)}\n`).length).toBeLessThan(320);
  });
});

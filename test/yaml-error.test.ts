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
  it("says what to do about the slips of a test file", () => {
    const said = (yaml: string) => problem(yaml).split("\n")[0];
    expect(said("prompt: x\n---\nprompt: y\n")).toBe("the file has multiple documents, at line 2 (a test file is one document: move what comes after the --- to a file of its own)");
    expect(said("- contains: x\n  contains: y\n")).toBe("Map keys must be unique, at line 2 (the key is there twice; remove one, or start a new list item with a dash)");
    expect(said("a: *bold*\n")).toContain('a "*" at the start of a text has a meaning in YAML; put quotes around the text');
    for (const text of ["@you", "%d things", "`hi`"]) expect(said(`a: ${text}\n`)).toContain("(put quotes around the text)");
    expect(said("a: |You are kind\n")).toContain("the text starts on the next line, indented");
    expect(said('a: "Hi" there\n')).toContain("quotes must go around the whole text");
    expect(said('a: "\\d+"\n')).toContain("use single quotes, or none");
  });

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

  it("is a word with a ! that YAML would drop from the text", () => {
    expect(() => parseSuite("prompt: !important Be kind.\ncases: [{ name: a }]\n", "a.yaml")).toThrow('a.yaml is not valid YAML: Unresolved tag: !important, at line 1 (a "!" at the start of a text has a meaning in YAML; put quotes around the text)');
    expect(parseSuite("prompt: !!str 12\nexpect: [{ contains: 1 }]\ncases: [{ name: a }]\n", "a.yaml").prompt).toBe("12");
  });

  it("is a text cut at its #", () => {
    const suite = (check: string) => () => parseSuite(`prompt: x\ncases:\n  - name: a\n    expect:\n      - ${check}\n`, "a.yaml");
    expect(suite("contains: order #1042 is late")).toThrow('a.yaml: "order #1042" is cut at the #, which starts a comment in YAML; put quotes around the text');
    for (const fine of ['contains: "order #1042"', "contains: order # 1 is enough", "contains: order #todo more", "max-words: 5 #1"]) expect(suite(fine)).not.toThrow();
  });

  it("is told the same way for tests and for the settings", () => {
    expect(() => parseSuite("cases: [\n", "a.yaml")).toThrow("a.yaml is not valid YAML: a [ is never closed, at line 1");
    expect(() => parseConfig("model: a: b\n", ".regressly.yaml")).toThrow("> 1 | model: a: b");
    // a very long line is cut
    expect(problem(`a: b: ${"x".repeat(500)}\n`).length).toBeLessThan(320);
  });
});

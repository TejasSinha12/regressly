import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { asJinja, fillJinja, jinjaVars } from "../src/jinja.js";
import { requestOf } from "../src/run.js";
import { parseSuite } from "../src/suite.js";

// made by the real Jinja: scripts/jinja-texts.py
const real = JSON.parse(readFileSync(new URL("fixtures/jinja/texts.json", import.meta.url), "utf8")) as { vars: Record<string, unknown>[]; texts: { template: string; filled: string[] }[] };
/** Vars as a suite holds them: all text. */
const asText = (vars: Record<string, unknown>) => Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, typeof v === "string" ? v : v === null ? "" : JSON.stringify(v)]));

const suite = (text: string, vars: string, ref = "{ file: ../prompts/a.j2, jinja: true }") =>
  parseSuite(`model: anthropic:claude-haiku-5-5\nprompt: ${ref}\ncases: [{ name: one, vars: ${vars}, expect: [{ contains: x }] }]\n`, "regressly/a.yaml", { read: () => text });

describe("a prompt file in Jinja", () => {
  for (const { template, filled } of real.texts) {
    it(`is filled in as Jinja does: ${JSON.stringify(template).slice(0, 60)}`, () => {
      expect(real.vars.map((vars) => fillJinja(asJinja(template), asText(vars)).text)).toEqual(filled);
    });
  }

  it("is sent with the parts a case's vars choose", () => {
    const text = "Sort the ticket.\n{% if vip %}\nAnswer {{ name }} first.\n{% endif %}\nOne word.\n";
    const sent = (vars: string) => {
      const s = suite(text, vars);
      return requestOf(s, s.cases[0]).prompt;
    };
    expect(sent("{ vip: true, name: Ada }")).toBe("Sort the ticket.\n\nAnswer Ada first.\n\nOne word.");
    // the name is not needed when its part is left out
    expect(sent("{ vip: false }")).toBe("Sort the ticket.\n\nOne word.");
    // a value is put in as it is, also when it looks like a placeholder
    expect(sent('{ vip: true, name: "{{ vip }}" }')).toContain("Answer {{ vip }} first.");
  });

  it("names every var it needs, in ifs too, and a case must set those it gets to", () => {
    expect(jinjaVars("{% if a and b == 'x' %}{{ c }}{% elif not d %}{{ e | upper }}{% endif %}")).toEqual(["a", "b", "c", "d", "e | upper"]);
    expect(() => suite("{% if vip %}{{ name }}{% endif %}", "{ x: 1 }")).toThrow('no var called "vip"');
    expect(() => suite("{% if vip %}{{ name }}{% endif %}", "{ vip: true }")).toThrow('no var called "name"');
    // an expression is the var of that very name
    expect(() => suite('{{ items | join(", ") }}', "{ x: 1 }")).toThrow('no var called "items | join(", ")"');
  });

  it("is refused when it holds another tag, by name", () => {
    expect(() => suite("{% for x in xs %}{{ x }}{% endfor %}", "{ xs: [] }")).toThrow("../prompts/a.j2 is a template with {% for x in xs %}, which only the app fills in. jinja: true reads");
    for (const [text, says] of [
      ["{% if a > 2 %}A{% endif %}", "{% if a > 2 %}"],
      ["{% if a | length %}A{% endif %}", "{% if a | length %}"],
      ["{% if a %}A{% else %}B{% elif b %}C{% endif %}", "{% elif b %}"],
      ["{% if a %}A", "no {% endif %}"],
      ["A{% endif %}", "{% endif %}"],
      ["{% if a == 'x %}A{% endif %}", "{% if a == 'x %}"],
    ])
      expect(() => asJinja(text), text).toThrow(says);
  });

  it("is only for files, and not together with format", () => {
    for (const ref of ["{ file: ../p.txt, jinja: yes please }", "{ file: ../p.py, name: P, jinja: true }", "{ file: ../p.txt, jinja: true, format: true }"])
      expect(() => suite("Hi", "{ x: 1 }", ref), ref).toThrow('"jinja" is true for a prompt file');
    // without it, the tags are the prompt's own text
    expect(suite("{% if a %}Hi{% endif %}", "{ x: 1 }", "{ file: ../p.txt }").prompt).toBe("{% if a %}Hi{% endif %}");
  });
});

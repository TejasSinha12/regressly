import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { asJinja, fillJinja, jinjaVars } from "../src/jinja.js";
import { requestOf } from "../src/run.js";
import { parseSuite } from "../src/suite.js";

// made by the real Jinja: scripts/jinja-texts.py
const real = JSON.parse(readFileSync(new URL("fixtures/jinja/texts.json", import.meta.url), "utf8")) as { vars: Record<string, unknown>[]; texts: { template: string; filled: string[] }[]; blocks: { template: string; trim: boolean; lstrip: boolean; filled: string[] }[] };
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

  it("loses the lines of its tags as it does with the app's trim_blocks and lstrip_blocks", () => {
    for (const { template, trim, lstrip, filled } of real.blocks) {
      expect(real.vars.map((vars) => fillJinja(asJinja(template, undefined, undefined, { trim, lstrip }), asText(vars)).text), JSON.stringify({ template, trim, lstrip })).toEqual(filled);
    }
    const s = suite("A\n  {% if x %}\nB\n  {% endif %}\nC", "{ x: 1 }", "{ file: ../prompts/a.j2, jinja: { trim-blocks: true, lstrip-blocks: true } }");
    expect(requestOf(s, s.cases[0]).prompt).toBe("A\nB\nC");
    expect(() => suite("A", "{ x: 1 }", "{ file: ../prompts/a.j2, jinja: { trim: true } }")).toThrow("jinja: { trim-blocks: true, lstrip-blocks: true }");
  });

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
    expect(jinjaVars("{% if a and b == 'x' %}{{ c }}{% elif not d %}{{ e | wordwrap }}{{ f | join(g) }}{% endif %}")).toEqual(["a", "b", "c", "d", "e | wordwrap", "f", "g"]);
    expect(() => suite("{% if vip %}{{ name }}{% endif %}", "{ x: 1 }")).toThrow('no var called "vip"');
    expect(() => suite("{% if vip %}{{ name }}{% endif %}", "{ vip: true }")).toThrow('no var called "name"');
    // another filter makes it the var of that very name, and a case can always set one
    expect(() => suite("{{ items | wordwrap }}", "{ x: 1 }")).toThrow('no var called "items | wordwrap"');
    const s = suite("{{ day | upper }} {{ day | title }}", '{ "day | upper": MON, "day | title": Mon }');
    expect(requestOf(s, s.cases[0]).prompt).toBe("MON Mon");
  });

  it("repeats a part for each item of a list, written in the case", () => {
    const text = "{% for t in threads %}\n- {{ t.title }} by {{ t.author }}\n{%- else %}No threads.{% endfor %}";
    const sent = (vars: string) => {
      const s = suite(text, vars);
      return requestOf(s, s.cases[0]).prompt;
    };
    expect(sent("{ threads: [{ title: Broken, author: Ada }, { title: Slow, author: Bo }] }")).toBe("\n- Broken by Ada\n- Slow by Bo");
    expect(sent("{ threads: [] }")).toBe("No threads.");
    // the names a loop makes are its own
    expect(jinjaVars("{% for a, b in rows %}{{ a }}{{ b.c }}{{ loop.index }}{{ d }}{% endfor %}{{ a }}")).toEqual(["rows", "d", "a"]);
    expect(() => sent("{ threads: [{ title: Broken }] }")).toThrow('no var called "t.author"');
    expect(() => sent("{ threads: Broken }")).toThrow('the prompt repeats a part for each of "threads", so give it a list, e.g. threads: [a, b]');
    expect(() => suite("{% for a, b in rows %}{{ a }}{% endfor %}", "{ rows: [1, 2] }")).toThrow('reads a, b from each of "rows", so give it a list of lists with 2 values each');
    // a map holds user.name, and so does a var of that name
    expect(suite("{{ user.name }}", "{ user: { name: Ada } }")).toBeTruthy();
    expect(suite("{{ user.name }}", "{ user.name: Ada }")).toBeTruthy();
  });

  it("reads the files it includes, from its own folder or one above it", () => {
    const files: Record<string, string> = {
      "prompts/system/main.md.jinja": 'You help {{ name }}.\n{% include "system/rules.md" %}\n{% for t in tasks %}{% include \'task.j2\' %}{% endfor %}End.',
      "prompts/system/rules.md": "{%- if strict %}\nCite a source.\n{%- endif %}\n",
      "prompts/system/task.j2": "- {{ t }} for {{ name }};",
      "prompts/loop.j2": '{% include "loop.j2" %}',
      "prompts/lost.j2": '{% include "gone.j2" %}',
      "prompts/out.j2": '{% include "../../../etc/passwd" %}',
    };
    const read = (path: string) => {
      if (!(path in files)) throw new Error("no such file");
      return files[path];
    };
    const load = (ref: string) => parseSuite(`model: anthropic:claude-haiku-5-5\nprompt: { file: ../prompts/${ref}, jinja: true }\ncases: [{ vars: { name: Ada, strict: true, tasks: [sort, tidy] }, expect: [{ contains: x }] }]\n`, "regressly/a.yaml", { read });
    const s = load("system/main.md.jinja");
    expect(requestOf(s, s.cases[0]).prompt).toBe("You help Ada.\n\nCite a source.\n- sort for Ada;- tidy for Ada;End.");
    expect(() => load("loop.j2")).toThrow("includes itself, through loop.j2");
    expect(() => load("lost.j2")).toThrow("includes gone.j2, which could not be found next to it or in a folder above it");
    expect(() => load("out.j2")).toThrow("could not be found");
  });

  it("is refused when it holds another tag, by name", () => {
    expect(() => suite("{% include 'b.j2' %}", "{ xs: [] }")).toThrow("../prompts/a.j2 is a template that includes itself, through b.j2");
    expect(() => suite("{% call a() %}", "{ xs: [] }")).toThrow("../prompts/a.j2 is a template with {% call a() %}, which only the app fills in. jinja: true reads");
    for (const [text, says] of [
      ["{% if a | groupby('x') %}A{% endif %}", "{% if a | groupby('x') %}"],
      ["{% if a | filesizeformat == 3 %}A{% endif %}", "{% if a | filesizeformat == 3 %}"],
      ["{% if a | upper('x') %}A{% endif %}", "{% if a | upper('x') %}"],
      ["{% if a in ['x' %}A{% endif %}", "{% if a in ['x' %}"],
      ["{% if a not %}A{% endif %}", "{% if a not %}"],
      ["{% if a %}A{% else %}B{% elif b %}C{% endif %}", "{% elif b %}"],
      ["{% if a %}A", "no {% endif %}"],
      ["{% for a in b %}A", "no {% endfor %}"],
      ["{% for a in b | groupby('x') %}A{% endfor %}", "{% for a in b | groupby('x') %}"],
      ["{% for a in b if a | groupby('x') %}A{% endfor %}", "{% for a in b if a | groupby('x') %}"],
      ["{% for a, c in b.items()[:2] %}A{% endfor %}", "{% for a, c in b.items()[:2] %}"],
      ["{% if a %}A{% endfor %}", "{% endfor %}"],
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

describe("what a filter is given", () => {
  const filled = (text: string, vars: Record<string, string>) => fillJinja(asJinja(text), vars).text;

  it("can have its name, and tojson an indent", () => {
    const order = { order: '{"id": 7, "items": ["lamp", {"n": 1}], "notes": []}' };
    const spread = '{\n  "id": 7,\n  "items": [\n    "lamp",\n    {\n      "n": 1\n    }\n  ],\n  "notes": []\n}';
    expect(filled("{{ order | tojson(indent=2) }}", order)).toBe(spread);
    expect(filled("{{ order | tojson(2) }}", order)).toBe(spread);
    expect(filled("{{ order | tojson }}", order)).toBe('{"id": 7, "items": ["lamp", {"n": 1}], "notes": []}');
    expect(filled("{{ a | default(default_value='none') }}", {})).toBe("none");
  });

  it("default(x, true) fills in for an empty value too", () => {
    const text = "{{ tone | default('calm', true) }}/{{ tone | default('calm', boolean=true) }}/{{ tone | default('calm') }}/{{ tone | d('calm') }}";
    expect(filled(text, { tone: "" })).toBe("calm/calm//");
    expect(filled(text, { tone: "warm" })).toBe("warm/warm/warm/warm");
    expect(fillJinja(asJinja(text), {})).toEqual({ text: "calm/calm/calm/calm", missing: [] });
  });

  it("changes the words of a text, and takes the ends of a list", () => {
    expect(filled("{{ t | title }}|{{ t | capitalize }}|{{ t | replace('re-run', 'test') | safe }}", { t: "it's a re-run (of ADA)" })).toBe("It's A Re-Run (Of Ada)|It's a re-run (of ada)|it's a test (of ADA)");
    expect(filled("{{ l | first }}{{ l | last }}{{ l | first | upper }}{% if l | last == 'c' %}!{% endif %}", { l: '["a", "b", "c"]' })).toBe("acA!");
    expect(filled("[{{ l | first }}]", { l: "[]" })).toBe("[]");
  });

  it("is refused under a name the filter doesn't have", () => {
    expect(() => asJinja("{% if a | tojson(size=2) %}A{% endif %}")).toThrow("{% if a | tojson(size=2) %}");
  });
});

describe("{% raw %} in a Jinja prompt", () => {
  const filled = (text: string, blocks = {}) => fillJinja(asJinja(text, undefined, undefined, blocks), { name: "Ada" }).text;

  it("keeps what is inside as it is written", () => {
    expect(filled("{{ name }}: {% raw %}{{ name }} {% if %} {# x #}{% endraw %} {{ name }}")).toBe("Ada: {{ name }} {% if %} {# x #} Ada");
    expect(jinjaVars("{% raw %}{{ a }}{% endraw %}{{ b }}{% raw %}{{ c }}{% endraw %}")).toEqual(["b"]);
  });

  it("minds the white space signs and settings", () => {
    expect(filled("A {%- raw -%} {{ x }} {%- endraw -%} B")).toBe("A{{ x }}B");
    expect(filled("{% raw %}\n{{ x }}\n{% endraw %}\nB", { trim: true })).toBe("\n{{ x }}\nB");
  });

  it("must end", () => {
    expect(() => asJinja("{% raw %}{{ a }}")).toThrow("no {% endraw %}");
  });
});

describe("with and block", () => {
  const filled = (template: string, vars: Record<string, string> = {}) => fillJinja(asJinja(template), vars).text;

  it("give names to one part only", () => {
    const template = "{% for o in orders %}{% with id=o.id, tone = 'kind, calm' %}{{ id }} ({{ tone }}) {% endwith %}{% endfor %}{{ id }}";
    expect(filled(template, { orders: '[{"id":1},{"id":2}]', id: "outer" })).toBe("1 (kind, calm) 2 (kind, calm) outer");
    expect(jinjaVars(template)).toEqual(["orders", "id"]);
    // a value sees the names outside, not its neighbor
    expect(filled("{% with a=b, b=a %}{{ a }}{{ b }}{% endwith %}", { a: "1", b: "2" })).toBe("21");
    expect(filled("{% with %}{% set x = 'in' %}{{ x }}{% endwith %}{{ x }}", { x: "out" })).toBe("inout");
  });

  it("print a block where it stands", () => {
    expect(filled("Be an expert in {% block expert %}baking{% endblock %}.{% block rest %}{% endblock rest %} Hi {{ name }}.", { name: "Ada" })).toBe("Be an expert in baking. Hi Ada.");
    expect(filled("{% for r in rules %}{% block rule scoped %}- {{ r }} {% endblock %}{% endfor %}", { rules: '["a","b"]' })).toBe("- a - b ");
  });

  it("are refused when they can't be read", () => {
    expect(() => asJinja("{% with a %}x{% endwith %}")).toThrow("a template with {% with a %}, which only the app fills in");
    expect(() => asJinja("{% with a=1 %}x")).toThrow("a template with a {% with %} that has no {% endwith %}");
    expect(() => asJinja("{% for r in rules %}{% block rule %}{{ r }}{% endblock %}{% endfor %}")).toThrow("{% block rule %}");
    expect(() => asJinja("{% if a %}x")).toThrow("a template with an {% if %} that has no {% endif %}");
  });
});

describe("extends", () => {
  const files: Record<string, string> = {
    "base.j2": "You are {% block role %}an assistant{% endblock %}.\n{% block rules %}Be kind.{% endblock %}\n{{ tone }}",
    "mid.j2": "{% extends 'base.j2' %}{% block rules %}Be brief.{% endblock %}",
    "loop.j2": "{% extends 'loop.j2' %}",
  };
  const include = (path: string) => (path in files ? { text: files[path], at: path } : undefined);
  const filled = (template: string, vars: Record<string, string> = {}) => fillJinja(asJinja(template, include, "main.j2"), vars).text;

  it("puts the blocks of a template into the one it is built on", () => {
    expect(filled('{# baker #}\n{% extends "base.j2" %}\n{% set tone = "Warm." %}\nnever printed\n{% block role %}a {{ kind }} baker{% endblock %}', { kind: "calm" })).toBe("You are a calm baker.\nBe kind.\nWarm.");
    expect(jinjaVars('{% extends "base.j2" %}{% block role %}a {{ kind }} baker{% endblock %}', include, "main.j2")).toEqual(["kind", "tone"]);
  });

  it("works over several templates, where the nearest block wins", () => {
    expect(filled('{% extends "mid.j2" %}{% block role %}a cook{% endblock %}', { tone: "x" })).toBe("You are a cook.\nBe brief.\nx");
    expect(filled('{% extends "mid.j2" %}{% block rules %}Be loud.{% endblock %}', { tone: "x" })).toBe("You are an assistant.\nBe loud.\nx");
  });

  it("is refused when it can't be read", () => {
    expect(() => filled('{% extends "nope.j2" %}')).toThrow("a template that extends nope.j2, which could not be found");
    expect(() => filled('{% extends "loop.j2" %}')).toThrow("a template that extends itself, through loop.j2");
    expect(() => filled('{% extends "base.j2" %}{% block role %}{{ super() }} too{% endblock %}')).toThrow("{{ super() }}");
    expect(() => filled('Hi. {% extends "base.j2" %}')).toThrow("{% extends");
  });

  it("takes macros from another file, as the real Jinja does", () => {
    const files: Record<string, string> = {
      "parts.j2": "{% set mark = '!' %}{% macro greet(who, end=mark) %}Hi {{ who }}{{ end }}{% endmacro %}{% macro row(a, b) %}{{ greet(a) }}{{ b }}{% endmacro %}",
      "a.j2": "{% from 'parts.j2' import greet, row as line %}{{ greet(name) }}{{ line('x', 2) }}{{ greet('y', end='?') }}",
      "b.j2": "{% import \"parts.j2\" as parts %}{{ parts.greet(name) | upper }}{% for n in ['p', 'q'] %}{{ parts.row(n, loop.index) }}{% endfor %}",
    };
    const include = (path: string) => (files[path] === undefined ? undefined : { text: files[path], at: path });
    const filled = (text: string) => fillJinja(asJinja(text, include), { name: "Ada" });
    expect(filled(files["a.j2"])).toEqual({ text: "Hi Ada!Hi x!2Hi y?", missing: [] });
    expect(filled(files["b.j2"])).toEqual({ text: "HI ADA!Hi p!1Hi q!2", missing: [] });
    expect(jinjaVars(files["a.j2"], include)).toEqual(["name"]);
    expect(() => filled("{% from 'parts.j2' import nope %}")).toThrow("{% from 'parts.j2' import nope %}");
    expect(() => filled("{% from 'gone.j2' import greet %}")).toThrow("a template that imports gone.j2, which could not be found");
  });

  it("says what is wrong with a call of a macro", () => {
    const filled = (text: string) => fillJinja(asJinja(`{% macro a(x) %}{{ x }}{% endmacro %}${text}`), {});
    expect(() => filled("{{ a(1, 2) }}")).toThrow("gives the macro a 2 values, and it takes 1");
    expect(() => filled("{{ a(y=2) }}")).toThrow('gives the macro a "y", which it doesn\'t take');
    // a function of the app's own is still a var of that very name
    expect(filled("{{ now() }}").missing).toEqual(["now()"]);
  });
});

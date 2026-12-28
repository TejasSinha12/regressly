import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { TYPES } from "../src/checks.js";
import { KEYS } from "../src/config.js";
import { LANGUAGES } from "../src/language.js";
import { schemaErrors, validateSchema } from "../src/schema.js";
import { CASE_KEYS, EFFORTS, SUITE_KEYS } from "../src/suite.js";

const load = (name: string) => JSON.parse(readFileSync(`schemas/${name}.json`, "utf8"));
const file = load("test-file");
const settings = load("settings");
const keys = (schema: { properties: object }) => Object.keys(schema.properties).sort();

describe("the schemas editors use", () => {
  it("know every setting and check regressly knows, and no other", () => {
    expect(keys(file)).toEqual([...SUITE_KEYS].sort());
    expect(keys(file.definitions.case)).toEqual([...CASE_KEYS].sort());
    expect(keys(file.definitions.check)).toEqual([...TYPES].sort());
    expect(keys(settings)).toEqual([...KEYS].sort());
    expect(file.properties.effort.enum).toEqual([...EFFORTS]);
    expect(file.definitions.language.anyOf[0].enum).toEqual(Object.keys(LANGUAGES));
  });

  it("accept every example's test files", () => {
    validateSchema(file);
    let seen = 0;
    for (const name of readdirSync("examples", { recursive: true, encoding: "utf8" })) {
      if (!/regressly[\\/][^\\/]+\.yaml$/.test(name)) continue;
      seen++;
      expect(schemaErrors(file, parse(readFileSync(join("examples", name), "utf8"))), name).toEqual([]);
    }
    expect(seen).toBeGreaterThan(4);
  });

  const errors = (yaml: string) => schemaErrors(file, parse(yaml));

  it("accept a prompt in parts", () => {
    const parts = (list: string) => errors(`system: ${list}\nprompt: Hi\ncases: [{ expect: [{ contains: Hi }] }]`);
    expect(parts("[Be kind., { file: a.md }, { file: a.yaml, name: b.c, format: true }]")).toEqual([]);
    expect(parts("[]")).not.toEqual([]);
    expect(parts("[{ path: a.md }]")).not.toEqual([]);
  });

  it("accept every form a check can take", () => {
    const checks = `
- contains: 30
- not-contains: [a, b]
- contains-any: "{{must}}"
- one-of: [yes, 2]
- max-words: "{{limit}}"
- json: [a]
- json-schema: { file: ../app/models.py, name: Ticket }
- json-field: { path: "items[*].price", min: 1, max: 5 }
- similar-to: { text: hello, threshold: 0.4 }
- language: [en, "{{lang}}"]
- max-cost: $0.002
- tool-call: { name: a, args: { id: { regex: "^1" } }, times: 2 }
- no-tool-call: true
- judge: is polite`;
    expect(errors(`prompt: { file: ../app/p.py, name: ask, return: 2 }\nx-note: mine\ncases: [{ file: a.csv }, { name: 404, vars: { a: { file: b.txt } }, tool-results: [[{ call: a, result: 1 }]] }]\nexpect:${checks}`)).toEqual([]);
  });

  it("mark a misspelled setting or check, and a wrong value", () => {
    expect(errors("prompt: hi\ncase: [{}]")).not.toEqual([]);
    expect(errors("prompt: hi\ncases: [{ name: a, expects: [] }]")).not.toEqual([]);
    expect(errors("prompt: hi\nexpect: [{ contain: hi }]\ncases: [{ name: a }]")).not.toEqual([]);
    expect(errors("prompt: hi\nexpect: [{ language: english }]\ncases: [{ name: a }]")).not.toEqual([]);
    expect(schemaErrors(settings, parse("budgets: 1"))).not.toEqual([]);
    expect(schemaErrors(settings, parse("model: echo\nmax-slower: 50%\nbudget: $0.50\ntests: a\nprices: { 'openai:x': { input: 1, output: 4 } }"))).toEqual([]);
  });
});

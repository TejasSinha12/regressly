import { describe, expect, it } from "vitest";
import { parseCheck, runCheck } from "../src/checks.js";
import { schemaErrors, validateSchema } from "../src/schema.js";

const ticket = {
  type: "object",
  required: ["category", "priority", "tags"],
  additionalProperties: false,
  properties: {
    category: { enum: ["billing", "bug", "other"] },
    priority: { type: "integer", minimum: 1, maximum: 5 },
    summary: { type: "string", maxLength: 20 },
    tags: { type: "array", minItems: 1, items: { type: "string", pattern: "^[a-z-]+$" } },
  },
};

describe("json-schema", () => {
  it("accepts an answer that fits", () => {
    expect(schemaErrors(ticket, { category: "bug", priority: 2, tags: ["login"] })).toEqual([]);
  });

  it("names every place the answer breaks the schema", () => {
    const errors = schemaErrors(ticket, { category: "sales", priority: 2.5, summary: "x".repeat(25), tags: ["Bad Tag"], extra: 1 });
    expect(errors).toEqual([
      '$.category must be one of "billing", "bug", "other", got "sales"',
      "$.priority must be an integer, got number",
      "$.summary is 25 characters, longer than 20",
      "$.tags[0] does not match /^[a-z-]+$/",
      '$ has "extra", which the schema does not allow',
    ]);
    expect(schemaErrors(ticket, { category: "bug" })).toEqual(['$ is missing "priority"', '$ is missing "tags"']);
    expect(schemaErrors({ type: ["string", "null"] }, null)).toEqual([]);
    expect(schemaErrors({ type: "number", exclusiveMinimum: 0 }, 0)).toEqual(["$ is 0, must be above 0"]);
  });

  it("refuses schema keywords it does not understand instead of skipping them", () => {
    expect(() => validateSchema({ type: "object", oneOf: [] })).toThrow(/"oneOf"/);
    expect(() => validateSchema({ type: "text" })).toThrow(/unknown type "text"/);
    expect(() => validateSchema({ properties: { a: { pattern: "(" } } })).toThrow(/schema.properties.a.pattern/);
    expect(() => parseCheck({ "json-schema": { minLenght: 3 } }, "f.yaml, case 1")).toThrow(/f.yaml, case 1: schema uses "minLenght"/);
  });

  it("works as a check on fenced JSON and shows at most three reasons", () => {
    const check = parseCheck({ "json-schema": ticket }, "t");
    expect(runCheck(check, '```json\n{"category":"bug","priority":1,"tags":["ui"]}\n```').pass).toBe(true);
    expect(runCheck(check, "Sure! Here you go").reason).toMatch(/not valid JSON/);
    const bad = runCheck(check, '{"category":"x","priority":"high","tags":[],"a":1,"b":2}');
    expect(bad.pass).toBe(false);
    expect(bad.reason).toMatch(/\(and 2 more\)$/);
  });
});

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
    expect(() => validateSchema({ type: "object", unevaluatedProperties: false })).toThrow(/"unevaluatedProperties"/);
    expect(() => validateSchema({ type: "string", format: "phone" })).toThrow(/unknown format "phone"/);
    expect(() => validateSchema({ properties: { a: { $ref: "#/$defs/Gone" } } })).toThrow(/schema.properties.a: "\$ref" points to "#\/\$defs\/Gone"/);
    expect(() => validateSchema({ anyOf: [] })).toThrow(/anyOf must be a list/);
    expect(() => validateSchema({ type: "text" })).toThrow(/unknown type "text"/);
    expect(() => validateSchema({ properties: { a: { pattern: "(" } } })).toThrow(/schema.properties.a.pattern/);
    expect(() => parseCheck({ "json-schema": { minLenght: 3 } }, "f.yaml, case 1")).toThrow(/f.yaml, case 1: schema uses "minLenght"/);
  });

  it("follows $ref into $defs, as Pydantic writes nested models, also when a model holds itself", () => {
    const tree = {
      $defs: { Node: { type: "object", required: ["name"], properties: { name: { type: "string" }, children: { type: "array", items: { $ref: "#/$defs/Node" } } } } },
      $ref: "#/$defs/Node",
    };
    expect(() => validateSchema(tree)).not.toThrow();
    expect(schemaErrors(tree, { name: "a", children: [{ name: "b", children: [] }] })).toEqual([]);
    expect(schemaErrors(tree, { name: "a", children: [{ name: "b", children: [{ name: 3 }] }] })).toEqual(["$.children[0].children[0].name must be a string, got number"]);
    // points only at itself: says nothing, and must end
    expect(schemaErrors({ $defs: { A: { anyOf: [{ $ref: "#/$defs/A" }] } }, $ref: "#/$defs/A" }, 1)).toEqual([]);
  });

  it("explains a value that fits no shape of a union by the one it was meant to be", () => {
    const nullable = { anyOf: [{ type: "string", format: "date" }, { type: "null" }] };
    expect(schemaErrors(nullable, null)).toEqual([]);
    expect(schemaErrors(nullable, "2026-02-28")).toEqual([]);
    expect(schemaErrors(nullable, "2026-02-30")).toEqual(['$ is "2026-02-30", not a valid date']);
    expect(schemaErrors(nullable, 5)).toEqual(["$ must be a string or a null, got number"]);
    const shapes = {
      oneOf: [
        { type: "object", required: ["kind", "km"], properties: { kind: { const: "walk" }, km: { type: "number" } } },
        { type: "object", required: ["kind", "line"], properties: { kind: { const: "bus" }, line: { type: "string" } } },
      ],
      discriminator: { propertyName: "kind" },
    };
    expect(() => validateSchema(shapes)).not.toThrow();
    expect(schemaErrors(shapes, { kind: "bus", line: "M1" })).toEqual([]);
    expect(schemaErrors(shapes, { kind: "bus", line: 4 })).toEqual(["$ fits none of the 2 shapes allowed (closest: $.line must be a string, got number)"]);
    expect(schemaErrors({ oneOf: [{ type: "number" }, { type: "integer" }] }, 4)[0]).toMatch(/fits 2 of the shapes/);
    expect(schemaErrors({ allOf: [{ type: "string" }, { minLength: 3 }] }, "ab")).toEqual(["$ is 2 characters, shorter than 3"]);
  });

  it("checks formats, multiples, tuples and repeated items", () => {
    const ok = (format: string, text: string) => schemaErrors({ format }, text).length === 0;
    expect([ok("date-time", "2026-12-25T10:30:00Z"), ok("date-time", "2026-12-25T10:30:00"), ok("date-time", "25/12/2026")]).toEqual([true, true, false]);
    expect([ok("email", "a@example.com"), ok("email", "a at example")]).toEqual([true, false]);
    expect([ok("uuid", "123e4567-e89b-12d3-a456-426614174000"), ok("uuid", "123")]).toEqual([true, false]);
    expect([ok("uri", "https://example.com"), ok("uri", "example")]).toEqual([true, false]);
    expect([ok("duration", "P1DT2H"), ok("duration", "P"), ok("time", "25:00")]).toEqual([true, false, false]);
    expect(schemaErrors({ multipleOf: 0.1 }, 0.3)).toEqual([]);
    expect(schemaErrors({ multipleOf: 5 }, 12)).toEqual(["$ is 12, not a multiple of 5"]);
    expect(schemaErrors({ uniqueItems: true }, [{ a: 1, b: 2 }, { b: 2, a: 1 }])).toEqual(['$ has {"b":2,"a":1} more than once']);
    expect(schemaErrors({ prefixItems: [{ type: "integer" }, { type: "string" }] }, [1, 2])).toEqual(["$[1] must be a string, got number"]);
    expect(schemaErrors({ propertyNames: { enum: ["a"] } }, { b: 1 })).toEqual(['$ has the key "b", which the schema does not allow']);
  });

  it("asks for a key named like something every object has", () => {
    expect(schemaErrors({ required: ["constructor"] }, {})).toEqual(['$ is missing "constructor"']);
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

describe("limits written wrong", () => {
  it("are an error, not a limit that never applies", () => {
    expect(() => validateSchema({ type: "string", minLength: "5" })).toThrow('schema.minLength must be a number, got "5"');
    expect(() => validateSchema({ properties: { n: { maximum: "10" } } })).toThrow("schema.properties.n.maximum must be a number");
    expect(() => validateSchema({ multipleOf: 0 })).toThrow("must be above 0");
    expect(() => validateSchema({ uniqueItems: "yes" })).toThrow("must be true or false");
    expect(() => validateSchema({ pattern: 5 })).toThrow("must be a text");
    // draft 4 wrote these as true or false, next to minimum
    expect(() => validateSchema({ minimum: 1, exclusiveMinimum: true })).toThrow("exclusiveMinimum must be a number");
  });
});

describe("keys of an object", () => {
  it("counts them with minProperties and maxProperties", () => {
    const schema = { type: "object", minProperties: 1, maxProperties: 2 };
    validateSchema(schema);
    expect(schemaErrors(schema, {})).toEqual(["$ has 0 keys, fewer than 1"]);
    expect(schemaErrors(schema, { a: 1, b: 2, c: 3 })).toEqual(["$ has 3 keys, more than 2"]);
    expect(schemaErrors(schema, { a: 1 })).toEqual([]);
  });

  it("asks for a key that another one needs with dependentRequired", () => {
    const schema = { dependentRequired: { refund: ["reason"] } };
    validateSchema(schema);
    expect(schemaErrors(schema, { refund: 5 })).toEqual(['$ has "refund", so it needs "reason" too']);
    expect(schemaErrors(schema, { refund: 5, reason: "late" })).toEqual([]);
    expect(schemaErrors(schema, {})).toEqual([]);
    expect(() => validateSchema({ dependentRequired: { a: "b" } })).toThrow(/must be a map/);
  });
});

describe("patternProperties", () => {
  it("checks the keys that match, and additionalProperties the rest", () => {
    const schema = { patternProperties: { "^sku_": { type: "integer" } }, additionalProperties: false };
    validateSchema(schema);
    expect(schemaErrors(schema, { sku_1: 2 })).toEqual([]);
    expect(schemaErrors(schema, { sku_1: "2", other: 1 })).toEqual(["$.sku_1 must be an integer, got string", '$ has "other", which the schema does not allow']);
    expect(() => validateSchema({ patternProperties: { "(": {} } })).toThrow(/not a valid regex/);
  });
});

describe("not and contains", () => {
  it("not rules a value out", () => {
    const schema = { properties: { reply: { type: "string", not: { enum: ["", "N/A"] } } } };
    validateSchema(schema);
    expect(schemaErrors(schema, { reply: "N/A" })).toEqual(['$.reply is "N/A", which the schema\'s "not" rules out']);
    expect(schemaErrors(schema, { reply: "Hi" })).toEqual([]);
  });

  it("contains wants an item that fits, as many as minContains and maxContains say", () => {
    const urgent = { contains: { const: "urgent" } };
    validateSchema(urgent);
    expect(schemaErrors(urgent, ["late"])).toEqual(['$ has 0 items like {"const":"urgent"}, fewer than 1']);
    expect(schemaErrors(urgent, ["late", "urgent"])).toEqual([]);
    expect(schemaErrors({ ...urgent, maxContains: 1 }, ["urgent", "urgent"])).toEqual(['$ has 2 items like {"const":"urgent"}, more than 1']);
    expect(schemaErrors({ ...urgent, minContains: 0 }, [])).toEqual([]);
  });
});

describe("a tuple closed with items: false", () => {
  it("allows no items after the ones it lists", () => {
    const schema = { type: "array", prefixItems: [{ type: "number" }, { type: "string" }], items: false };
    validateSchema(schema);
    expect(schemaErrors(schema, [1, "a"])).toEqual([]);
    expect(schemaErrors(schema, [1, "a", 2, 3])).toEqual(["$ has 4 items, but only 2 are allowed"]);
    validateSchema({ type: "array", items: true });
  });
});

describe("a $ref to a name with a percent sign", () => {
  it("is found, or reported as missing, without a crash", () => {
    const schema = { $ref: "#/$defs/100%", $defs: { "100%": { type: "number" } } };
    validateSchema(schema);
    expect(schemaErrors(schema, "x")).toEqual(["$ must be a number, got string"]);
    expect(() => validateSchema({ $ref: "#/$defs/50%" })).toThrow(/not in this schema/);
  });
});

describe("patterns written for Python", () => {
  const fits = (pattern: string, value: string) => {
    validateSchema({ type: "string", pattern });
    return schemaErrors({ type: "string", pattern }, value).length === 0;
  };

  it("reads a needless backslash, both ends and (?i)", () => {
    expect(fits("^\\d{3}\\-\\d{4}$", "555-1234")).toBe(true);
    expect(fits("^\\d{3}\\-\\d{4}$", "5551234")).toBe(false);
    expect(fits("^[\\w\\-\\_]+\\@x$", "a-b_c@x")).toBe(true);
    // \- between two signs is a dash, never a range
    expect(fits("^[+\\-\\@]+$", "+-@")).toBe(true);
    expect(fits("^[+\\-\\@]+$", "3")).toBe(false);
    expect(fits("\\A\\d+\\Z", "12")).toBe(true);
    expect(fits("\\A\\d+\\Z", "12a")).toBe(false);
    expect(fits("(?i)^abc$", "ABC")).toBe(true);
  });

  it("still refuses a pattern that is wrong", () => {
    expect(() => validateSchema({ type: "string", pattern: "(a" })).toThrow(/not a valid regex/);
    expect(() => validateSchema({ type: "string", pattern: "\\A(?P<x>a)" })).toThrow(/not a valid regex/);
  });
});

describe("if, then and else", () => {
  const refund = {
    type: "object",
    properties: { action: { type: "string" }, amount: { type: "number" }, why: { type: "string" } },
    if: { properties: { action: { const: "refund" } }, required: ["action"] },
    then: { required: ["amount"] },
    else: { required: ["why"] },
  };

  it("asks for what the case needs", () => {
    validateSchema(refund);
    expect(schemaErrors(refund, { action: "refund", amount: 5 })).toEqual([]);
    expect(schemaErrors(refund, { action: "refund", why: "late" })).toEqual(['$ is missing "amount"']);
    expect(schemaErrors(refund, { action: "deny" })).toEqual(['$ is missing "why"']);
    expect(schemaErrors({ ...refund, else: undefined }, { action: "deny" })).toEqual([]);
  });

  it("refuses a then that nothing leads to, and a mistake inside", () => {
    expect(() => validateSchema({ type: "object", then: {} })).toThrow(/"then" without an "if"/);
    expect(() => validateSchema({ if: {}, then: { typ: "string" } })).toThrow(/schema.then uses "typ"/);
  });
});

describe("the formats of zod, Pydantic and OpenAPI", () => {
  const fits = (format: string, value: unknown) => {
    validateSchema({ format });
    return !schemaErrors({ format }, value).length;
  };

  it("checks a phone number, a network and encoded text", () => {
    expect(["+14155552671", "4155552671"].map((v) => fits("e164", v))).toEqual([true, false]);
    expect(["10.0.0.0/8", "10.0.0.0", "10.0.0.0/33"].map((v) => fits("cidrv4", v))).toEqual([true, false, false]);
    expect(["::1/128", "::1/129"].map((v) => fits("cidrv6", v))).toEqual([true, false]);
    expect(["aGk=", "aGk", "a b="].map((v) => fits("base64", v))).toEqual([true, false, false]);
    expect(["/help?a=1", "two words"].map((v) => fits("uri-reference", v))).toEqual([true, false]);
    expect(["^a+$", "(a"].map((v) => fits("regex", v))).toEqual([true, false]);
    expect(["7c9e6679-7425-40de-944b-e07fc1f90ae7", "7c9e6679-7425-10de-944b-e07fc1f90ae7"].map((v) => fits("uuid4", v))).toEqual([true, false]);
  });

  it("takes those that only say how a value is kept", () => {
    expect(fits("double", 1.5)).toBe(true);
    expect(fits("password", "x")).toBe(true);
    expect(() => validateSchema({ type: "string", contentEncoding: "base64" })).not.toThrow();
  });
});

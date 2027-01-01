import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answerSchema } from "../src/answer.js";
import { schemaErrors, validateSchema } from "../src/schema.js";
import { parseSuite } from "../src/suite.js";

// what the real zod writes for each of these, saved by scripts/zod-rules.mjs
const saved = JSON.parse(readFileSync(new URL("./fixtures/zod/rules.json", import.meta.url), "utf8")) as { zod: string; schemas: Record<string, object>; sent: Record<string, Record<string, object>> };
const before = `import { z } from "zod";
enum Color { Red = "red", Blue = "blue" }
export enum Level {
  Low, // the least
  High,
}
const Size = { S: "small", L: "large" } as const;
const COLORS = ["r", "g"] as const;
const base = z.object({ q: z.string(), w: z.number().default(1), e: z.boolean().optional() });
`;
const read = (code: string) => answerSchema(`${before}export const S = ${code};\n`, "S", "app/a.ts", {} as never).accepts;

describe(`zod ${saved.zod}`, () => {
  for (const [code, schema] of Object.entries(saved.schemas)) it(code, () => expect(read(code)).toEqual(schema));
});

// the same schemas as the input of a tool, as each SDK sends them
const tools: Record<string, (schema: string) => string> = {
  "ai-sdk": (schema) => `import { tool } from "ai";\nexport const t = tool({ description: "d", inputSchema: ${schema} });\n`,
  langchain: (schema) => `import { tool } from "@langchain/core/tools";\nexport const t = tool(run, { name: "t", description: "d", schema: ${schema} });\n`,
  agents: (schema) => `import { tool } from "@openai/agents";\nexport const t = tool({ name: "t", description: "d", parameters: ${schema}, execute: run });\n`,
  anthropic: (schema) => `import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";\nexport const t = betaZodTool({ name: "t", description: "d", inputSchema: ${schema}, run });\n`,
};
for (const [sdk, make] of Object.entries(tools)) {
  describe(`a tool of ${sdk}`, () => {
    for (const [code, schema] of Object.entries(saved.sent[sdk])) {
      it(code, () => {
        const suite = parseSuite("model: echo\nprompt: hi\ntools: { file: ../app/a.ts, name: t }\ncases:\n  - name: a\n    expect:\n      - contains: x\n", "tests/t.yaml", { read: () => before + make(code) });
        expect(suite.tools[0].schema).toEqual(schema);
      });
    }
  });
}

describe("the json-schema check", () => {
  for (const [code, schema] of Object.entries(saved.schemas)) it(`takes ${code}`, () => expect(() => validateSchema(schema)).not.toThrow());

  const errors = (code: string, a: string) => schemaErrors(read(`z.object({ a: ${code} })`), { a });
  it("tells an answer that breaks the rule from one that keeps it", () => {
    for (const [code, good, bad] of [
      ['z.string().startsWith("INV-")', "INV-12", "12"],
      ['z.string().startsWith("a").endsWith("z")', "abz", "ab"],
      ["z.string().lowercase()", "abc", "aBc"],
      ["z.nanoid()", "a".repeat(21), "short"],
      ["z.emoji()", "🧡", "heart"],
      ["z.jwt()", "eyJhbGciOiJIUzI1NiJ9.e30.abc", "a.b.c"],
      ["z.iso.datetime({ offset: true })", "2027-01-01T10:00:00+05:30", "2027-01-01"],
      ["z.iso.datetime({ local: true })", "2027-01-01T10:00", "10:00"],
    ]) {
      expect(errors(code, good), code).toEqual([]);
      expect(errors(code, bad), code).not.toEqual([]);
    }
  });

  it("checks a tuple by place, and the rest", () => {
    const pair = { type: "array", items: [{ type: "string" }, { type: "number" }], additionalItems: false, minItems: 2 };
    expect(schemaErrors(pair, ["a", 1])).toEqual([]);
    expect(schemaErrors(pair, ["a", "b"])).toEqual(["$[1] must be a number, got string"]);
    expect(schemaErrors(pair, ["a", 1, 2])).toEqual(["$ has 3 items, but only 2 are allowed"]);
    expect(schemaErrors({ ...pair, additionalItems: { type: "boolean" } }, ["a", 1, 2])).toEqual(["$[2] must be a boolean, got number"]);
    expect(() => validateSchema({ type: "array", items: { type: "string" }, additionalItems: false })).toThrow("additionalItems only counts when items is a list");
  });

  it("refuses a name of zod's without the pattern that says what it means", () => {
    expect(() => validateSchema({ type: "string", format: "nanoid" })).toThrow('unknown format "nanoid"');
  });
});

describe("an enum", () => {
  it("is read from another file of the app", () => {
    const files = { path: "app/a.ts", read: (path: string) => (path === "app/color.ts" ? 'export enum Color {\n  Red = "red", /* a */\n  Blue = "blue",\n}\n' : undefined) };
    const source = 'import { z } from "zod";\nimport { Color } from "./color";\nexport const S = z.object({ a: z.nativeEnum(Color) });\n';
    expect(answerSchema(source, "S", "app/a.ts", files).accepts).toEqual({ type: "object", properties: { a: { type: "string", enum: ["red", "blue"] } }, required: ["a"] });
  });
});

describe("zod that can't be read", () => {
  it("is refused by name", () => {
    expect(() => read("z.object({ a: z.enum(Object.values(Level)) })")).toThrow("Object.values() of an enum of numbers");
    expect(() => read('z.enum(COLORS).exclude(["x"])')).toThrow(".exclude() needs a list of values of the enum");
    expect(() => read("base.pick({ nope: true })")).toThrow('.pick() of "nope"');
    expect(() => read("base.and(z.object({ q: z.string() }))")).toThrow("two zod objects joined with .and()");
    expect(() => read("z.object({ a: z.string().catch(() => load()) })")).toThrow(/built with code/);
    expect(() => read("z.object({ a: z.string().startsWith(prefix) })")).toThrow(/built with code/);
  });
});

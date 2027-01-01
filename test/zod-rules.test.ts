import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answerSchema } from "../src/answer.js";

// what the real zod writes for each of these, saved by scripts/zod-rules.mjs
const saved = JSON.parse(readFileSync(new URL("./fixtures/zod/rules.json", import.meta.url), "utf8")) as { zod: string; schemas: Record<string, object> };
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

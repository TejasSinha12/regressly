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

describe("zod that can't be read", () => {
  it("is refused by name", () => {
    expect(() => read("z.object({ a: z.string().catch(() => load()) })")).toThrow(/built with code/);
    expect(() => read("z.object({ a: z.string().startsWith(prefix) })")).toThrow(/built with code/);
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answerSchema } from "../src/answer.js";
import { extractData } from "../src/literal.js";
import { schemaErrors, validateSchema } from "../src/schema.js";

// Real output of zod, openai-node and Anthropic's SDK, saved by scripts/zod-trees.mjs.
const dir = new URL("./fixtures/zod/", import.meta.url);
const source = readFileSync(new URL("trees.mjs", dir), "utf8");
type Schema = Record<string, any>;
const saved = JSON.parse(readFileSync(new URL("trees.json", dir), "utf8")) as Record<"accepts" | "asked" | "claude", Record<string, Schema>>;
const read = (name: string, code = source, others: Record<string, string> = {}) => answerSchema(code, name, "trees.mjs", { path: "trees.mjs", read: (p) => others[p] });

/** Where two schemas differ. A "$ref" is followed on both sides, since zod names the places in "$defs" its own way. */
function difference(ours: Schema, theirs: Schema): string | undefined {
  const seen = new Set<string>();
  const follow = (s: any, root: Schema): any => {
    if (typeof s?.$ref !== "string") return s;
    const { $ref, ...beside } = s;
    const [, place, name] = $ref.split("/");
    return follow({ ...($ref === "#" ? root : root[place][name]), ...beside }, root);
  };
  const walk = (x: unknown, y: unknown, at: string, names = false): string | undefined => {
    const [a, b] = names ? [x, y] : [follow(x, ours), follow(y, theirs)];
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return Object.is(a, b) ? undefined : `${at}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`;
    const pair = JSON.stringify([names, a, b]);
    if (seen.has(pair)) return undefined;
    seen.add(pair);
    const keys = (v: object) => Object.keys(v).filter((k) => names || (k !== "$defs" && k !== "definitions")).sort();
    if (keys(a).join() !== keys(b).join()) return `${at}: has ${keys(a)}, not ${keys(b)}`;
    for (const k of keys(a)) {
      const found = walk((a as Schema)[k], (b as Schema)[k], `${at}.${k}`, k === "properties" && !names);
      if (found) return found;
    }
  };
  return walk(ours, theirs, "$");
}

describe("zod schemas that hold themselves, as the real libraries write them", () => {
  for (const name of Object.keys(saved.accepts)) {
    it(name, () => {
      const { accepts, asked } = read(name);
      expect(difference(accepts, saved.accepts[name])).toBeUndefined();
      expect(difference(asked!.schema as Schema, saved.asked[name])).toBeUndefined();
      expect(difference(asked!.claude as Schema, saved.claude[name])).toBeUndefined();
      validateSchema(accepts);
    });
  }

  it("the answer itself is #, and the others have a place in $defs", () => {
    expect(read("Comment").accepts).toEqual(saved.accepts.Comment);
    expect(read("Post").accepts).toMatchObject({ properties: { top: { $ref: "#/$defs/Comment" } }, $defs: { Comment: { properties: { replies: { items: { $ref: "#/$defs/Comment" } } } } } });
  });

  it("checks an answer at every depth", () => {
    const { accepts } = read("Comment");
    const good = { text: "a", replies: [{ text: "b", replies: [{ text: "c", replies: [] }] }] };
    expect(schemaErrors(accepts, good)).toEqual([]);
    expect(schemaErrors(accepts, { text: "a", replies: [{ text: "b", replies: [{ text: 3, replies: [] }] }] }).join()).toContain("replies[0].replies[0].text");
  });

  it("reads typed getters, a typed z.lazy() constant, and one imported from another file", () => {
    const code = `import { z } from "zod";\nimport { Comment } from "./comment";\nexport const Page = z.object({ first: Comment, get next(): z.ZodNullable<typeof Page> { return Page.nullable() } });\ninterface T { v: string; kids: T[] }\nexport const Tree: z.ZodType<T> = z.lazy(() => z.object({ v: z.string(), kids: z.array(Tree) }));\n`;
    const others = { "comment.ts": 'import { z } from "zod";\nexport const Comment = z.object({ get replies() { return z.array(Comment); } });\n' };
    const page = read("Page", code, others).accepts as Schema;
    expect(page.properties).toEqual({ first: { $ref: "#/$defs/Comment" }, next: { anyOf: [{ $ref: "#" }, { type: "null" }] } });
    expect(page.$defs.Comment.properties.replies.items).toEqual({ $ref: "#/$defs/Comment" });
    expect(read("Tree", code).accepts).toEqual({ type: "object", properties: { v: { type: "string" }, kids: { type: "array", items: { $ref: "#" } } }, required: ["v", "kids"] });
  });

  it("refuses what it can't copy, by name", () => {
    const tool = `const N = z.object({ get kids() { return z.array(N); } });\nexport const t = tool({ description: "x", inputSchema: N });\n`;
    expect(() => extractData(tool, "t", "t.ts")).toThrow(/"N" contains itself, which regressly reads in an answer's schema but not in a tool|"N" is a constant built with code/);
    expect(() => read("G", "const G = z.object({ get a() { const x = 1; return z.string(); } });")).toThrow(/a getter that does more than return a value/);
  });
});

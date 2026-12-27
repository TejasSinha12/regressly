import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answerSchema } from "../src/answer.js";
import { pythonTool } from "../src/pytools.js";
import { schemaErrors, validateSchema } from "../src/schema.js";

// Real output of pydantic, openai-python, anthropic and the OpenAI Agents SDK, saved by scripts/tree-schemas.py.
const dir = new URL("./fixtures/pydantic/", import.meta.url);
const source = readFileSync(new URL("trees.py", dir), "utf8");
type Schema = Record<string, any>;
const saved = JSON.parse(readFileSync(new URL("trees.json", dir), "utf8")) as Record<"accepts" | "openai" | "claude" | "agents", Record<string, Schema>>;
const app = (all: Record<string, string> = {}, path = "trees.py") => ({ path, read: (p: string) => all[p] });
const read = (name: string) => answerSchema(source, name, "trees.py", app());

/**
 * Where two schemas differ, or undefined when they mean the same. pydantic gives each model a place in "$defs",
 * regressly only those that hold themselves, so "$ref"s are followed on both sides; a pair already being compared is
 * not compared again.
 */
function difference(ours: Schema, theirs: Schema): string | undefined {
  const seen = new Set<string>();
  const follow = (schema: any, root: Schema): any => {
    if (typeof schema?.$ref !== "string") return schema;
    const { $ref, $defs: _, ...rest } = schema;
    return follow({ ...root.$defs[$ref.replace("#/$defs/", "")], ...rest }, root);
  };
  const walk = (x: unknown, y: unknown, at: string, names = false): string | undefined => {
    const [a, b] = names ? [x, y] : [follow(x, ours), follow(y, theirs)];
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return Object.is(a, b) ? undefined : `${at}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`;
    const pair = JSON.stringify([names, a, b]);
    if (seen.has(pair)) return undefined;
    seen.add(pair);
    const keys = (v: object) => Object.keys(v).filter((k) => names || k !== "$defs").sort();
    if (keys(a).join() !== keys(b).join()) return `${at}: has ${keys(a)}, not ${keys(b)}`;
    for (const k of keys(a)) {
      const found = walk((a as Schema)[k], (b as Schema)[k], `${at}.${k}`, k === "properties" && !names);
      if (found) return found;
    }
  };
  return walk(ours, theirs, "$");
}
const same = (ours: Schema, theirs: Schema) => expect(difference(ours, theirs)).toBeUndefined();

describe("models that hold themselves, as the real libraries write them", () => {
  for (const name of Object.keys(saved.accepts)) {
    it(name, () => {
      const { accepts, asked } = read(name);
      same(accepts, saved.accepts[name]);
      validateSchema(accepts);
      for (const sent of [saved.openai[name], saved.agents[name]]) if (sent && !sent.error) same(asked!.schema, sent);
      if (saved.claude[name]) same(asked!.claude!, saved.claude[name]);
    });
  }
});

describe("answers that are trees", () => {
  it("(the comparison above does find a difference deep in a tree)", () => {
    const changed = structuredClone(saved.openai.Folder);
    changed.$defs.File.properties.name.type = "integer";
    expect(difference(read("Folder").asked!.schema, changed)).toContain('"string" is not "integer"');
    expect(difference(read("Step").accepts, { ...saved.accepts.Step, description: "x" })).toContain("description");
  });

  it("are checked all the way down", () => {
    const { accepts } = read("Thread");
    const leaf = { text: "ok" };
    const thread = { title: "t", best: leaf, top: { text: "a", replies: [{ text: "b", replies: [{ text: 3 }] }] } };
    expect(schemaErrors(accepts, thread)).toEqual(["$.top.replies[0].replies[0].text must be a string, got number"]);
    expect(schemaErrors(accepts, { ...thread, top: leaf })).toEqual([]);
  });

  it("can come from another file of the app", () => {
    const files = { "app/tree.py": "from pydantic import BaseModel\n\nclass Node(BaseModel):\n    children: list['Node']\n" };
    const main = "from pydantic import BaseModel\nfrom .tree import Node\n\nclass Answer(BaseModel):\n    root: Node\n";
    const { accepts } = answerSchema(main, "Answer", "app/main.py", app(files, "app/main.py"));
    expect(accepts.properties).toEqual({ root: { $ref: "#/$defs/Node" } });
    expect(accepts.$defs).toEqual({ Node: { type: "object", properties: { children: { type: "array", items: { $ref: "#/$defs/Node" } } }, required: ["children"] } });
    // two trees with one name can't share a place in "$defs"
    const own = `${main}    mine: "Tree"\n\nclass Tree(BaseModel):\n    kids: list["Tree"]\n`;
    const other = own.replace("import Node\n", "import Node\nfrom .wood import Wood\n").replace("    mine:", "    wood: Wood\n    mine:");
    const wood = "from pydantic import BaseModel\n\nclass Wood(BaseModel):\n    t: 'Tree'\n\nclass Tree(BaseModel):\n    n: int\n    kids: list['Tree']\n";
    expect(() => answerSchema(other, "Answer", "app/main.py", app({ ...files, "app/wood.py": wood }, "app/main.py"))).toThrow(/two classes called "Tree"/);
  });

  it("stay refused as a tool's input, with the reason", () => {
    expect(() => pythonTool(source, "Comment", "trees.py")).toThrow(/"Comment" contains itself, which regressly reads in an answer's schema but not in a tool/);
  });
});

// Write the JSON Schema real libraries make of the zod schemas that hold themselves in test/fixtures/zod/trees.mjs:
// zod's own (what an answer is checked with), openai-node's zodResponseFormat() and zodOutputFormat() of Anthropic's
// SDK. test/zod-trees.test.ts compares regressly's schemas with this file. Run it where they are installed:
//
//   mkdir /tmp/zodcheck && cd /tmp/zodcheck && npm init -y && npm install zod openai @anthropic-ai/sdk
//   node /path/to/regressly/scripts/zod-trees.mjs > /path/to/regressly/test/fixtures/zod/trees.json
import { copyFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(join(process.cwd(), "package.json"));
const load = (name) => import(pathToFileURL(require.resolve(name)).href);
const version = (name) => JSON.parse(readFileSync(join(process.cwd(), "node_modules", name, "package.json"), "utf8")).version;
const copy = join(process.cwd(), "regressly-fixture-trees.mjs");
copyFileSync(new URL("../test/fixtures/zod/trees.mjs", import.meta.url), copy);
const trees = await import(pathToFileURL(copy).href);
const { z } = await load("zod");
const { zodResponseFormat } = await load("openai/helpers/zod");
const { zodOutputFormat } = await load("@anthropic-ai/sdk/helpers/zod");

const withoutSchemaLine = ({ $schema, ...schema }) => schema;
const each = (make) => Object.fromEntries(Object.entries(trees).map(([name, schema]) => [name, withoutSchemaLine(make(schema, name))]));
const out = {
  zod: version("zod"),
  openai: version("openai"),
  "@anthropic-ai/sdk": version("@anthropic-ai/sdk"),
  accepts: each((s) => z.toJSONSchema(s, { io: "input" })),
  asked: each((s, name) => zodResponseFormat(s, name).json_schema.schema),
  claude: each((s) => zodOutputFormat(s).schema),
};
console.log(JSON.stringify(out, null, 1));

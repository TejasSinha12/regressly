// Write the schemas openai-node's zodResponseFormat() and Anthropic's zodOutputFormat() send for the zod schemas in
// test/fixtures/answers/schemas.mjs. CI has neither zod nor openai, so the output is saved. Run it from any folder where
// they are installed:
//
//   mkdir /tmp/zodcheck && cd /tmp/zodcheck && npm init -y && npm install zod openai @anthropic-ai/sdk
//   node /path/to/regressly/scripts/answer-schemas.mjs > /path/to/regressly/test/fixtures/answers/zod.json
//
// Two known, deliberate differences are removed: the "$schema" line, and $defs/$ref (written in place).
import { copyFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(join(process.cwd(), "package.json"));
const load = (name) => import(pathToFileURL(require.resolve(name)).href);
const version = (name) => JSON.parse(readFileSync(join(process.cwd(), "node_modules", name, "package.json"), "utf8")).version;
const copy = join(process.cwd(), "regressly-fixture-schemas.mjs");
copyFileSync(new URL("../test/fixtures/answers/schemas.mjs", import.meta.url), copy);

const inline = (node, defs) => {
  if (Array.isArray(node)) return node.map((x) => inline(x, defs));
  if (!node || typeof node !== "object") return node;
  const { $ref, $defs, $schema, ...rest } = node;
  const full = $ref ? { ...defs[$ref.split("/").pop()], ...rest } : rest;
  return Object.fromEntries(Object.entries(full).map(([k, v]) => [k, inline(v, defs)]));
};

const { zodResponseFormat } = await load("openai/helpers/zod");
const { zodOutputFormat } = await load("@anthropic-ai/sdk/helpers/zod");
const openai = {};
const claude = {};
for (const [name, schema] of Object.entries(await import(pathToFileURL(copy).href))) {
  const asked = zodResponseFormat(schema, name).json_schema;
  openai[name] = { ...asked, schema: inline(asked.schema, asked.schema.$defs ?? asked.schema.definitions) };
  const format = zodOutputFormat(schema).schema;
  claude[name] = inline(format, format.$defs);
}
console.log(JSON.stringify({ zod: version("zod"), openai_sdk: version("openai"), anthropic: version("@anthropic-ai/sdk"), openai, claude }, null, 2));

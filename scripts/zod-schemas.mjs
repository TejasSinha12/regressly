// Write the JSON Schema the Vercel AI SDK really sends for the zod tools in test/fixtures/zod/tools.mjs.
//
// test/zod-real.test.ts compares regressly's schemas with this file, so regressly's zod reader is checked against
// real zod and AI SDK output, not against what their docs say. CI has neither package, so the output is saved.
// Run it from any folder where both are installed:
//
//   mkdir /tmp/zodcheck && cd /tmp/zodcheck && npm init -y && npm install zod ai
//   node /path/to/regressly/scripts/zod-schemas.mjs > /path/to/regressly/test/fixtures/zod/schemas.json
//
// The fixture is copied next to that folder's node_modules so its `import "zod"` and `import "ai"` resolve.
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const fixture = new URL("../test/fixtures/zod/tools.mjs", import.meta.url);
const copy = join(process.cwd(), "regressly-zod-fixture.mjs");
copyFileSync(fixture, copy);

const require = createRequire(join(process.cwd(), "package.json"));
const version = (name) => JSON.parse(readFileSync(require.resolve(`${name}/package.json`), "utf8")).version;
const { asSchema } = await import(pathToFileURL(require.resolve("ai")).href);
const tools = await import(pathToFileURL(copy).href);

const schemas = {};
for (const [name, tool] of Object.entries(tools)) {
  // asSchema() is what the AI SDK calls before it puts a tool's schema in the request
  const { $schema, ...schema } = await asSchema(tool.inputSchema).jsonSchema;
  schemas[name] = { description: tool.description, input_schema: schema };
}
console.log(JSON.stringify({ zod: version("zod"), ai: version("ai"), tools: schemas }, null, 2));

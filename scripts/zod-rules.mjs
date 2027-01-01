// Writes what the real zod makes of each schema in test/fixtures/zod/rules.json, which test/zod-rules.test.ts compares with
// what regressly reads from the code. Add a schema as a key there (or as an argument here), then:
//   npm i --no-save zod ai @langchain/core @openai/agents @anthropic-ai/sdk && node scripts/zod-rules.mjs ['z.object({ ... })' ...]
//
// "sent" is what each SDK makes of the same schema as a tool's input. Left out: a schema the SDK refuses, and one it
// writes with "$ref" to parts used twice, which means the same.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { tool as langchainTool } from "@langchain/core/tools";
import { convertToOpenAITool } from "@langchain/core/utils/function_calling";
import { tool as agentsTool } from "@openai/agents";
import { asSchema } from "ai";
import { z } from "zod";

const file = new URL("../test/fixtures/zod/rules.json", import.meta.url);
const saved = JSON.parse(readFileSync(file, "utf8"));
// the constants and enums the schemas use, as rules.ts has them; an enum of TypeScript is this object when it runs
const Color = { Red: "red", Blue: "blue" };
const Level = { Low: 0, High: 1, 0: "Low", 1: "High" };
const Size = { S: "small", L: "large" };
const COLORS = ["r", "g"];
const base = z.object({ q: z.string(), w: z.number().default(1), e: z.boolean().optional() });
void [Color, Level, Size, COLORS, base];
for (const code of [...Object.keys(saved.schemas), ...process.argv.slice(2)]) {
  const { $schema, ...schema } = z.toJSONSchema(eval(code), { io: "input", target: "draft-7" });
  saved.schemas[code] = schema;
}
const run = async () => "";
const sdks = {
  "ai-sdk": (schema) => asSchema(schema).jsonSchema,
  langchain: (schema) => convertToOpenAITool(langchainTool(run, { name: "t", description: "d", schema })).function.parameters,
  agents: (parameters) => agentsTool({ name: "t", description: "d", parameters, execute: run }).parameters,
  anthropic: (inputSchema) => betaZodTool({ name: "t", description: "d", inputSchema, run }).input_schema,
};
saved.sent = {};
for (const [sdk, make] of Object.entries(sdks)) {
  saved.sent[sdk] = {};
  for (const code of Object.keys(saved.schemas)) {
    const schema = eval(code);
    if (!(schema instanceof z.ZodObject)) continue;
    try {
      const { $schema, ...sent } = await make(schema);
      if (!JSON.stringify(sent).includes("$defs/__schema")) saved.sent[sdk][code] = sent;
    } catch {
      console.error(`${sdk} refuses ${code}`);
    }
  }
}
saved.zod = createRequire(import.meta.url)("zod/package.json").version;
writeFileSync(file, JSON.stringify(saved, null, 1) + "\n");

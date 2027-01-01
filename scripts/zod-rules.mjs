// Writes what the real zod makes of each schema in test/fixtures/zod/rules.json, which test/zod-rules.test.ts compares with
// what regressly reads from the code. Add a schema as a key there (or as an argument here), then:
//   npm i --no-save zod && node scripts/zod-rules.mjs ['z.object({ ... })' ...]
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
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
saved.zod = createRequire(import.meta.url)("zod/package.json").version;
writeFileSync(file, JSON.stringify(saved, null, 1) + "\n");

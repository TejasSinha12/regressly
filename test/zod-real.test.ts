import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSuite } from "../src/suite.js";

// Real zod + AI SDK output, saved by scripts/zod-schemas.mjs (only the "$schema" line removed).
const dir = new URL("./fixtures/zod/", import.meta.url);
const source = readFileSync(new URL("tools.mjs", dir), "utf8");
const saved = JSON.parse(readFileSync(new URL("schemas.json", dir), "utf8")) as {
  zod: string;
  ai: string;
  tools: Record<string, { description: string; input_schema: Record<string, unknown> }>;
};

describe(`zod tools match what AI SDK ${saved.ai} sends with zod ${saved.zod}`, () => {
  // read the way a test file in the app would point at them
  const names = Object.keys(saved.tools);
  const suite = parseSuite(`model: echo\nprompt: hi\ntools: { file: ../app/tools.mjs, name: [${names.join(", ")}] }\ncases:\n  - name: a\n    expect:\n      - contains: x\n`, join("tests", "t.yaml"), {
    read: (p: string) => {
      if (p === join("app", "tools.mjs")) return source;
      throw new Error(`missing ${p}`);
    },
  });

  for (const [name, sent] of Object.entries(saved.tools)) {
    it(name, () => {
      const tool = suite.tools.find((t) => t.name === name)!;
      expect({ description: tool.description, input_schema: tool.schema }).toEqual(sent);
    });
  }
});

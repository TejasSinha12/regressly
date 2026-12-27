import { describe, expect, it } from "vitest";
import { extractData } from "../src/literal.js";
import { scanSource } from "../src/scan.js";

const schema = `{ type: "object", properties: { q: { type: "string" } }, required: ["q"] }`;
const own = `import { createTool } from "./tools";
export const search = createTool({ name: "search_web", description: "Searches the web.", inputSchema: ${schema}, retryable: true, execute: async (x) => x });
export function lookup(db: Db): AgentTool {
  return createTool({ name: "lookup", description: "Looks it up.", inputSchema: ${schema}, execute: () => db.get() });
}
export const typed = createTool({ name: "typed", description: "Typed.", inputSchema: z.object({ q: z.string() }), execute });
export const named = createTool({ name: NAMES.search, description: "Named by code.", inputSchema: ${schema}, execute });
`;

describe("createTool() of the app's own", () => {
  const read = (name: string) => extractData(own, name, "a.ts").value;
  const input_schema = { type: "object", properties: { q: { type: "string" } }, required: ["q"] };
  it("is read when its schema is JSON Schema", () => {
    expect(read("search")).toMatchObject({ name: "search_web", description: "Searches the web.", input_schema });
    expect(read("lookup")).toMatchObject({ name: "lookup", input_schema });
  });
  it("is refused with a zod schema, which each app turns into JSON Schema its own way", () => {
    expect(() => read("typed")).toThrow("a createTool() of the app's own whose schema isn't JSON Schema written out");
    expect(() => read("named")).toThrow(/built with code/);
  });
  it("is listed by scan, with the reason when it can't be read", () => {
    const found = scanSource(own, "a.ts");
    expect(found.filter((f) => !f.unreadable).map((f) => [f.name, f.tools])).toEqual([["search", ["search_web"]], ["lookup", ["lookup"]]]);
    expect(found.find((f) => f.name === "typed")?.unreadable).toContain("a createTool() of the app's own");
  });
  it("made by Mastra is named after its key", () => {
    const code = `import { createTool } from "@mastra/core/tools";\nexport const weatherTool = createTool({ id: "get-weather", description: "Weather.", inputSchema: z.object({ city: z.string() }), execute });\n`;
    expect(scanSource(code, "a.ts")).toMatchObject([{ name: "weatherTool", tools: ["weatherTool"] }]);
  });
  it("given straight to a call is known by its name", () => {
    const code = `export default { setup(api) {
  api.registerTool(
    createTool({ name: "web_search", description: "Searches.", inputSchema: ${schema}, execute }),
  );
  // api.registerTool(createTool({ name: "old", description: "Old.", inputSchema: ${schema}, execute }))
  api.registerTool(createTool({ name: "web-fetch", description: "Fetches.", inputSchema: z.object({}), execute }));
} };
`;
    expect(extractData(code, "web_search", "a.ts").value).toMatchObject({ name: "web_search", description: "Searches." });
    expect(scanSource(code, "a.ts").map((f) => [f.name, f.line, !!f.unreadable])).toEqual([["web_search", 3, false], ["web-fetch", 6, true]]);
  });
});

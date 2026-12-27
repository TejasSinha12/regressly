import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const place = { city: z.string().max(40).describe("The city"), country: z.string().length(2).optional() };

// small helpers, as the official filesystem server has them
const RULE = "It must stay inside the allowed folders.";
const DEPTH = 5;
function pathArg(what) {
  return z.string().describe(`${what}. ${RULE}`);
}
const limited = (what, max) => z.number().int().max(max).describe(what + " (at most " + max + ")");
function dialect(shape) {
  return z.object(shape).meta({ $schema: "https://json-schema.org/draft/2020-12/schema", title: "Input" });
}
const ReadArgs = z.object({ path: pathArg("The file to read"), tail: z.number().optional(), encoding: z.string().default("utf8") });

const name = "echo";
const config = { title: "Echo", description: "Echoes the text.", inputSchema: z.object({ text: z.string() }), icons: icons() };
function icons() {
  return undefined;
}

export function makeServer(db) {
  const server = new McpServer({ name: "travel", version: "1.0.0" });

  server.registerTool(
    "get-forecast",
    {
      title: "Weather forecast",
      description: "Gets the forecast " + "for a city.",
      inputSchema: { ...place, days: z.number().int().min(1).max(14).default(3), units: z.enum(["c", "f"]).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ city }) => ({ content: [{ type: "text", text: db.forecast(city) }] }),
  );

  server.registerTool(
    "book_trip",
    {
      description: "Books a trip.",
      inputSchema: z.strictObject({ stops: z.array(z.object({ ...place, nights: z.number().default(1) })).min(1), notes: z.looseObject({ author: z.string() }).nullable() }),
    },
    async () => ({ content: [] }),
  );

  server.registerTool("list_trips", { description: "Lists the trips." }, async () => ({ content: [] }));

  server.registerTool("read_file", { description: `Reads a file. ${RULE}`, inputSchema: dialect(ReadArgs.shape) }, async () => ({ content: [] }));
  server.registerTool(
    "find_files",
    {
      description: `Finds files up to ${DEPTH} folders deep.`,
      inputSchema: { ...ReadArgs.shape, path: pathArg("The folder").optional(), depth: limited("How deep", DEPTH), like: ReadArgs.shape.encoding.describe("Like this") },
    },
    async () => ({ content: [] }),
  );

  server.registerTool(name, config, async ({ text }) => ({ content: [{ type: "text", text }] }));

  // the older way
  server.tool("search_docs", "Searches the docs.", place, async () => ({ content: [] }));
  server.tool("add_note", "Adds a note.", { text: z.string() }, { readOnlyHint: false }, async ({ text }) => ({ content: [{ type: "text", text }] }));
  server.tool("ping", async () => ({ content: [] }));
  server.tool("status", "Shows the status.", { readOnlyHint: true }, async () => ({ content: [] }));
  return server;
}

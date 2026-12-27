import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const place = { city: z.string().max(40).describe("The city"), country: z.string().length(2).optional() };

export function makeServer(db) {
  const server = new McpServer({ name: "travel", version: "1.0.0" });

  server.registerTool(
    "get-forecast",
    {
      title: "Weather forecast",
      description: "Gets the forecast " + "for a city.",
      inputSchema: { city: z.string(), days: z.number().int().min(1).max(14).default(3), units: z.enum(["c", "f"]).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ city }) => ({ content: [{ type: "text", text: db.forecast(city) }] }),
  );

  server.registerTool(
    "book_trip",
    {
      description: "Books a trip.",
      inputSchema: z.strictObject({ stops: z.array(z.object({ city: z.string(), nights: z.number().default(1) })).min(1), notes: z.looseObject({ author: z.string() }).nullable() }),
    },
    async () => ({ content: [] }),
  );

  server.registerTool("list_trips", { description: "Lists the trips." }, async () => ({ content: [] }));

  // the older way
  server.tool("search_docs", "Searches the docs.", place, async () => ({ content: [] }));
  server.tool("add_note", "Adds a note.", { text: z.string() }, { readOnlyHint: false }, async ({ text }) => ({ content: [{ type: "text", text }] }));
  server.tool("ping", async () => ({ content: [] }));
  server.tool("status", "Shows the status.", { readOnlyHint: true }, async () => ({ content: [] }));
  return server;
}

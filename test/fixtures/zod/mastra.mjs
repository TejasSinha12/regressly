import { createTool } from "@mastra/core/tools";
import { z } from "zod";

export const bookTrip = createTool({
  id: "book-trip",
  description: "Books a trip.",
  inputSchema: z.object({
    city: z.string().min(1).max(40).describe("Where to"),
    nights: z.number().int().max(30).optional(),
    cabin: z.enum(["economy", "business"]).default("economy"),
    stops: z.array(z.object({ city: z.string(), nights: z.number().default(1) })).max(3),
    note: z.string().nullable(),
  }),
  outputSchema: z.object({ ok: z.boolean() }),
  execute: async ({ city }) => ({ ok: !!city }),
});

export const listTrips = createTool({ id: "list-trips", description: "Lists the trips.", execute: async () => [] });

export const search = createTool({
  id: "search",
  description: "Searches the trips.",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" }, dates: { type: "object", properties: { from: { type: "string" } } } },
    required: ["query"],
  },
  execute: async ({ query }) => query,
});

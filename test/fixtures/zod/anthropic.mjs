import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export const bookFlight = betaZodTool({
  name: "book_flight",
  description: "Books a flight.",
  inputSchema: z.object({
    city: z.string().max(40).describe("Where to"),
    seats: z.number().int().min(1).default(1),
    cabin: z.enum(["economy", "business"]).optional(),
    stops: z.array(z.object({ city: z.string(), nights: z.number().default(1) })),
    notes: z.looseObject({ author: z.string() }).nullable(),
    prices: z.record(z.string(), z.number()),
  }),
  run: async ({ city }) => `Booked ${city}`,
});

export const search = betaTool({
  name: "search",
  description: "Searches the help pages.",
  inputSchema: { type: "object", properties: { query: { type: "string", maxLength: 80 }, limit: { type: "integer" } }, required: ["query"] },
  run: ({ query }) => query,
});
